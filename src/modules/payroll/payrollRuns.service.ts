import { Prisma, type PrismaClient } from "../../generated/prisma/client.js";
import { AppError } from "../../core/errors.js";
import { computePayroll, type PayrollSalaryComponentInput, type EmployeeStatutoryOverrides } from "./engine.js";
import { computeLopAndPaidDays } from "./lopDays.js";
import { getYtdFigures } from "./ytd.js";
import { financialYearFor, monthsRemainingInFy } from "./taxSlabs.js";
import { getOrCreatePayrollSettings } from "./payrollSettings.service.js";
import { getStatutoryRatesForPeriod, getPtSlabsForPeriod } from "./statutoryConfig.service.js";
import { D, ZERO } from "./rounding.js";

const PROCESSING_TIMEOUT_MS = 10 * 60 * 1000;
const PROCESS_TRANSACTION_TIMEOUT_MS = 5 * 60 * 1000;

export interface CreatePayrollRunParams {
  organizationId: string;
  month: number;
  year: number;
}

export const createPayrollRun = async (prisma: PrismaClient, params: CreatePayrollRunParams) => {
  const { organizationId, month, year } = params;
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

  return prisma.payrollRun.create({ data: { organizationId, month, year, status: "DRAFT" } });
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

export const processPayrollRun = async (prisma: PrismaClient, params: { organizationId: string; runId: string }) => {
  const { organizationId, runId } = params;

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
    const [statutoryRates, ptSlabs] = await Promise.all([
      getStatutoryRatesForPeriod(prisma, periodDate),
      settings.ptEnabled && settings.ptState ? getPtSlabsForPeriod(prisma, settings.ptState, periodDate) : Promise.resolve(null),
    ]);
    const employees = await prisma.employee.findMany({ where: { organizationId, isActive: true } });
    const employeeIds = employees.map((e) => e.id);
    const statutoryInfoRows = await prisma.employeeStatutoryInfo.findMany({
      where: { employeeId: { in: employeeIds }, organizationId },
    });
    const statutoryInfoMap = new Map(statutoryInfoRows.map((si) => [si.employeeId, si]));
    const monthsRemaining = monthsRemainingInFy(run.month);
    const financialYear = financialYearFor(run.month, run.year);

    return await prisma.$transaction(
      async (tx) => {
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
          if (settings.pfEnabled && !earningComponents.some((c) => c.component.code.toUpperCase() === "BASIC")) {
            throw new AppError(400, "VALIDATION", `${employee.fullName}'s salary structure has no component coded "BASIC", required for PF`);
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
          }));

          const si = statutoryInfoMap.get(employee.id);
          const employeeOverrides: EmployeeStatutoryOverrides | undefined = si
            ? {
                pfApplicable: si.pfApplicable,
                pfOnActualWages: si.pfOnActualWages,
                epsEligible: si.epsEligible,
                esiApplicable: si.esiApplicable,
                ptApplicable: si.ptApplicable,
                vpfType: si.vpfType as "NONE" | "PERCENT" | "AMOUNT",
                vpfValue: si.vpfValue ? D(si.vpfValue.toString()) : null,
              }
            : undefined;

          const output = computePayroll({
            employee: { id: employee.id, gender: employee.gender, salaryComponents },
            period: { month: run.month, year: run.year, daysInMonth: lopResult.daysInMonth },
            paidDays: lopResult.paidDays,
            settings: {
              pfEnabled: settings.pfEnabled,
              pfCeiling: settings.pfCeiling,
              esiEnabled: settings.esiEnabled,
              ptEnabled: settings.ptEnabled,
              ptState: settings.ptState,
            },
            employeeOverrides,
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

          totalGross = totalGross.plus(output.grossEarnings.toString());
          totalDeductions = totalDeductions.plus(output.totalDeductions.toString());
          totalNet = totalNet.plus(output.netPay.toString());
          totalEmployerCost = totalEmployerCost.plus(output.employerCost.toString());
        }

        return tx.payrollRun.update({
          where: { id: runId },
          data: { status: "REVIEW", processedAt: new Date(), totalGross, totalDeductions, totalNet, totalEmployerCost },
        });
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
