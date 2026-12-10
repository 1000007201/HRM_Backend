import type { PrismaClient } from "../../generated/prisma/client.js";
import { AppError } from "../../core/errors.js";
import { encrypt, decrypt, last4 } from "../../core/crypto.js";
import { writeAuditLog } from "./auditLog.service.js";
import { sendEmail } from "../../core/email.js";
import { maskGeneric, maskPan } from "./statutoryValidation.js";

export interface SubmitChangeRequestParams {
  organizationId: string;
  employeeId: string;
  bankAccount?: string;
  bankIfsc?: string;
  bankName?: string;
  accountHolderName?: string;
  pan?: string;
  uan?: string;
  employeeNote?: string;
}

export const submitBankChangeRequest = async (prisma: PrismaClient, params: SubmitChangeRequestParams) => {
  const { organizationId, employeeId, ...fields } = params;

  const pending = await prisma.bankChangeRequest.findFirst({
    where: { organizationId, employeeId, status: "PENDING" },
  });
  if (pending) {
    throw new AppError(409, "CONFLICT", "You already have a pending change request");
  }

  const request = await prisma.bankChangeRequest.create({
    data: {
      organizationId,
      employeeId,
      bankAccountEncrypted: fields.bankAccount ? encrypt(fields.bankAccount) : null,
      bankAccountLast4: fields.bankAccount ? last4(fields.bankAccount) : null,
      bankIfsc: fields.bankIfsc ?? null,
      bankName: fields.bankName ?? null,
      accountHolderName: fields.accountHolderName ?? null,
      panEncrypted: fields.pan ? encrypt(fields.pan) : null,
      panLast4: fields.pan ? last4(fields.pan) : null,
      uanEncrypted: fields.uan ? encrypt(fields.uan) : null,
      uanLast4: fields.uan ? last4(fields.uan) : null,
      employeeNote: fields.employeeNote ?? null,
    },
  });

  await writeAuditLog(prisma, {
    organizationId,
    actorEmployeeId: employeeId,
    action: "SUBMIT_CHANGE_REQUEST",
    entityType: "BankChangeRequest",
    entityId: request.id,
  });

  const employee = await prisma.employee.findUniqueOrThrow({ where: { id: employeeId }, select: { email: true, fullName: true } });
  sendEmail({
    to: employee.email,
    subject: "Bank/Statutory change request submitted",
    html: `<p>Hi ${employee.fullName.split(" ")[0]},</p><p>Your change request has been submitted and is pending admin approval.</p>`,
  }).catch(() => {});

  return request;
};

export const listBankChangeRequests = async (
  prisma: PrismaClient,
  params: { organizationId: string; status?: string; page: number; pageSize: number },
) => {
  const { organizationId, status, page, pageSize } = params;
  const where = { organizationId, ...(status ? { status: status as "PENDING" | "APPROVED" | "REJECTED" } : {}) };
  const [requests, total] = await Promise.all([
    prisma.bankChangeRequest.findMany({
      where,
      include: { employee: { select: { id: true, fullName: true, employeeCode: true } } },
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.bankChangeRequest.count({ where }),
  ]);

  return {
    requests: requests.map((r) => ({
      ...r,
      bankAccountMasked: r.bankAccountLast4 ? maskGeneric(r.bankAccountLast4) : null,
      panMasked: r.panLast4 ? maskPan(r.panLast4) : null,
      uanMasked: r.uanLast4 ? maskGeneric(r.uanLast4) : null,
      bankAccountEncrypted: undefined,
      panEncrypted: undefined,
      uanEncrypted: undefined,
    })),
    page,
    pageSize,
    total,
  };
};

export const decideBankChangeRequest = async (
  prisma: PrismaClient,
  params: {
    organizationId: string;
    requestId: string;
    actorEmployeeId: string;
    decision: "APPROVED" | "REJECTED";
    adminNote?: string;
  },
) => {
  const { organizationId, requestId, actorEmployeeId, decision, adminNote } = params;

  const request = await prisma.bankChangeRequest.findFirst({
    where: { id: requestId, organizationId, status: "PENDING" },
  });
  if (!request) {
    throw new AppError(404, "NOT_FOUND", "Pending change request not found");
  }

  return prisma.$transaction(async (tx) => {
    const updated = await tx.bankChangeRequest.update({
      where: { id: requestId },
      data: { status: decision, decidedById: actorEmployeeId, decidedAt: new Date(), adminNote: adminNote ?? null },
    });

    if (decision === "APPROVED") {
      const updateData: Record<string, unknown> = {};
      if (request.bankAccountEncrypted) {
        updateData.bankAccountEncrypted = request.bankAccountEncrypted;
        updateData.bankAccountLast4 = request.bankAccountLast4;
      }
      if (request.bankIfsc) updateData.bankIfsc = request.bankIfsc;
      if (request.bankName) updateData.bankName = request.bankName;
      if (request.accountHolderName) updateData.accountHolderName = request.accountHolderName;
      if (request.panEncrypted) {
        updateData.panEncrypted = request.panEncrypted;
        updateData.panLast4 = request.panLast4;
        const decryptedPan = decrypt(request.panEncrypted);
        const { blindIndex: computeIndex } = await import("../../core/crypto.js");
        updateData.panBlindIndex = computeIndex(decryptedPan);
      }
      if (request.uanEncrypted) {
        updateData.uanEncrypted = request.uanEncrypted;
        updateData.uanLast4 = request.uanLast4;
      }

      if (Object.keys(updateData).length > 0) {
        await tx.employeeStatutoryInfo.upsert({
          where: { employeeId: request.employeeId },
          create: { employeeId: request.employeeId, organizationId, ...updateData },
          update: updateData,
        });
      }
    }

    await writeAuditLog(tx, {
      organizationId,
      actorEmployeeId,
      action: `CHANGE_REQUEST_${decision}`,
      entityType: "BankChangeRequest",
      entityId: requestId,
      metadata: { employeeId: request.employeeId },
    });

    const employee = await tx.employee.findUniqueOrThrow({ where: { id: request.employeeId }, select: { email: true, fullName: true } });
    const statusText = decision === "APPROVED" ? "approved and applied" : "rejected";
    sendEmail({
      to: employee.email,
      subject: `Bank/Statutory change request ${statusText}`,
      html: `<p>Hi ${employee.fullName.split(" ")[0]},</p><p>Your change request has been <strong>${statusText}</strong>.</p>${adminNote ? `<p>Note: ${adminNote}</p>` : ""}`,
    }).catch(() => {});

    return updated;
  });
};

export const getMyPendingChangeRequest = async (
  prisma: PrismaClient,
  params: { organizationId: string; employeeId: string },
) => {
  return prisma.bankChangeRequest.findFirst({
    where: { organizationId: params.organizationId, employeeId: params.employeeId, status: "PENDING" },
    select: {
      id: true, status: true, bankAccountLast4: true, bankIfsc: true,
      bankName: true, accountHolderName: true, panLast4: true, uanLast4: true,
      employeeNote: true, createdAt: true,
    },
  });
};
