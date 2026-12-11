import type { PrismaClient } from "../../generated/prisma/client.js";
import { AppError } from "../../core/errors.js";
import { writeAuditLog } from "../employees/auditLog.service.js";

export interface CreateTdsChallanParams {
  organizationId: string;
  financialYear: string;
  month: number;
  bsrCode: string;
  challanSerialNo: string;
  depositDate: Date;
  taxAmount: number;
  surchargeAmount?: number;
  cessAmount?: number;
  interestAmount?: number;
  feeAmount?: number;
  linkedRunIds?: string[];
  notes?: string;
  actorEmployeeId: string;
}

export const createTdsChallan = async (prisma: PrismaClient, params: CreateTdsChallanParams) => {
  const { organizationId, actorEmployeeId, ...data } = params;
  const totalAmount = (data.taxAmount ?? 0) + (data.surchargeAmount ?? 0) + (data.cessAmount ?? 0) + (data.interestAmount ?? 0) + (data.feeAmount ?? 0);

  const challan = await prisma.tdsChallan.create({
    data: {
      organizationId,
      financialYear: data.financialYear,
      month: data.month,
      bsrCode: data.bsrCode,
      challanSerialNo: data.challanSerialNo,
      depositDate: data.depositDate,
      taxAmount: data.taxAmount,
      surchargeAmount: data.surchargeAmount ?? 0,
      cessAmount: data.cessAmount ?? 0,
      interestAmount: data.interestAmount ?? 0,
      feeAmount: data.feeAmount ?? 0,
      totalAmount,
      linkedRunIds: data.linkedRunIds ?? [],
      notes: data.notes,
      createdById: actorEmployeeId,
    },
  });

  await writeAuditLog(prisma, {
    organizationId, actorEmployeeId,
    action: "tds_challan.create",
    entityType: "TdsChallan", entityId: challan.id,
    metadata: { financialYear: data.financialYear, month: data.month, totalAmount },
  });

  return challan;
};

export const updateTdsChallan = async (
  prisma: PrismaClient,
  params: { organizationId: string; challanId: string; actorEmployeeId: string } & Partial<Omit<CreateTdsChallanParams, "organizationId" | "actorEmployeeId">>,
) => {
  const { organizationId, challanId, actorEmployeeId, ...updates } = params;

  const existing = await prisma.tdsChallan.findFirst({ where: { id: challanId, organizationId } });
  if (!existing) throw new AppError(404, "NOT_FOUND", "TDS challan not found");

  const taxAmount = updates.taxAmount ?? existing.taxAmount.toNumber();
  const surchargeAmount = updates.surchargeAmount ?? existing.surchargeAmount.toNumber();
  const cessAmount = updates.cessAmount ?? existing.cessAmount.toNumber();
  const interestAmount = updates.interestAmount ?? existing.interestAmount.toNumber();
  const feeAmount = updates.feeAmount ?? existing.feeAmount.toNumber();
  const totalAmount = taxAmount + surchargeAmount + cessAmount + interestAmount + feeAmount;

  const challan = await prisma.tdsChallan.update({
    where: { id: challanId },
    data: { ...updates, totalAmount, depositDate: updates.depositDate ?? undefined },
  });

  await writeAuditLog(prisma, {
    organizationId, actorEmployeeId,
    action: "tds_challan.update",
    entityType: "TdsChallan", entityId: challanId,
    metadata: { totalAmount },
  });

  return challan;
};

export const listTdsChallans = async (
  prisma: PrismaClient,
  params: { organizationId: string; financialYear?: string },
) => {
  return prisma.tdsChallan.findMany({
    where: { organizationId: params.organizationId, ...(params.financialYear ? { financialYear: params.financialYear } : {}) },
    orderBy: [{ depositDate: "desc" }],
  });
};

export const deleteTdsChallan = async (
  prisma: PrismaClient,
  params: { organizationId: string; challanId: string; actorEmployeeId: string },
) => {
  const { organizationId, challanId, actorEmployeeId } = params;
  const existing = await prisma.tdsChallan.findFirst({ where: { id: challanId, organizationId } });
  if (!existing) throw new AppError(404, "NOT_FOUND", "TDS challan not found");

  await prisma.tdsChallan.delete({ where: { id: challanId } });

  await writeAuditLog(prisma, {
    organizationId, actorEmployeeId,
    action: "tds_challan.delete",
    entityType: "TdsChallan", entityId: challanId,
    metadata: { financialYear: existing.financialYear, month: existing.month },
  });
};
