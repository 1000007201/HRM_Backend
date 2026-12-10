import type { Prisma, PrismaClient, AdjustmentType, AdjustmentSource } from "../../generated/prisma/client.js";
import { AppError } from "../../core/errors.js";
import { writeAuditLog } from "../employees/auditLog.service.js";

type Db = PrismaClient | Prisma.TransactionClient;

const EDITABLE_STATUSES = ["DRAFT", "REVIEW"] as const;

const assertRunEditable = async (db: Db, runId: string, organizationId: string) => {
  const run = await db.payrollRun.findFirst({ where: { id: runId, organizationId } });
  if (!run) throw new AppError(404, "NOT_FOUND", "Payroll run not found");
  if (!EDITABLE_STATUSES.includes(run.status as typeof EDITABLE_STATUSES[number])) {
    throw new AppError(409, "CONFLICT", "Adjustments can only be modified on a DRAFT or REVIEW run");
  }
  return run;
};

export interface CreateAdjustmentParams {
  organizationId: string;
  payrollRunId: string;
  employeeId: string;
  type: AdjustmentType;
  componentCode?: string | null;
  label: string;
  amount: number;
  isTaxable?: boolean;
  isPfApplicable?: boolean;
  isEsiApplicable?: boolean;
  reason: string;
  source?: AdjustmentSource;
  arrearPeriodFrom?: Date | null;
  arrearPeriodTo?: Date | null;
  metadata?: Record<string, unknown> | null;
  actorEmployeeId: string;
}

export const createAdjustment = async (db: Db, params: CreateAdjustmentParams) => {
  const { organizationId, payrollRunId, employeeId, actorEmployeeId, ...fields } = params;
  await assertRunEditable(db, payrollRunId, organizationId);

  const employee = await db.employee.findFirst({ where: { id: employeeId, organizationId } });
  if (!employee) throw new AppError(404, "NOT_FOUND", "Employee not found");

  if (fields.type === "TDS_OVERRIDE") {
    const existing = await db.payrollAdjustment.findFirst({
      where: { payrollRunId, employeeId, type: "TDS_OVERRIDE" },
    });
    if (existing) throw new AppError(409, "CONFLICT", "A TDS override already exists for this employee in this run; edit it instead");
  }

  const adjustment = await db.payrollAdjustment.create({
    data: {
      organizationId,
      payrollRunId,
      employeeId,
      type: fields.type,
      componentCode: fields.componentCode ?? null,
      label: fields.label,
      amount: fields.amount,
      isTaxable: fields.isTaxable ?? true,
      isPfApplicable: fields.isPfApplicable ?? false,
      isEsiApplicable: fields.isEsiApplicable ?? false,
      reason: fields.reason,
      source: fields.source ?? "MANUAL",
      arrearPeriodFrom: fields.arrearPeriodFrom ?? null,
      arrearPeriodTo: fields.arrearPeriodTo ?? null,
      metadata: (fields.metadata ?? undefined) as Prisma.InputJsonValue | undefined,
      createdById: actorEmployeeId,
    },
  });

  await writeAuditLog(db, {
    organizationId,
    actorEmployeeId,
    action: fields.type === "TDS_OVERRIDE" ? "tds_override.create" : "adjustment.create",
    entityType: "PayrollAdjustment",
    entityId: adjustment.id,
    metadata: { type: fields.type, label: fields.label, amount: fields.amount, employeeId },
  });

  return adjustment;
};

export const updateAdjustment = async (
  db: Db,
  params: {
    organizationId: string;
    adjustmentId: string;
    label?: string;
    amount?: number;
    isTaxable?: boolean;
    isPfApplicable?: boolean;
    isEsiApplicable?: boolean;
    reason?: string;
    actorEmployeeId: string;
  },
) => {
  const { organizationId, adjustmentId, actorEmployeeId, ...fields } = params;
  const existing = await db.payrollAdjustment.findFirst({ where: { id: adjustmentId, organizationId } });
  if (!existing) throw new AppError(404, "NOT_FOUND", "Adjustment not found");
  await assertRunEditable(db, existing.payrollRunId, organizationId);

  const adjustment = await db.payrollAdjustment.update({
    where: { id: adjustmentId },
    data: {
      ...(fields.label !== undefined ? { label: fields.label } : {}),
      ...(fields.amount !== undefined ? { amount: fields.amount } : {}),
      ...(fields.isTaxable !== undefined ? { isTaxable: fields.isTaxable } : {}),
      ...(fields.isPfApplicable !== undefined ? { isPfApplicable: fields.isPfApplicable } : {}),
      ...(fields.isEsiApplicable !== undefined ? { isEsiApplicable: fields.isEsiApplicable } : {}),
      ...(fields.reason !== undefined ? { reason: fields.reason } : {}),
    },
  });

  await writeAuditLog(db, {
    organizationId,
    actorEmployeeId,
    action: existing.type === "TDS_OVERRIDE" ? "tds_override.update" : "adjustment.update",
    entityType: "PayrollAdjustment",
    entityId: adjustment.id,
    metadata: { type: existing.type, before: { amount: existing.amount.toNumber() }, after: { amount: adjustment.amount.toNumber() } },
  });

  return adjustment;
};

export const deleteAdjustment = async (
  db: Db,
  params: { organizationId: string; adjustmentId: string; actorEmployeeId: string },
) => {
  const { organizationId, adjustmentId, actorEmployeeId } = params;
  const existing = await db.payrollAdjustment.findFirst({ where: { id: adjustmentId, organizationId } });
  if (!existing) throw new AppError(404, "NOT_FOUND", "Adjustment not found");
  await assertRunEditable(db, existing.payrollRunId, organizationId);

  await db.payrollAdjustment.delete({ where: { id: adjustmentId } });

  await writeAuditLog(db, {
    organizationId,
    actorEmployeeId,
    action: existing.type === "TDS_OVERRIDE" ? "tds_override.delete" : "adjustment.delete",
    entityType: "PayrollAdjustment",
    entityId: existing.id,
    metadata: { type: existing.type, label: existing.label, amount: existing.amount.toNumber(), employeeId: existing.employeeId },
  });
};

export const listAdjustmentsForRun = async (
  db: Db,
  params: { organizationId: string; payrollRunId: string },
) => {
  const { organizationId, payrollRunId } = params;
  return db.payrollAdjustment.findMany({
    where: { payrollRunId, organizationId },
    include: {
      employee: { select: { id: true, fullName: true, employeeCode: true } },
      createdBy: { select: { id: true, fullName: true } },
    },
    orderBy: { createdAt: "asc" },
  });
};

export const listAdjustmentsForEmployee = async (
  db: Db,
  params: { organizationId: string; payrollRunId: string; employeeId: string },
) => {
  return db.payrollAdjustment.findMany({
    where: { payrollRunId: params.payrollRunId, employeeId: params.employeeId, organizationId: params.organizationId },
    orderBy: { createdAt: "asc" },
  });
};
