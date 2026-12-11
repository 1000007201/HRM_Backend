import type { PrismaClient } from "../../generated/prisma/client.js";
import { AppError } from "../../core/errors.js";
import { decrypt } from "../../core/crypto.js";
import { STATUTORY_COMPONENT_NAMES } from "./engine.js";
import { financialYearFor } from "./taxSlabs.js";
import { writeAuditLog } from "../employees/auditLog.service.js";
import { generateForm138Xlsx, validateForm138, formNameForYear, type Form138Deductee, type Form138AnnualDetail, type Form138Input } from "./exports/form138.js";

const QUARTER_MONTHS: Record<number, number[]> = { 1: [4, 5, 6], 2: [7, 8, 9], 3: [10, 11, 12], 4: [1, 2, 3] };

export const getForm138Export = async (
  prisma: PrismaClient,
  params: { organizationId: string; financialYear: string; quarter: 1 | 2 | 3 | 4; actorEmployeeId: string },
): Promise<{ buffer: Buffer; fileName: string; validation: ReturnType<typeof validateForm138> }> => {
  const { organizationId, financialYear, quarter, actorEmployeeId } = params;
  const startYear = Number(financialYear.split("-")[0]);
  const months = QUARTER_MONTHS[quarter]!;

  const org = await prisma.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { name: true } });

  // Find all APPROVED/PAID runs in this quarter
  const runs = await prisma.payrollRun.findMany({
    where: {
      organizationId,
      status: { in: ["APPROVED", "PAID"] },
      OR: months.map((m) => ({ month: m, year: m >= 4 ? startYear : startYear + 1 })),
    },
  });

  const runIds = runs.map((r) => r.id);

  // Get all payslips for these runs
  const payslips = await prisma.payslip.findMany({
    where: { payrollRunId: { in: runIds } },
    include: {
      components: true,
      employee: {
        select: {
          id: true, fullName: true, employeeCode: true,
          statutoryInfo: { select: { panEncrypted: true } },
        },
      },
      payrollRun: { select: { month: true, year: true } },
    },
  });

  // Get challan mappings
  const challans = await prisma.tdsChallan.findMany({
    where: { organizationId, financialYear, month: { in: months } },
  });
  const challanByMonth = new Map(challans.map((c: { month: number; bsrCode: string; challanSerialNo: string; depositDate: Date }) => [c.month, c]));

  // Aggregate per employee for the quarter
  const empMap = new Map<string, { deductee: Omit<Form138Deductee, "dateOfPayment" | "dateOfDeduction" | "challanBsrCode" | "challanSerialNo" | "challanDepositDate">; lastMonth: number; lastYear: number }>();
  for (const ps of payslips) {
    const tds = ps.components.filter((c) => c.name === STATUTORY_COMPONENT_NAMES.TDS).reduce((s, c) => s + c.amount.toNumber(), 0);
    const existing = empMap.get(ps.employeeId);
    const pan = ps.employee.statutoryInfo?.panEncrypted ? decrypt(ps.employee.statutoryInfo.panEncrypted) : null;
    if (existing) {
      existing.deductee.amountPaid += ps.grossEarnings.toNumber();
      existing.deductee.tdsDeducted += tds;
      if (ps.payrollRun.year > existing.lastYear || (ps.payrollRun.year === existing.lastYear && ps.payrollRun.month > existing.lastMonth)) {
        existing.lastMonth = ps.payrollRun.month;
        existing.lastYear = ps.payrollRun.year;
      }
    } else {
      empMap.set(ps.employeeId, {
        deductee: {
          pan,
          fullName: ps.employee.fullName,
          employeeCode: ps.employee.employeeCode,
          amountPaid: ps.grossEarnings.toNumber(),
          tdsDeducted: tds,
          surchargeDeducted: 0,
          cessDeducted: 0,
        },
        lastMonth: ps.payrollRun.month,
        lastYear: ps.payrollRun.year,
      });
    }
  }

  const deductees: Form138Deductee[] = [...empMap.values()].map((entry) => {
    const lastDayOfMonth = new Date(Date.UTC(entry.lastYear, entry.lastMonth, 0));
    const dateStr = lastDayOfMonth.toISOString().slice(0, 10);
    const challan = challanByMonth.get(entry.lastMonth);
    return {
      ...entry.deductee,
      dateOfPayment: dateStr,
      dateOfDeduction: dateStr,
      challanBsrCode: challan?.bsrCode ?? null,
      challanSerialNo: challan?.challanSerialNo ?? null,
      challanDepositDate: challan?.depositDate.toISOString().slice(0, 10) ?? null,
    };
  });

  // Q4 annual annexure
  let annualSalaryDetails: Form138AnnualDetail[] | undefined;
  if (quarter === 4) {
    annualSalaryDetails = await buildAnnualAnnexure(prisma, organizationId, financialYear);
  }

  const input: Form138Input = {
    organizationName: org.name,
    tanNumber: null, // TAN not stored yet — verify: add TAN field to organization or payroll settings
    financialYear,
    quarter,
    deductees,
    includeAnnualAnnexure: quarter === 4,
    annualSalaryDetails,
  };

  const validation = validateForm138(input);
  const buffer = await generateForm138Xlsx(input);
  const { formName } = formNameForYear(financialYear);

  await writeAuditLog(prisma, {
    organizationId, actorEmployeeId,
    action: "export.form138",
    entityType: "TdsQuarterlyReturn", entityId: `${financialYear}-Q${quarter}`,
    metadata: { financialYear, quarter, deducteeCount: deductees.length },
  });

  return {
    buffer,
    fileName: `${formName.replace(/\s+/g, "-").toLowerCase()}-Q${quarter}-${financialYear}.xlsx`,
    validation,
  };
};

const buildAnnualAnnexure = async (
  prisma: PrismaClient,
  organizationId: string,
  financialYear: string,
): Promise<Form138AnnualDetail[]> => {
  const startYear = Number(financialYear.split("-")[0]);

  // Get all payslips for the FY
  const payslips = await prisma.payslip.findMany({
    where: {
      payrollRun: {
        organizationId,
        status: { in: ["APPROVED", "PAID"] },
        OR: [
          { year: startYear, month: { gte: 4 } },
          { year: startYear + 1, month: { lte: 3 } },
        ],
      },
    },
    include: {
      components: true,
      employee: {
        select: {
          id: true, fullName: true,
          statutoryInfo: { select: { panEncrypted: true } },
          taxDeclarations: { where: { financialYear }, select: { regime: true, section80C: true, section80D: true, hraExemption: true, otherDeductions: true } },
        },
      },
    },
  });

  // Get opening balances
  const openingBalances = await prisma.payrollOpeningBalance.findMany({
    where: { organizationId, financialYear },
  });
  const obMap = new Map(openingBalances.map((ob) => [ob.employeeId, ob]));

  // Aggregate per employee
  const empMap = new Map<string, { gross: number; tds: number; pan: string | null; fullName: string; regime: string; deductions: number; exemptions: number }>();
  for (const ps of payslips) {
    const tds = ps.components.filter((c) => c.name === STATUTORY_COMPONENT_NAMES.TDS).reduce((s, c) => s + c.amount.toNumber(), 0);
    const pan = ps.employee.statutoryInfo?.panEncrypted ? decrypt(ps.employee.statutoryInfo.panEncrypted) : null;
    const taxDecl = ps.employee.taxDeclarations[0];
    const existing = empMap.get(ps.employeeId);
    if (existing) {
      existing.gross += ps.grossEarnings.toNumber();
      existing.tds += tds;
    } else {
      const deductions = (taxDecl?.section80C?.toNumber() ?? 0) + (taxDecl?.section80D?.toNumber() ?? 0) + (taxDecl?.otherDeductions?.toNumber() ?? 0);
      const exemptions = taxDecl?.hraExemption?.toNumber() ?? 0;
      empMap.set(ps.employeeId, {
        gross: ps.grossEarnings.toNumber(),
        tds,
        pan,
        fullName: ps.employee.fullName,
        regime: taxDecl?.regime ?? "NEW",
        deductions,
        exemptions,
      });
    }
  }

  // Add opening balances
  for (const [empId, data] of empMap) {
    const ob = obMap.get(empId);
    if (ob) {
      data.gross += ob.grossEarnings.toNumber();
      data.tds += ob.tdsDeducted.toNumber();
    }
  }

  return [...empMap.values()].map((data) => {
    const incomeAfterExemptions = data.gross - data.exemptions;
    const taxableIncome = Math.max(0, incomeAfterExemptions - data.deductions);
    return {
      pan: data.pan,
      fullName: data.fullName,
      grossSalary: data.gross,
      exemptions: data.exemptions,
      deductionsUnderChapterVIA: data.deductions,
      taxableIncome,
      taxComputed: 0, // actual computation would use engine — simplified for export
      rebate: 0,
      surcharge: 0,
      cess: 0,
      totalTax: 0,
      tdsDeducted: data.tds,
      taxRegime: data.regime,
    };
  });
};
