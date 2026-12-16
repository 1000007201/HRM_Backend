import type { PrismaClient } from "../../../generated/prisma/client.js";
import { AppError } from "../../../core/errors.js";
import { decrypt } from "../../../core/crypto.js";
import { STATUTORY_COMPONENT_NAMES } from "../engine.js";
import { financialYearFor } from "../taxSlabs.js";
import { writeAuditLog } from "../../employees/auditLog.service.js";

import { generateRegisterXlsx, generateRegisterCsv, type RegisterEmployee, type RegisterInput } from "./register.js";
import { generateBankFileCsv, validateBankFile, type BankFileEmployee, type BankFileInput } from "./bankFile.js";
import { generatePfEcrText, type PfEcrEmployee } from "./pfEcr.js";
import { generateEsiCsv, type EsiEmployee } from "./esiFile.js";
import { generatePtReportXlsx, type PtEmployee } from "./ptReport.js";

const assertApprovedOrPaid = (status: string) => {
  if (status !== "APPROVED" && status !== "PAID") {
    throw new AppError(409, "CONFLICT", "Exports are only available for APPROVED or PAID runs");
  }
};

const loadRunWithPayslips = async (prisma: PrismaClient, organizationId: string, runId: string) => {
  const run = await prisma.payrollRun.findFirst({
    where: { id: runId, organizationId },
  });
  if (!run) throw new AppError(404, "NOT_FOUND", "Payroll run not found");
  assertApprovedOrPaid(run.status);

  const payslips = await prisma.payslip.findMany({
    where: { payrollRunId: runId },
    include: {
      components: true,
      employee: {
        select: {
          id: true, fullName: true, employeeCode: true, designation: true, gender: true, workState: true,
          leavingDate: true,
          department: { select: { name: true } },
          statutoryInfo: {
            select: {
              bankAccountEncrypted: true, bankIfsc: true, bankName: true, paymentMode: true,
              uanEncrypted: true, esicNumberEncrypted: true, panEncrypted: true,
              pfApplicable: true, esiApplicable: true, ptApplicable: true,
            },
          },
        },
      },
    },
    orderBy: { employee: { fullName: "asc" } },
  });

  const adjustments = await prisma.payrollAdjustment.findMany({
    where: { payrollRunId: runId, organizationId },
  });

  const adjByEmployee = new Map<string, typeof adjustments>();
  for (const a of adjustments) {
    const list = adjByEmployee.get(a.employeeId) ?? [];
    list.push(a);
    adjByEmployee.set(a.employeeId, list);
  }

  return { run, payslips, adjByEmployee };
};

// --- Payroll Register ---

export const getPayrollRegisterXlsx = async (
  prisma: PrismaClient,
  params: { organizationId: string; runId: string; actorEmployeeId: string },
): Promise<{ buffer: Buffer; fileName: string }> => {
  const { organizationId, runId, actorEmployeeId } = params;
  const { run, payslips, adjByEmployee } = await loadRunWithPayslips(prisma, organizationId, runId);

  const org = await prisma.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { name: true } });

  const employees: RegisterEmployee[] = payslips.map((ps) => ({
    employeeCode: ps.employee.employeeCode,
    fullName: ps.employee.fullName,
    department: ps.employee.department?.name ?? null,
    designation: ps.employee.designation,
    daysInMonth: ps.daysInMonth,
    paidDays: ps.paidDays,
    lopDays: ps.lopDays,
    grossEarnings: ps.grossEarnings,
    totalDeductions: ps.totalDeductions,
    netPay: ps.netPay,
    employerCost: ps.employerCost,
    components: ps.components.map((c) => ({ name: c.name, componentType: c.componentType, amount: c.amount })),
    adjustments: (adjByEmployee.get(ps.employeeId) ?? []).map((a) => ({ label: a.label, type: a.type, amount: a.amount })),
  }));

  const input: RegisterInput = {
    orgName: org.name,
    month: run.month,
    year: run.year,
    employees,
    runTotals: {
      totalGross: run.totalGross!,
      totalDeductions: run.totalDeductions!,
      totalNet: run.totalNet!,
      totalEmployerCost: run.totalEmployerCost!,
    },
  };

  const buffer = await generateRegisterXlsx(input);

  await writeAuditLog(prisma, {
    organizationId, actorEmployeeId,
    action: "export.payroll_register",
    entityType: "PayrollRun", entityId: runId,
    metadata: { format: "xlsx", month: run.month, year: run.year },
  });

  return { buffer, fileName: `payroll-register-${run.month}-${run.year}.xlsx` };
};

export const getPayrollRegisterCsv = async (
  prisma: PrismaClient,
  params: { organizationId: string; runId: string; actorEmployeeId: string },
): Promise<{ csv: string; fileName: string }> => {
  const { organizationId, runId, actorEmployeeId } = params;
  const { run, payslips, adjByEmployee } = await loadRunWithPayslips(prisma, organizationId, runId);
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { name: true } });

  const employees: RegisterEmployee[] = payslips.map((ps) => ({
    employeeCode: ps.employee.employeeCode,
    fullName: ps.employee.fullName,
    department: ps.employee.department?.name ?? null,
    designation: ps.employee.designation,
    daysInMonth: ps.daysInMonth,
    paidDays: ps.paidDays,
    lopDays: ps.lopDays,
    grossEarnings: ps.grossEarnings,
    totalDeductions: ps.totalDeductions,
    netPay: ps.netPay,
    employerCost: ps.employerCost,
    components: ps.components.map((c) => ({ name: c.name, componentType: c.componentType, amount: c.amount })),
    adjustments: (adjByEmployee.get(ps.employeeId) ?? []).map((a) => ({ label: a.label, type: a.type, amount: a.amount })),
  }));

  const csv = generateRegisterCsv({
    orgName: org.name, month: run.month, year: run.year, employees,
    runTotals: { totalGross: run.totalGross!, totalDeductions: run.totalDeductions!, totalNet: run.totalNet!, totalEmployerCost: run.totalEmployerCost! },
  });

  await writeAuditLog(prisma, {
    organizationId, actorEmployeeId,
    action: "export.payroll_register",
    entityType: "PayrollRun", entityId: runId,
    metadata: { format: "csv", month: run.month, year: run.year },
  });

  return { csv, fileName: `payroll-register-${run.month}-${run.year}.csv` };
};

// --- Bank File ---

export const getBankFileValidation = async (
  prisma: PrismaClient,
  params: { organizationId: string; runId: string },
) => {
  const { organizationId, runId } = params;
  const { run, payslips } = await loadRunWithPayslips(prisma, organizationId, runId);

  const employees: BankFileEmployee[] = payslips.map((ps) => {
    const si = ps.employee.statutoryInfo;
    return {
      employeeCode: ps.employee.employeeCode,
      fullName: ps.employee.fullName,
      bankAccountNumber: si?.bankAccountEncrypted ? decrypt(si.bankAccountEncrypted) : "",
      bankIfsc: si?.bankIfsc ?? null,
      bankName: si?.bankName ?? null,
      netPay: ps.netPay,
      paymentMode: si?.paymentMode ?? null,
    };
  });

  return validateBankFile({ month: run.month, year: run.year, employees });
};

export const getBankFileCsv = async (
  prisma: PrismaClient,
  params: { organizationId: string; runId: string; actorEmployeeId: string },
): Promise<{ csv: string; validation: ReturnType<typeof validateBankFile>; fileName: string }> => {
  const { organizationId, runId, actorEmployeeId } = params;
  const { run, payslips } = await loadRunWithPayslips(prisma, organizationId, runId);

  const employees: BankFileEmployee[] = payslips.map((ps) => {
    const si = ps.employee.statutoryInfo;
    return {
      employeeCode: ps.employee.employeeCode,
      fullName: ps.employee.fullName,
      bankAccountNumber: si?.bankAccountEncrypted ? decrypt(si.bankAccountEncrypted) : "",
      bankIfsc: si?.bankIfsc ?? null,
      bankName: si?.bankName ?? null,
      netPay: ps.netPay,
      paymentMode: si?.paymentMode ?? null,
    };
  });

  const result = generateBankFileCsv({ month: run.month, year: run.year, employees });

  await writeAuditLog(prisma, {
    organizationId, actorEmployeeId,
    action: "export.bank_file",
    entityType: "PayrollRun", entityId: runId,
    metadata: { month: run.month, year: run.year, includedCount: result.validation.included.length },
  });

  return { ...result, fileName: `bank-transfer-${run.month}-${run.year}.csv` };
};

// --- PF ECR ---

export const getPfEcrText = async (
  prisma: PrismaClient,
  params: { organizationId: string; runId: string; actorEmployeeId: string },
) => {
  const { organizationId, runId, actorEmployeeId } = params;
  const { run, payslips } = await loadRunWithPayslips(prisma, organizationId, runId);

  const settings = await prisma.payrollSettings.findUnique({ where: { organizationId } });

  const employees: PfEcrEmployee[] = payslips
    .filter((ps) => {
      const si = ps.employee.statutoryInfo;
      const pfActive = si?.pfApplicable ?? settings?.pfEnabled ?? true;
      return pfActive;
    })
    .map((ps) => {
      const si = ps.employee.statutoryInfo;
      const uan = si?.uanEncrypted ? decrypt(si.uanEncrypted) : null;
      const compMap = new Map(ps.components.map((c) => [c.name, c.amount.toNumber()]));
      const employeePf = compMap.get(STATUTORY_COMPONENT_NAMES.EMPLOYEE_PF) ?? 0;
      const employerEps = compMap.get(STATUTORY_COMPONENT_NAMES.EMPLOYER_EPS) ?? 0;
      const employerEpf = compMap.get(STATUTORY_COMPONENT_NAMES.EMPLOYER_EPF) ?? 0;

      // Use stored wage bases when available; fall back to snapshot rates for pre-migration payslips.
      let epfWages: number;
      let epsWages: number;
      let edliWages: number;
      if (ps.epfWages !== null) {
        epfWages = ps.epfWages.toNumber();
        epsWages = ps.epsWages?.toNumber() ?? 0;
        edliWages = ps.edliWages?.toNumber() ?? 0;
      } else {
        const snapshot = run.statutorySnapshot as { rules?: Record<string, unknown> } | null;
        const snapshotRate = snapshot?.rules ? Number(snapshot.rules["PF_EMPLOYEE_RATE"] ?? 0.12) : 0.12;
        const snapshotEpsCeiling = snapshot?.rules ? Number(snapshot.rules["EPS_CEILING"] ?? 15000) : 15000;
        const snapshotEdliCeiling = snapshot?.rules ? Number(snapshot.rules["EDLI_CEILING"] ?? 15000) : 15000;
        epfWages = snapshotRate > 0 && employeePf > 0 ? Math.round(employeePf / snapshotRate) : 0;
        epsWages = Math.min(epfWages, snapshotEpsCeiling);
        edliWages = Math.min(epfWages, snapshotEdliCeiling);
      }
      return {
        uan,
        fullName: ps.employee.fullName,
        grossWages: ps.grossEarnings.toNumber(),
        epfWages,
        epsWages,
        edliWages,
        employeePf,
        employerEps,
        employerEpfDiff: employerEpf,
        lopDays: ps.lopDays,
      };
    });

  const result = generatePfEcrText({ employees });

  await writeAuditLog(prisma, {
    organizationId, actorEmployeeId,
    action: "export.pf_ecr",
    entityType: "PayrollRun", entityId: runId,
    metadata: { month: run.month, year: run.year, includedCount: result.validation.included.length },
  });

  return { ...result, fileName: `pf-ecr-${run.month}-${run.year}.txt` };
};

// --- ESI File ---

export const getEsiFile = async (
  prisma: PrismaClient,
  params: { organizationId: string; runId: string; actorEmployeeId: string },
) => {
  const { organizationId, runId, actorEmployeeId } = params;
  const { run, payslips } = await loadRunWithPayslips(prisma, organizationId, runId);

  const settings = await prisma.payrollSettings.findUnique({ where: { organizationId } });

  const employees: EsiEmployee[] = payslips
    .filter((ps) => {
      const si = ps.employee.statutoryInfo;
      const esiActive = si?.esiApplicable ?? settings?.esiEnabled ?? true;
      // ESI only applies to employees under the gross ceiling
      return esiActive && ps.components.some((c) => c.name === STATUTORY_COMPONENT_NAMES.EMPLOYEE_ESI);
    })
    .map((ps) => {
      const si = ps.employee.statutoryInfo;
      const esicNumber = si?.esicNumberEncrypted ? decrypt(si.esicNumberEncrypted) : null;
      const compMap = new Map(ps.components.map((c) => [c.name, c.amount.toNumber()]));
      const employeeEsi = compMap.get(STATUTORY_COMPONENT_NAMES.EMPLOYEE_ESI) ?? 0;
      const employerEsi = compMap.get(STATUTORY_COMPONENT_NAMES.EMPLOYER_ESI) ?? 0;
      const isLeaver = ps.employee.leavingDate != null &&
        new Date(ps.employee.leavingDate) <= new Date(Date.UTC(run.year, run.month - 1, 28));
      return {
        esicNumber,
        fullName: ps.employee.fullName,
        paidDays: ps.paidDays,
        totalMonthlyWages: ps.grossEarnings.toNumber(),
        employeeEsi,
        employerEsi,
        reasonCodeForZeroDays: ps.paidDays === 0 ? "1" : "",
        lastWorkingDay: isLeaver && ps.employee.leavingDate ? ps.employee.leavingDate.toISOString().slice(0, 10) : null,
      };
    });

  const result = generateEsiCsv({ month: run.month, year: run.year, employees });

  await writeAuditLog(prisma, {
    organizationId, actorEmployeeId,
    action: "export.esi_file",
    entityType: "PayrollRun", entityId: runId,
    metadata: { month: run.month, year: run.year, includedCount: result.validation.included.length },
  });

  return { ...result, fileName: `esi-contribution-${run.month}-${run.year}.csv` };
};

// --- PT Report ---

export const getPtReport = async (
  prisma: PrismaClient,
  params: { organizationId: string; runId: string; actorEmployeeId: string },
) => {
  const { organizationId, runId, actorEmployeeId } = params;
  const { run, payslips } = await loadRunWithPayslips(prisma, organizationId, runId);

  const employees: PtEmployee[] = payslips
    .filter((ps) => ps.components.some((c) => c.name === STATUTORY_COMPONENT_NAMES.PROFESSIONAL_TAX && c.amount.toNumber() > 0))
    .map((ps) => {
      const ptAmount = ps.components.find((c) => c.name === STATUTORY_COMPONENT_NAMES.PROFESSIONAL_TAX)?.amount.toNumber() ?? 0;
      return {
        employeeCode: ps.employee.employeeCode,
        fullName: ps.employee.fullName,
        workState: ps.employee.workState ?? "(Unknown)",
        grossEarnings: ps.grossEarnings.toNumber(),
        ptAmount,
      };
    });

  const buffer = await generatePtReportXlsx({ month: run.month, year: run.year, employees });

  await writeAuditLog(prisma, {
    organizationId, actorEmployeeId,
    action: "export.pt_report",
    entityType: "PayrollRun", entityId: runId,
    metadata: { month: run.month, year: run.year },
  });

  return { buffer, fileName: `pt-report-${run.month}-${run.year}.xlsx` };
};
