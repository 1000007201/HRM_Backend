import { Prisma, type PrismaClient } from "../../generated/prisma/client.js";
import { AppError } from "../../core/errors.js";
import { computePayroll, type PayrollSalaryComponentInput, type PayrollSettingsInput, type EmployeeStatutoryOverrides, type PayrollAdjustmentInput } from "./engine.js";
import { computeLopAndPaidDays } from "./lopDays.js";
import { getYtdFigures } from "./ytd.js";
import { financialYearFor, monthsRemainingInFy } from "./taxSlabs.js";
import { getOrCreatePayrollSettings } from "./payrollSettings.service.js";
import { getStatutoryRatesForPeriod, getPtSlabsForPeriod, buildStatutorySnapshot, buildSettingsSnapshot } from "./statutoryConfig.service.js";
import { D, ZERO } from "./rounding.js";

import { writeAuditLog } from "../employees/auditLog.service.js";

type TxClient = Prisma.TransactionClient;

const PROCESSING_TIMEOUT_MS = 10 * 60 * 1000;
const PROCESS_TRANSACTION_TIMEOUT_MS = 5 * 60 * 1000;

// Arrears from retrospective salary revisions. Idempotent: deletes prior SYSTEM
// arrears for this run then recomputes. Only covers months in the same FY.
const generateSystemArrears = async (
  tx: TxClient,
  params: { organizationId: string; runId: string; month: number; year: number; employees: { id: string; fullName: string }[] },
) => {
  const { organizationId, runId, month, year, employees } = params;

  // Delete prior SYSTEM arrears for this run (idempotent on reprocess).
  await tx.payrollAdjustment.deleteMany({
    where: { payrollRunId: runId, organizationId, source: "SYSTEM", type: "ARREAR" },
  });

  const fyStart = month >= 4 ? year : year - 1;
  const periodDate = new Date(Date.UTC(year, month - 1, 1));

  for (const employee of employees) {
    // Find the current active structure.
    const currentStructure = await tx.salaryStructure.findFirst({
      where: { employeeId: employee.id, effectiveTo: null },
      include: { components: { include: { component: true } } },
    });
    if (!currentStructure) continue;

    // Find the previous structure (the one this structure replaced).
    const previousStructure = await tx.salaryStructure.findFirst({
      where: { employeeId: employee.id, effectiveTo: { not: null }, id: { not: currentStructure.id } },
      orderBy: { effectiveFrom: "desc" },
      include: { components: { include: { component: true } } },
    });
    if (!previousStructure) continue;

    // Only process if the revision's effectiveFrom is before the current run month.
    if (currentStructure.effectiveFrom >= periodDate) continue;

    // Check for closed months in this FY that the new structure should have covered.
    const paidPayslips = await tx.payslip.findMany({
      where: {
        employeeId: employee.id,
        payrollRun: {
          organizationId,
          status: { in: ["APPROVED", "PAID"] },
          OR: [
            { year: fyStart, month: { gte: 4 } },
            { year: fyStart + 1, month: { lte: 3 } },
          ],
        },
      },
      include: {
        components: { where: { componentType: "EARNING" } },
        payrollRun: { select: { month: true, year: true } },
      },
    });

    // Only consider payslips for months from effectiveFrom onward.
    const revisionMonth = currentStructure.effectiveFrom.getUTCMonth() + 1;
    const revisionYear = currentStructure.effectiveFrom.getUTCFullYear();
    const arrearPayslips = paidPayslips.filter((ps) => {
      const psDate = new Date(Date.UTC(ps.payrollRun.year, ps.payrollRun.month - 1, 1));
      return psDate >= currentStructure.effectiveFrom && psDate < periodDate;
    });

    if (arrearPayslips.length === 0) continue;

    // Compute component-wise arrears.
    const newComponentMap = new Map(
      currentStructure.components
        .filter((c) => c.component.componentType === "EARNING")
        .map((c) => [c.component.code.toUpperCase(), c.monthlyAmount]),
    );

    let totalArrears = new Prisma.Decimal(0);
    const monthBreakdown: Record<string, number> = {};

    for (const ps of arrearPayslips) {
      const paidDays = ps.paidDays;
      const daysInMonth = ps.daysInMonth;
      const factor = daysInMonth > 0 ? paidDays / daysInMonth : 0;

      let monthDiff = new Prisma.Decimal(0);
      for (const paid of ps.components) {
        const code = paid.name.toUpperCase();
        const newMonthly = newComponentMap.get(code);
        if (newMonthly) {
          const expectedProrated = newMonthly.mul(factor);
          const diff = expectedProrated.minus(paid.amount);
          if (diff.greaterThan(0)) monthDiff = monthDiff.plus(diff);
        }
      }

      // Also check for new components not in old payslip.
      const paidCodes = new Set(ps.components.map((c) => c.name.toUpperCase()));
      for (const [code, newMonthly] of newComponentMap) {
        if (!paidCodes.has(code)) {
          monthDiff = monthDiff.plus(newMonthly.mul(factor));
        }
      }

      if (monthDiff.greaterThan(0)) {
        totalArrears = totalArrears.plus(monthDiff);
        monthBreakdown[`${ps.payrollRun.year}-${String(ps.payrollRun.month).padStart(2, "0")}`] = monthDiff.toNumber();
      }
    }

    if (totalArrears.greaterThan(0)) {
      // confirm with CA: PF/ESI on arrears — per original month's wages and ceilings
      const arrearFrom = arrearPayslips.reduce(
        (min, ps) => {
          const d = new Date(Date.UTC(ps.payrollRun.year, ps.payrollRun.month - 1, 1));
          return d < min ? d : min;
        },
        new Date(Date.UTC(year, month - 1, 1)),
      );
      const arrearTo = arrearPayslips.reduce(
        (max, ps) => {
          const d = new Date(Date.UTC(ps.payrollRun.year, ps.payrollRun.month - 1, 1));
          return d > max ? d : max;
        },
        arrearFrom,
      );

      // Cross-FY arrears: out of scope — warn instead.
      const arrearFyStart = arrearFrom.getUTCMonth() >= 3 ? arrearFrom.getUTCFullYear() : arrearFrom.getUTCFullYear() - 1;
      if (arrearFyStart !== fyStart) continue;

      await tx.payrollAdjustment.create({
        data: {
          organizationId,
          payrollRunId: runId,
          employeeId: employee.id,
          type: "ARREAR",
          label: `Salary Revision Arrears (${Object.keys(monthBreakdown).join(", ")})`,
          amount: totalArrears,
          isTaxable: true,
          isPfApplicable: true,
          isEsiApplicable: false,
          reason: `System-generated arrears from salary revision effective ${currentStructure.effectiveFrom.toISOString().slice(0, 10)}`,
          source: "SYSTEM",
          arrearPeriodFrom: arrearFrom,
          arrearPeriodTo: arrearTo,
          metadata: { monthBreakdown, revisionEffectiveFrom: currentStructure.effectiveFrom.toISOString().slice(0, 10) } as unknown as Prisma.InputJsonValue,
        },
      });
    }
  }
};

export interface CreatePayrollRunParams {
  organizationId: string;
  month: number;
  year: number;
}

export interface CreatePayrollRunFullParams extends CreatePayrollRunParams {
  actorEmployeeId: string;
}

export const createPayrollRun = async (prisma: PrismaClient, params: CreatePayrollRunFullParams) => {
  const { organizationId, month, year, actorEmployeeId } = params;
  if (month < 1 || month > 12) {
    throw new AppError(400, "VALIDATION", "month must be between 1 and 12");
  }

  const periodStart = new Date(Date.UTC(year, month - 1, 1));
  if (periodStart > new Date()) {
    throw new AppError(400, "VALIDATION", "Cannot create a payroll run for a future month");
  }

  const existing = await prisma.payrollRun.findFirst({ where: { organizationId, month, year, status: { not: "CANCELLED" } } });
  if (existing) {
    throw new AppError(409, "CONFLICT", "A payroll run already exists for this month");
  }

  const run = await prisma.payrollRun.create({ data: { organizationId, month, year, status: "DRAFT" } });

  await writeAuditLog(prisma, {
    organizationId,
    actorEmployeeId,
    action: "payroll_run.create",
    entityType: "PayrollRun",
    entityId: run.id,
    metadata: { month, year },
  });

  return run;
};

export const listPayrollRuns = async (
  prisma: PrismaClient,
  params: { organizationId: string; page: number; pageSize: number },
) => {
  const { organizationId, page, pageSize } = params;
  const [payrollRuns, total] = await Promise.all([
    prisma.payrollRun.findMany({
      where: { organizationId },
      orderBy: [{ year: "desc" }, { month: "desc" }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: { _count: { select: { payslips: true } } },
    }),
    prisma.payrollRun.count({ where: { organizationId } }),
  ]);
  return { payrollRuns, page, pageSize, total };
};

export const getPayrollRun = async (prisma: PrismaClient, params: { organizationId: string; runId: string }) => {
  const { organizationId, runId } = params;
  const run = await prisma.payrollRun.findFirst({
    where: { id: runId, organizationId },
    include: { _count: { select: { payslips: true } } },
  });
  if (!run) {
    throw new AppError(404, "NOT_FOUND", "Payroll run not found");
  }
  return run;
};

export const processPayrollRun = async (prisma: PrismaClient, params: { organizationId: string; runId: string; actorEmployeeId: string }) => {
  const { organizationId, runId, actorEmployeeId } = params;

  const run = await prisma.payrollRun.findFirst({ where: { id: runId, organizationId } });
  if (!run) {
    throw new AppError(404, "NOT_FOUND", "Payroll run not found");
  }

  const stuckProcessing = run.status === "PROCESSING" && Date.now() - run.updatedAt.getTime() > PROCESSING_TIMEOUT_MS;
  const canProcess = run.status === "DRAFT" || run.status === "REVIEW" || stuckProcessing;
  if (!canProcess) {
    throw new AppError(409, "CONFLICT", "Only a DRAFT or REVIEW run can be processed (a stuck PROCESSING run frees up after 10 minutes)");
  }

  const locked = await prisma.payrollRun.updateMany({ where: { id: runId, status: run.status }, data: { status: "PROCESSING" } });
  if (locked.count === 0) {
    throw new AppError(409, "CONFLICT", "This run is already being processed");
  }

  try {
    const settings = await getOrCreatePayrollSettings(prisma, { organizationId });
    const periodDate = new Date(Date.UTC(run.year, run.month - 1, 1));
    const [statutoryRates, ptSlabs, statutorySnapshot] = await Promise.all([
      getStatutoryRatesForPeriod(prisma, periodDate),
      settings.ptEnabled && settings.ptState ? getPtSlabsForPeriod(prisma, settings.ptState, periodDate) : Promise.resolve(null),
      buildStatutorySnapshot(prisma, periodDate, settings.ptState ?? null),
    ]);
    const settingsSnapshot = buildSettingsSnapshot(settings as unknown as Record<string, unknown>);
    const employees = await prisma.employee.findMany({ where: { organizationId, isActive: true } });
    const employeeIds = employees.map((e) => e.id);
    const statutoryInfoRows = await prisma.employeeStatutoryInfo.findMany({
      where: { employeeId: { in: employeeIds }, organizationId },
    });
    const statutoryInfoMap = new Map(statutoryInfoRows.map((si) => [si.employeeId, si]));
    const monthsRemaining = monthsRemainingInFy(run.month);
    const financialYear = financialYearFor(run.month, run.year);

    // Load all adjustments for this run (manual + system arrears from prior reprocesses).
    const allAdjustments = await prisma.payrollAdjustment.findMany({
      where: { payrollRunId: runId, organizationId },
    });
    const adjustmentsByEmployee = new Map<string, typeof allAdjustments>();
    for (const a of allAdjustments) {
      const list = adjustmentsByEmployee.get(a.employeeId) ?? [];
      list.push(a);
      adjustmentsByEmployee.set(a.employeeId, list);
    }

    return await prisma.$transaction(
      async (tx) => {
        // Generate system arrears from salary revisions (idempotent — deletes old SYSTEM arrears first).
        await generateSystemArrears(tx, { organizationId, runId, month: run.month, year: run.year, employees });

        // Re-fetch adjustments inside the transaction (arrears may have been added).
        const txAdjustments = await tx.payrollAdjustment.findMany({ where: { payrollRunId: runId, organizationId } });
        const txAdjByEmployee = new Map<string, typeof txAdjustments>();
        for (const a of txAdjustments) {
          const list = txAdjByEmployee.get(a.employeeId) ?? [];
          list.push(a);
          txAdjByEmployee.set(a.employeeId, list);
        }

        let totalGross = new Prisma.Decimal(0);
        let totalDeductions = new Prisma.Decimal(0);
        let totalNet = new Prisma.Decimal(0);
        let totalEmployerCost = new Prisma.Decimal(0);

        for (const employee of employees) {
          const structure = await tx.salaryStructure.findFirst({
            where: { employeeId: employee.id, effectiveTo: null },
            include: { components: { include: { component: true } } },
          });
          if (!structure) {
            throw new AppError(400, "VALIDATION", `${employee.fullName} has no active salary structure`);
          }

          const earningComponents = structure.components.filter((c) => c.component.componentType === "EARNING");
          const empSi = statutoryInfoMap.get(employee.id);
          const pfApplicableForEmployee = (empSi?.pfApplicable ?? settings.pfEnabled);
          if (pfApplicableForEmployee && settings.pfEnabled && !earningComponents.some((c) => c.component.isPfApplicable)) {
            throw new AppError(400, "VALIDATION", `${employee.fullName}'s salary structure has no PF-applicable component`);
          }

          const lopResult = await computeLopAndPaidDays(tx, {
            organizationId,
            employeeId: employee.id,
            month: run.month,
            year: run.year,
            lopBasis: settings.lopBasis,
            lopSource: settings.lopSource,
            joiningDate: employee.joiningDate,
            leavingDate: employee.leavingDate,
          });

          const taxDeclaration = await tx.employeeTaxDeclaration.findUnique({
            where: { employeeId_financialYear: { employeeId: employee.id, financialYear } },
          });
          const { ytdEarnings, ytdTdsDeducted } = await getYtdFigures(tx, {
            organizationId,
            employeeId: employee.id,
            month: run.month,
            year: run.year,
          });

          const salaryComponents: PayrollSalaryComponentInput[] = earningComponents.map((c) => ({
            componentId: c.componentId,
            code: c.component.code,
            name: c.component.name,
            componentType: c.component.componentType,
            monthlyAmount: D(c.monthlyAmount.toString()),
            isPfApplicable: c.component.isPfApplicable,
          }));

          const si = statutoryInfoMap.get(employee.id);
          const employeeOverrides: EmployeeStatutoryOverrides | undefined = si
            ? {
                pfApplicable: si.pfApplicable,
                pfOnActualWages: si.pfOnActualWages,
                employeePfBaseOverride: si.employeePfBaseOverride as EmployeeStatutoryOverrides["employeePfBaseOverride"],
                employerPfBaseOverride: si.employerPfBaseOverride as EmployeeStatutoryOverrides["employerPfBaseOverride"],
                customCapOverride: si.customCapOverride ? D(si.customCapOverride.toString()) : null,
                epsEligible: si.epsEligible,
                esiApplicable: si.esiApplicable,
                esiMode: si.esiMode as "AUTO" | "EXEMPT",
                isPersonWithDisability: si.isPersonWithDisability,
                ptApplicable: si.ptApplicable,
                vpfType: si.vpfType as "NONE" | "PERCENT" | "AMOUNT",
                vpfValue: si.vpfValue ? D(si.vpfValue.toString()) : null,
              }
            : undefined;

          // ESI contribution period tracking — confirm with CA
          const esiPeriodKey = run.month >= 4 && run.month <= 9
            ? `${run.year}-04` : run.month >= 10
            ? `${run.year}-10` : `${run.year - 1}-10`;
          const esiCoverage = await tx.esiCoveragePeriod.findUnique({
            where: { employeeId_periodKey: { employeeId: employee.id, periodKey: esiPeriodKey } },
          });
          const esiCoveredInPeriod = esiCoverage?.covered ?? null;

          const empAdj = txAdjByEmployee.get(employee.id) ?? [];
          const adjustments: PayrollAdjustmentInput[] = empAdj.map((a) => ({
            id: a.id,
            type: a.type as PayrollAdjustmentInput["type"],
            label: a.label,
            amount: D(a.amount.toString()),
            isTaxable: a.isTaxable,
            isPfApplicable: a.isPfApplicable,
            isEsiApplicable: a.isEsiApplicable,
          }));

          const output = computePayroll({
            employee: { id: employee.id, gender: employee.gender, salaryComponents },
            period: { month: run.month, year: run.year, daysInMonth: lopResult.daysInMonth },
            paidDays: lopResult.paidDays,
            settings: {
              pfEnabled: settings.pfEnabled,
              pfCeiling: settings.pfCeiling,
              employeePfBase: settings.employeePfBase as PayrollSettingsInput["employeePfBase"],
              employerPfBase: settings.employerPfBase as PayrollSettingsInput["employerPfBase"],
              customCapAmount: settings.customCapAmount ? D(settings.customCapAmount.toString()) : null,
              esiEnabled: settings.esiEnabled,
              ptEnabled: settings.ptEnabled,
              ptState: settings.ptState,
            },
            employeeOverrides,
            adjustments,
            statutoryRates,
            ptSlabs,
            taxDeclaration: taxDeclaration && {
              regime: taxDeclaration.regime,
              previousEmployerIncome: D(taxDeclaration.previousEmployerIncome?.toString() ?? "0"),
              previousEmployerTds: D(taxDeclaration.previousEmployerTds?.toString() ?? "0"),
              section80C: D(taxDeclaration.section80C?.toString() ?? "0"),
              section80D: D(taxDeclaration.section80D?.toString() ?? "0"),
              hraExemption: D(taxDeclaration.hraExemption?.toString() ?? "0"),
              otherDeductions: D(taxDeclaration.otherDeductions?.toString() ?? "0"),
            },
            ytdEarnings: D(ytdEarnings.toString()),
            ytdTdsDeducted: D(ytdTdsDeducted.toString()),
            monthsRemainingInFy: monthsRemaining,
            esiCoveredInPeriod,
          });

          const payslip = await tx.payslip.upsert({
            where: { payrollRunId_employeeId: { payrollRunId: runId, employeeId: employee.id } },
            create: {
              payrollRunId: runId,
              employeeId: employee.id,
              daysInMonth: lopResult.daysInMonth,
              lopDays: lopResult.lopDays,
              paidDays: output.paidDays,
              grossEarnings: output.grossEarnings.toString(),
              totalDeductions: output.totalDeductions.toString(),
              netPay: output.netPay.toString(),
              employerCost: output.employerCost.toString(),
              ...(output.pfWageData ? {
                epfWages: output.pfWageData.epfWages.toString(),
                epsWages: output.pfWageData.epsWages.toString(),
                edliWages: output.pfWageData.edliWages.toString(),
                ncpDays: output.pfWageData.ncpDays,
                pfRateEmployee: output.pfWageData.pfRateEmployee.toString(),
                pfRateEmployer: output.pfWageData.pfRateEmployer.toString(),
                epsRate: output.pfWageData.epsRate.toString(),
              } : {}),
            },
            update: {
              daysInMonth: lopResult.daysInMonth,
              lopDays: lopResult.lopDays,
              paidDays: output.paidDays,
              grossEarnings: output.grossEarnings.toString(),
              totalDeductions: output.totalDeductions.toString(),
              netPay: output.netPay.toString(),
              employerCost: output.employerCost.toString(),
              pdfPath: null,
              pdfGeneratedAt: null,
              ...(output.pfWageData ? {
                epfWages: output.pfWageData.epfWages.toString(),
                epsWages: output.pfWageData.epsWages.toString(),
                edliWages: output.pfWageData.edliWages.toString(),
                ncpDays: output.pfWageData.ncpDays,
                pfRateEmployee: output.pfWageData.pfRateEmployee.toString(),
                pfRateEmployer: output.pfWageData.pfRateEmployer.toString(),
                epsRate: output.pfWageData.epsRate.toString(),
              } : {
                epfWages: null, epsWages: null, edliWages: null,
                ncpDays: null, pfRateEmployee: null, pfRateEmployer: null, epsRate: null,
              }),
            },
          });

          await tx.payslipComponent.deleteMany({ where: { payslipId: payslip.id } });
          await tx.payslipComponent.createMany({
            data: output.components.map((component) => ({
              payslipId: payslip.id,
              componentId: component.componentId,
              name: component.name,
              componentType: component.componentType,
              amount: component.amount.toString(),
            })),
          });

          // Update ESI coverage period tracking: if ESI was deducted this month, mark as covered.
          const esiDeducted = output.components.some((c) => c.name === "Employee ESI");
          if (settings.esiEnabled) {
            await tx.esiCoveragePeriod.upsert({
              where: { employeeId_periodKey: { employeeId: employee.id, periodKey: esiPeriodKey } },
              create: { organizationId, employeeId: employee.id, periodKey: esiPeriodKey, covered: esiDeducted },
              update: esiDeducted ? { covered: true } : {},
            });
          }

          totalGross = totalGross.plus(output.grossEarnings.toString());
          totalDeductions = totalDeductions.plus(output.totalDeductions.toString());
          totalNet = totalNet.plus(output.netPay.toString());
          totalEmployerCost = totalEmployerCost.plus(output.employerCost.toString());
        }

        const updatedRun = await tx.payrollRun.update({
          where: { id: runId },
          data: {
            status: "REVIEW",
            processedAt: new Date(),
            totalGross, totalDeductions, totalNet, totalEmployerCost,
            statutorySnapshot: statutorySnapshot as unknown as Prisma.InputJsonValue,
            settingsSnapshot: settingsSnapshot as unknown as Prisma.InputJsonValue,
          },
        });

        await writeAuditLog(tx, {
          organizationId,
          actorEmployeeId,
          action: "payroll_run.process",
          entityType: "PayrollRun",
          entityId: runId,
          metadata: { month: run.month, year: run.year, employeeCount: employees.length },
        });

        return updatedRun;
      },
      { timeout: PROCESS_TRANSACTION_TIMEOUT_MS },
    );
  } catch (error) {
    await prisma.payrollRun.update({ where: { id: runId }, data: { status: "DRAFT" } }).catch(() => {});
    throw error;
  }
};

export interface PreRunWarning {
  employeeId: string;
  employeeName: string;
  code: string;
  message: string;
}

export const getPreRunWarnings = async (
  prisma: PrismaClient,
  params: { organizationId: string; runId: string },
): Promise<PreRunWarning[]> => {
  const { organizationId, runId } = params;
  const run = await prisma.payrollRun.findFirst({ where: { id: runId, organizationId } });
  if (!run) throw new AppError(404, "NOT_FOUND", "Payroll run not found");

  const settings = await getOrCreatePayrollSettings(prisma, { organizationId });
  const employees = await prisma.employee.findMany({ where: { organizationId, isActive: true } });
  const employeeIds = employees.map((e) => e.id);
  const siRows = await prisma.employeeStatutoryInfo.findMany({
    where: { employeeId: { in: employeeIds }, organizationId },
  });
  const siMap = new Map(siRows.map((s) => [s.employeeId, s]));

  const warnings: PreRunWarning[] = [];
  for (const emp of employees) {
    const si = siMap.get(emp.id);
    const pfActive = si?.pfApplicable ?? settings.pfEnabled;
    const esiActive = si?.esiApplicable ?? settings.esiEnabled;

    if (!si?.panEncrypted) {
      warnings.push({ employeeId: emp.id, employeeName: emp.fullName, code: "NO_PAN", message: "No PAN on file" });
    }
    if (pfActive && !si?.uanEncrypted) {
      warnings.push({ employeeId: emp.id, employeeName: emp.fullName, code: "NO_UAN", message: "PF applicable but no UAN on file" });
    }
    if (esiActive && !si?.esicNumberEncrypted) {
      warnings.push({ employeeId: emp.id, employeeName: emp.fullName, code: "NO_ESIC", message: "ESI applicable but no ESIC number on file" });
    }
    if (si?.paymentMode === "BANK_TRANSFER" && !si.bankAccountEncrypted) {
      warnings.push({ employeeId: emp.id, employeeName: emp.fullName, code: "NO_BANK", message: "Payment mode is bank transfer but no bank account on file" });
    }
    // PF off but wages likely ≤ statutory ceiling — confirm with CA
    if (pfActive === false && settings.pfEnabled) {
      warnings.push({ employeeId: emp.id, employeeName: emp.fullName, code: "PF_OPT_OUT", message: "PF disabled for this employee while org-level PF is enabled" });
    }
    // ESI EXEMPT under ceiling
    if (si?.esiMode === "EXEMPT" && settings.esiEnabled) {
      warnings.push({ employeeId: emp.id, employeeName: emp.fullName, code: "ESI_EXEMPT", message: "ESI set to EXEMPT — verify exemption reason" });
    }
  }

  // ── Wage validation warnings (Batch 6) ──
  const periodDate = new Date(Date.UTC(run.year, run.month - 1, 1));
  const labourCodeRule = await (await import("./statutoryConfig.service.js")).getRule(
    prisma, "LABOUR_CODE_MIN_WAGE_SHARE", periodDate,
  );
  const labourCodeShare = labourCodeRule ? D(String(labourCodeRule.value)) : D("0.50");

  // Load salary structures to check basic/DA amounts.
  const structures = await prisma.salaryStructure.findMany({
    where: { employeeId: { in: employeeIds }, effectiveTo: null },
    include: { components: { include: { component: true } } },
  });
  const structureMap = new Map(structures.map((s) => [s.employeeId, s]));

  // Load minimum wages for employees' states + skill categories.
  const stateSkillPairs = employees
    .filter((e) => e.workState && e.skillCategory)
    .map((e) => ({ stateCode: e.workState!, skillCategory: e.skillCategory! }));
  const minimumWages = stateSkillPairs.length > 0
    ? await prisma.minimumWage.findMany({
        where: {
          OR: stateSkillPairs.map((p) => ({
            stateCode: p.stateCode,
            skillCategory: p.skillCategory,
            effectiveFrom: { lte: periodDate },
          })),
        },
        orderBy: { effectiveFrom: "desc" },
      })
    : [];
  const minWageMap = new Map<string, typeof minimumWages[0]>();
  for (const mw of minimumWages) {
    const mapKey = `${mw.stateCode}:${mw.skillCategory}:${mw.zone ?? ""}`;
    if (!minWageMap.has(mapKey)) minWageMap.set(mapKey, mw);
  }

  for (const emp of employees) {
    const structure = structureMap.get(emp.id);
    if (!structure) continue;

    const basicComp = structure.components.find((c) => c.component.code === "BASIC");
    const daComp = structure.components.find((c) => c.component.code === "DA");
    const basicMonthly = basicComp ? D(basicComp.monthlyAmount.toString()) : ZERO;
    const daMonthly = daComp ? D(daComp.monthlyAmount.toString()) : ZERO;
    const basicPlusDa = basicMonthly.plus(daMonthly);
    const totalEarnings = structure.components
      .filter((c) => c.component.componentType === "EARNING")
      .reduce((sum, c) => sum.plus(c.monthlyAmount.toString()), ZERO);

    // Missing skill category
    if (!emp.skillCategory && emp.workState) {
      warnings.push({ employeeId: emp.id, employeeName: emp.fullName, code: "NO_SKILL_CATEGORY", message: "Missing skill category — minimum wage check skipped" });
    }

    // Basic+DA below state minimum wage (prorated for LOP later, warning on full amount)
    if (emp.workState && emp.skillCategory) {
      const mapKey = `${emp.workState}:${emp.skillCategory}:`;
      const mw = minWageMap.get(mapKey);
      if (mw && basicPlusDa.lt(mw.monthlyAmount.toString())) {
        warnings.push({
          employeeId: emp.id, employeeName: emp.fullName, code: "BELOW_MIN_WAGE",
          message: `Basic+DA (₹${basicPlusDa.toFixed(0)}) below state minimum wage (₹${D(mw.monthlyAmount.toString()).toFixed(0)}) for ${emp.skillCategory}`,
        });
      }
      if (!mw) {
        warnings.push({ employeeId: emp.id, employeeName: emp.fullName, code: "NO_MIN_WAGE_DATA", message: `No minimum wage data for ${emp.workState}/${emp.skillCategory}` });
      }
    }

    // Labour Code 50% rule: Basic+DA should be ≥ 50% of total remuneration
    if (totalEarnings.gt(0) && basicPlusDa.div(totalEarnings).lt(labourCodeShare)) {
      const pct = basicPlusDa.div(totalEarnings).mul(100).toFixed(1);
      warnings.push({
        employeeId: emp.id, employeeName: emp.fullName, code: "BELOW_LABOUR_CODE_SHARE",
        message: `Basic+DA is ${pct}% of total — below ${labourCodeShare.mul(100).toFixed(0)}% Labour Code threshold`,
      });
    }

    // Company minimumBasicPercentOfCtc policy
    if (settings.minimumBasicPercentOfCtc && totalEarnings.gt(0)) {
      const minPct = D(settings.minimumBasicPercentOfCtc.toString());
      const actualPct = basicMonthly.div(totalEarnings).mul(100);
      if (actualPct.lt(minPct)) {
        warnings.push({
          employeeId: emp.id, employeeName: emp.fullName, code: "BELOW_BASIC_PCT",
          message: `Basic is ${actualPct.toFixed(1)}% of CTC — below company minimum ${minPct.toFixed(0)}%`,
        });
      }
    }
  }

  // Check for missing opening balances when this isn't April and no earlier runs exist in FY.
  const fy = financialYearFor(run.month, run.year);
  const fyStart = run.month >= 4 ? run.year : run.year - 1;
  const earlierRunInFy = await prisma.payrollRun.findFirst({
    where: {
      organizationId,
      status: { in: ["APPROVED", "PAID"] },
      id: { not: runId },
      OR: [
        { year: fyStart, month: { gte: 4 } },
        { year: fyStart + 1, month: { lte: 3 } },
      ],
    },
  });

  if (!earlierRunInFy && run.month !== 4) {
    const obRows = await prisma.payrollOpeningBalance.findMany({
      where: { organizationId, financialYear: fy },
      select: { employeeId: true },
    });
    const obSet = new Set(obRows.map((r) => r.employeeId));
    for (const emp of employees) {
      if (!obSet.has(emp.id)) {
        warnings.push({ employeeId: emp.id, employeeName: emp.fullName, code: "NO_OPENING_BALANCE", message: "No opening balance for mid-year go-live — TDS projection may be inaccurate" });
      }
    }
  }

  // Check for TDS overrides and arrears in this run.
  const adjustments = await prisma.payrollAdjustment.findMany({
    where: { payrollRunId: runId, organizationId },
    select: { employeeId: true, type: true },
  });
  const overrideEmployees = new Set<string>();
  const arrearEmployees = new Set<string>();
  for (const a of adjustments) {
    if (a.type === "TDS_OVERRIDE") overrideEmployees.add(a.employeeId);
    if (a.type === "ARREAR") arrearEmployees.add(a.employeeId);
  }
  const empMap = new Map(employees.map((e) => [e.id, e]));
  for (const eid of overrideEmployees) {
    const emp = empMap.get(eid);
    if (emp) warnings.push({ employeeId: eid, employeeName: emp.fullName, code: "TDS_OVERRIDE", message: "TDS overridden for this run" });
  }
  for (const eid of arrearEmployees) {
    const emp = empMap.get(eid);
    if (emp) warnings.push({ employeeId: eid, employeeName: emp.fullName, code: "ARREARS_INCLUDED", message: "Arrears included in this run" });
  }

  return warnings;
};

export const approvePayrollRun = async (
  prisma: PrismaClient,
  params: { organizationId: string; runId: string; approvedByEmployeeId: string },
) => {
  const { organizationId, runId, approvedByEmployeeId } = params;
  const run = await prisma.payrollRun.findFirst({ where: { id: runId, organizationId } });
  if (!run) {
    throw new AppError(404, "NOT_FOUND", "Payroll run not found");
  }
  if (run.status !== "REVIEW") {
    throw new AppError(409, "CONFLICT", "Only a REVIEW run can be approved");
  }

  const updated = await prisma.payrollRun.updateMany({
    where: { id: runId, status: "REVIEW" },
    data: { status: "APPROVED", approvedAt: new Date(), approvedById: approvedByEmployeeId },
  });
  if (updated.count === 0) {
    throw new AppError(409, "CONFLICT", "Only a REVIEW run can be approved");
  }
  return prisma.payrollRun.findUniqueOrThrow({ where: { id: runId } });
};

export const markPayrollRunPaid = async (prisma: PrismaClient, params: { organizationId: string; runId: string }) => {
  const { organizationId, runId } = params;
  const run = await prisma.payrollRun.findFirst({ where: { id: runId, organizationId } });
  if (!run) {
    throw new AppError(404, "NOT_FOUND", "Payroll run not found");
  }
  if (run.status !== "APPROVED") {
    throw new AppError(409, "CONFLICT", "Only an APPROVED run can be marked paid");
  }

  const updated = await prisma.payrollRun.updateMany({ where: { id: runId, status: "APPROVED" }, data: { status: "PAID", paidAt: new Date() } });
  if (updated.count === 0) {
    throw new AppError(409, "CONFLICT", "Only an APPROVED run can be marked paid");
  }
  return prisma.payrollRun.findUniqueOrThrow({ where: { id: runId } });
};

export const cancelPayrollRun = async (prisma: PrismaClient, params: { organizationId: string; runId: string }) => {
  const { organizationId, runId } = params;
  const run = await prisma.payrollRun.findFirst({ where: { id: runId, organizationId } });
  if (!run) {
    throw new AppError(404, "NOT_FOUND", "Payroll run not found");
  }
  if (run.status !== "DRAFT" && run.status !== "REVIEW") {
    throw new AppError(409, "CONFLICT", "Only a DRAFT or REVIEW run can be cancelled");
  }

  return prisma.$transaction(async (tx) => {
    const updated = await tx.payrollRun.updateMany({ where: { id: runId, status: run.status }, data: { status: "CANCELLED", cancelledAt: new Date() } });
    if (updated.count === 0) {
      throw new AppError(409, "CONFLICT", "Only a DRAFT or REVIEW run can be cancelled");
    }
    await tx.payslip.deleteMany({ where: { payrollRunId: runId } });
    return tx.payrollRun.findUniqueOrThrow({ where: { id: runId } });
  });
};

// ── Employee payroll preview (dry-run, no DB writes) ──

export const getEmployeePayrollPreview = async (
  prisma: PrismaClient,
  params: { organizationId: string; employeeId: string; month: number; year: number },
) => {
  const { organizationId, employeeId, month, year } = params;

  const employee = await prisma.employee.findFirst({ where: { id: employeeId, organizationId } });
  if (!employee) throw new AppError(404, "NOT_FOUND", "Employee not found");

  const settings = await getOrCreatePayrollSettings(prisma, { organizationId });
  const periodDate = new Date(Date.UTC(year, month - 1, 1));
  const [statutoryRates, ptSlabs] = await Promise.all([
    getStatutoryRatesForPeriod(prisma, periodDate),
    settings.ptEnabled && settings.ptState ? getPtSlabsForPeriod(prisma, settings.ptState, periodDate) : Promise.resolve(null),
  ]);

  const structure = await prisma.salaryStructure.findFirst({
    where: { employeeId, effectiveTo: null },
    include: { components: { include: { component: true } } },
  });
  if (!structure) throw new AppError(400, "VALIDATION", "No active salary structure");

  const earningComponents = structure.components.filter((c) => c.component.componentType === "EARNING");
  const salaryComponents: PayrollSalaryComponentInput[] = earningComponents.map((c) => ({
    componentId: c.componentId,
    code: c.component.code,
    name: c.component.name,
    componentType: c.component.componentType,
    monthlyAmount: D(c.monthlyAmount.toString()),
    isPfApplicable: c.component.isPfApplicable,
  }));

  const si = await prisma.employeeStatutoryInfo.findUnique({ where: { employeeId } });
  const employeeOverrides: EmployeeStatutoryOverrides | undefined = si
    ? {
        pfApplicable: si.pfApplicable,
        pfOnActualWages: si.pfOnActualWages,
        employeePfBaseOverride: si.employeePfBaseOverride as EmployeeStatutoryOverrides["employeePfBaseOverride"],
        employerPfBaseOverride: si.employerPfBaseOverride as EmployeeStatutoryOverrides["employerPfBaseOverride"],
        customCapOverride: si.customCapOverride ? D(si.customCapOverride.toString()) : null,
        epsEligible: si.epsEligible,
        esiApplicable: si.esiApplicable,
        esiMode: si.esiMode as "AUTO" | "EXEMPT",
        isPersonWithDisability: si.isPersonWithDisability,
        ptApplicable: si.ptApplicable,
        vpfType: si.vpfType as "NONE" | "PERCENT" | "AMOUNT",
        vpfValue: si.vpfValue ? D(si.vpfValue.toString()) : null,
      }
    : undefined;

  const lopResult = await computeLopAndPaidDays(prisma, {
    organizationId, employeeId, month, year,
    lopBasis: settings.lopBasis, lopSource: settings.lopSource,
    joiningDate: employee.joiningDate, leavingDate: employee.leavingDate,
  });

  const financialYear = financialYearFor(month, year);
  const taxDeclaration = await prisma.employeeTaxDeclaration.findUnique({
    where: { employeeId_financialYear: { employeeId, financialYear } },
  });
  const { ytdEarnings, ytdTdsDeducted } = await getYtdFigures(prisma, { organizationId, employeeId, month, year });

  const esiPeriodKey = month >= 4 && month <= 9
    ? `${year}-04` : month >= 10
    ? `${year}-10` : `${year - 1}-10`;
  const esiCoverage = await prisma.esiCoveragePeriod.findUnique({
    where: { employeeId_periodKey: { employeeId, periodKey: esiPeriodKey } },
  });

  const output = computePayroll({
    employee: { id: employeeId, gender: employee.gender, salaryComponents },
    period: { month, year, daysInMonth: lopResult.daysInMonth },
    paidDays: lopResult.paidDays,
    settings: {
      pfEnabled: settings.pfEnabled,
      pfCeiling: settings.pfCeiling,
      employeePfBase: settings.employeePfBase as PayrollSettingsInput["employeePfBase"],
      employerPfBase: settings.employerPfBase as PayrollSettingsInput["employerPfBase"],
      customCapAmount: settings.customCapAmount ? D(settings.customCapAmount.toString()) : null,
      esiEnabled: settings.esiEnabled,
      ptEnabled: settings.ptEnabled,
      ptState: settings.ptState,
    },
    employeeOverrides,
    adjustments: [],
    statutoryRates,
    ptSlabs,
    taxDeclaration: taxDeclaration && {
      regime: taxDeclaration.regime,
      previousEmployerIncome: D(taxDeclaration.previousEmployerIncome?.toString() ?? "0"),
      previousEmployerTds: D(taxDeclaration.previousEmployerTds?.toString() ?? "0"),
      section80C: D(taxDeclaration.section80C?.toString() ?? "0"),
      section80D: D(taxDeclaration.section80D?.toString() ?? "0"),
      hraExemption: D(taxDeclaration.hraExemption?.toString() ?? "0"),
      otherDeductions: D(taxDeclaration.otherDeductions?.toString() ?? "0"),
    },
    ytdEarnings: D(ytdEarnings.toString()),
    ytdTdsDeducted: D(ytdTdsDeducted.toString()),
    monthsRemainingInFy: monthsRemainingInFy(month),
    esiCoveredInPeriod: esiCoverage?.covered ?? null,
  });

  return {
    employeeId,
    employeeName: employee.fullName,
    month,
    year,
    daysInMonth: lopResult.daysInMonth,
    lopDays: lopResult.lopDays,
    paidDays: output.paidDays,
    grossEarnings: output.grossEarnings.toString(),
    totalDeductions: output.totalDeductions.toString(),
    netPay: output.netPay.toString(),
    employerCost: output.employerCost.toString(),
    components: output.components.map((c) => ({
      name: c.name,
      componentType: c.componentType,
      amount: c.amount.toString(),
    })),
  };
};

// ── Arrears preview (read-only, no DB writes) ──

export const previewArrears = async (
  prisma: PrismaClient,
  params: { organizationId: string; month: number; year: number },
) => {
  const { organizationId, month, year } = params;
  const employees = await prisma.employee.findMany({
    where: { organizationId, isActive: true },
    select: { id: true, fullName: true },
  });

  const fyStart = month >= 4 ? year : year - 1;
  const periodDate = new Date(Date.UTC(year, month - 1, 1));

  const previews: {
    employeeId: string;
    employeeName: string;
    totalArrears: string;
    monthBreakdown: Record<string, number>;
    revisionEffectiveFrom: string;
  }[] = [];

  for (const employee of employees) {
    const currentStructure = await prisma.salaryStructure.findFirst({
      where: { employeeId: employee.id, effectiveTo: null },
      include: { components: { include: { component: true } } },
    });
    if (!currentStructure) continue;

    const previousStructure = await prisma.salaryStructure.findFirst({
      where: { employeeId: employee.id, effectiveTo: { not: null }, id: { not: currentStructure.id } },
      orderBy: { effectiveFrom: "desc" },
      include: { components: { include: { component: true } } },
    });
    if (!previousStructure) continue;
    if (currentStructure.effectiveFrom >= periodDate) continue;

    const paidPayslips = await prisma.payslip.findMany({
      where: {
        employeeId: employee.id,
        payrollRun: {
          organizationId,
          status: { in: ["APPROVED", "PAID"] },
          OR: [
            { year: fyStart, month: { gte: 4 } },
            { year: fyStart + 1, month: { lte: 3 } },
          ],
        },
      },
      include: {
        components: { where: { componentType: "EARNING" } },
        payrollRun: { select: { month: true, year: true } },
      },
    });

    const arrearPayslips = paidPayslips.filter((ps) => {
      const psDate = new Date(Date.UTC(ps.payrollRun.year, ps.payrollRun.month - 1, 1));
      return psDate >= currentStructure.effectiveFrom && psDate < periodDate;
    });
    if (arrearPayslips.length === 0) continue;

    const newComponentMap = new Map(
      currentStructure.components
        .filter((c) => c.component.componentType === "EARNING")
        .map((c) => [c.component.code.toUpperCase(), c.monthlyAmount]),
    );

    let totalArrears = new Prisma.Decimal(0);
    const monthBreakdown: Record<string, number> = {};

    for (const ps of arrearPayslips) {
      const factor = ps.daysInMonth > 0 ? ps.paidDays / ps.daysInMonth : 0;
      let monthDiff = new Prisma.Decimal(0);

      for (const paid of ps.components) {
        const code = paid.name.toUpperCase();
        const newMonthly = newComponentMap.get(code);
        if (newMonthly) {
          const diff = newMonthly.mul(factor).minus(paid.amount);
          if (diff.greaterThan(0)) monthDiff = monthDiff.plus(diff);
        }
      }

      const paidCodes = new Set(ps.components.map((c) => c.name.toUpperCase()));
      for (const [code, newMonthly] of newComponentMap) {
        if (!paidCodes.has(code)) {
          monthDiff = monthDiff.plus(newMonthly.mul(factor));
        }
      }

      if (monthDiff.greaterThan(0)) {
        totalArrears = totalArrears.plus(monthDiff);
        monthBreakdown[`${ps.payrollRun.year}-${String(ps.payrollRun.month).padStart(2, "0")}`] = monthDiff.toNumber();
      }
    }

    if (totalArrears.greaterThan(0)) {
      const arrearFyStart = currentStructure.effectiveFrom.getUTCMonth() >= 3
        ? currentStructure.effectiveFrom.getUTCFullYear()
        : currentStructure.effectiveFrom.getUTCFullYear() - 1;
      if (arrearFyStart !== fyStart) continue;

      previews.push({
        employeeId: employee.id,
        employeeName: employee.fullName,
        totalArrears: totalArrears.toFixed(2),
        monthBreakdown,
        revisionEffectiveFrom: currentStructure.effectiveFrom.toISOString().slice(0, 10),
      });
    }
  }

  return previews;
};
