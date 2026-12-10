import type { Prisma, PrismaClient } from "../../generated/prisma/client.js";
import { AppError } from "../../core/errors.js";
import { writeAuditLog } from "../employees/auditLog.service.js";
import { financialYearFor } from "./taxSlabs.js";

type Db = PrismaClient | Prisma.TransactionClient;

export interface UpsertOpeningBalanceParams {
  organizationId: string;
  employeeId: string;
  financialYear: string;
  upToMonth: number;
  grossEarnings: number;
  taxableIncome: number;
  tdsDeducted: number;
  pfEmployee?: number;
  vpf?: number;
  esiEmployee?: number;
  ptPaid?: number;
  componentBreakup?: Record<string, unknown> | null;
  actorEmployeeId: string;
}

export const upsertOpeningBalance = async (prisma: Db, params: UpsertOpeningBalanceParams) => {
  const { organizationId, employeeId, financialYear, actorEmployeeId, ...fields } = params;

  const employee = await prisma.employee.findFirst({ where: { id: employeeId, organizationId } });
  if (!employee) throw new AppError(404, "NOT_FOUND", "Employee not found");

  if (fields.upToMonth < 1 || fields.upToMonth > 12) {
    throw new AppError(400, "VALIDATION", "upToMonth must be 1–12");
  }

  const approvedRunInFy = await prisma.payrollRun.findFirst({
    where: {
      organizationId,
      status: { in: ["APPROVED", "PAID"] },
      OR: fyMonthFilter(financialYear),
    },
  });

  const existing = await prisma.payrollOpeningBalance.findUnique({
    where: { employeeId_financialYear: { employeeId, financialYear } },
  });

  const data = {
    upToMonth: fields.upToMonth,
    grossEarnings: fields.grossEarnings,
    taxableIncome: fields.taxableIncome,
    tdsDeducted: fields.tdsDeducted,
    pfEmployee: fields.pfEmployee ?? 0,
    vpf: fields.vpf ?? 0,
    esiEmployee: fields.esiEmployee ?? 0,
    ptPaid: fields.ptPaid ?? 0,
    componentBreakup: (fields.componentBreakup ?? undefined) as Prisma.InputJsonValue | undefined,
  };

  const result = await prisma.payrollOpeningBalance.upsert({
    where: { employeeId_financialYear: { employeeId, financialYear } },
    create: { organizationId, employeeId, financialYear, ...data },
    update: data,
  });

  const metadata: Record<string, unknown> = {
    financialYear,
    action: existing ? "update" : "create",
    ...(approvedRunInFy ? { warning: "Edited after an approved run exists in this FY — only future months will absorb TDS changes" } : {}),
  };

  await writeAuditLog(prisma, {
    organizationId,
    actorEmployeeId,
    action: existing ? "opening_balance.update" : "opening_balance.create",
    entityType: "PayrollOpeningBalance",
    entityId: result.id,
    metadata,
  });

  return { balance: result, hasApprovedRun: !!approvedRunInFy };
};

export const getOpeningBalance = async (
  prisma: Db,
  params: { organizationId: string; employeeId: string; financialYear: string },
) => {
  const { organizationId, employeeId, financialYear } = params;
  const employee = await prisma.employee.findFirst({ where: { id: employeeId, organizationId } });
  if (!employee) throw new AppError(404, "NOT_FOUND", "Employee not found");

  return prisma.payrollOpeningBalance.findUnique({
    where: { employeeId_financialYear: { employeeId, financialYear } },
  });
};

export const listOpeningBalances = async (
  prisma: Db,
  params: { organizationId: string; financialYear: string },
) => {
  const { organizationId, financialYear } = params;
  return prisma.payrollOpeningBalance.findMany({
    where: { organizationId, financialYear },
    include: { employee: { select: { id: true, fullName: true, employeeCode: true } } },
    orderBy: { employee: { fullName: "asc" } },
  });
};

export const deleteOpeningBalance = async (
  prisma: Db,
  params: { organizationId: string; employeeId: string; financialYear: string; actorEmployeeId: string },
) => {
  const { organizationId, employeeId, financialYear, actorEmployeeId } = params;
  const existing = await prisma.payrollOpeningBalance.findUnique({
    where: { employeeId_financialYear: { employeeId, financialYear } },
  });
  if (!existing || existing.organizationId !== organizationId) {
    throw new AppError(404, "NOT_FOUND", "Opening balance not found");
  }

  await prisma.payrollOpeningBalance.delete({ where: { id: existing.id } });

  await writeAuditLog(prisma, {
    organizationId,
    actorEmployeeId,
    action: "opening_balance.delete",
    entityType: "PayrollOpeningBalance",
    entityId: existing.id,
    metadata: { financialYear, employeeId },
  });
};

function fyMonthFilter(financialYear: string) {
  const startYear = Number(financialYear.split("-")[0]);
  return [
    { year: startYear, month: { gte: 4 } },
    { year: startYear + 1, month: { lte: 3 } },
  ];
}

export const currentFinancialYear = (month: number, year: number): string => financialYearFor(month, year);
