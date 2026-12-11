import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../../core/prisma.js";
import { EmployeeRole } from "../../generated/prisma/client.js";
import { AppError } from "../../core/errors.js";
import { ok } from "../../core/response.js";
import {
  panSchema, uanSchema, esicSchema, ifscSchema, bankAccountSchema,
  paymentModeSchema, vpfTypeSchema,
} from "./statutoryValidation.js";
import { getStatutoryInfoMasked, revealStatutoryFields, upsertStatutoryInfo } from "./statutoryInfo.service.js";
import {
  submitBankChangeRequest, listBankChangeRequests, decideBankChangeRequest,
  getMyPendingChangeRequest,
} from "./bankChangeRequest.service.js";

const ADMIN_ROLES = [EmployeeRole.ADMIN];
const idParamSchema = z.object({ id: z.string().min(1) });

const PF_BASE_VALUES = ["STATUTORY_CEILING", "ACTUAL_WAGES", "CUSTOM_CAP"] as const;

const upsertSchema = z.object({
  pan: panSchema.nullable().optional(),
  uan: uanSchema.nullable().optional(),
  esicNumber: esicSchema.nullable().optional(),
  bankAccount: bankAccountSchema.nullable().optional(),
  bankIfsc: ifscSchema.nullable().optional(),
  bankName: z.string().trim().min(1).max(200).nullable().optional(),
  accountHolderName: z.string().trim().min(1).max(200).nullable().optional(),
  paymentMode: paymentModeSchema.optional(),
  fatherOrSpouseName: z.string().trim().min(1).max(200).nullable().optional(),
  pfApplicable: z.boolean().nullable().optional(),
  pfOptOutReason: z.string().trim().min(1).max(500).nullable().optional(),
  pfExcludedDeclared: z.boolean().optional(),
  pfExcludedDeclaredDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  pfOnActualWages: z.boolean().nullable().optional(),
  employeePfBaseOverride: z.enum(PF_BASE_VALUES).nullable().optional(),
  employerPfBaseOverride: z.enum(PF_BASE_VALUES).nullable().optional(),
  customCapOverride: z.number().positive().nullable().optional(),
  epsEligible: z.boolean().nullable().optional(),
  esiApplicable: z.boolean().nullable().optional(),
  esiMode: z.enum(["AUTO", "EXEMPT"]).optional(),
  esiExemptReason: z.string().trim().min(1).max(500).nullable().optional(),
  isPersonWithDisability: z.boolean().optional(),
  ptApplicable: z.boolean().nullable().optional(),
  vpfType: vpfTypeSchema.optional(),
  vpfValue: z.number().nonnegative().nullable().optional(),
}).superRefine((data, ctx) => {
  if (data.pfApplicable === false && !data.pfOptOutReason) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "pfOptOutReason required when turning PF off", path: ["pfOptOutReason"] });
  }
  if (data.esiMode === "EXEMPT" && !data.esiExemptReason) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "esiExemptReason required when setting ESI to EXEMPT", path: ["esiExemptReason"] });
  }
});

const revealSchema = z.object({
  fields: z.array(z.enum(["pan", "uan", "esicNumber", "bankAccount"])).min(1),
});

const changeRequestSchema = z.object({
  bankAccount: bankAccountSchema.optional(),
  bankIfsc: ifscSchema.optional(),
  bankName: z.string().trim().min(1).max(200).optional(),
  accountHolderName: z.string().trim().min(1).max(200).optional(),
  pan: panSchema.optional(),
  uan: uanSchema.optional(),
  employeeNote: z.string().trim().max(500).optional(),
});

const decideSchema = z.object({
  decision: z.enum(["APPROVED", "REJECTED"]),
  adminNote: z.string().trim().max(500).optional(),
});

const listQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().positive().max(100).default(20),
  status: z.enum(["PENDING", "APPROVED", "REJECTED"]).optional(),
});

export const statutoryInfoRoutes = async (app: FastifyInstance) => {
  // GET masked statutory info — ADMIN for any employee, or self
  app.get("/employees/:id/statutory", { preHandler: app.requireAuth }, async (request) => {
    const { organizationId, employeeId: requesterId, role } = request.auth;
    const { id } = idParamSchema.parse(request.params);

    if (role !== EmployeeRole.ADMIN && requesterId !== id) {
      throw new AppError(403, "FORBIDDEN", "You may only view your own statutory info");
    }

    const info = await getStatutoryInfoMasked(prisma, { organizationId, employeeId: id });
    return ok({ statutoryInfo: info });
  });

  // PUT statutory info — ADMIN only
  app.put("/employees/:id/statutory", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request) => {
    const { organizationId, employeeId: actorId } = request.auth;
    const { id } = idParamSchema.parse(request.params);
    const body = upsertSchema.parse(request.body);

    const info = await upsertStatutoryInfo(prisma, {
      organizationId,
      employeeId: id,
      actorEmployeeId: actorId,
      ...body,
    });
    return ok({ statutoryInfo: info });
  });

  // POST reveal — ADMIN only, audited
  app.post("/employees/:id/statutory/reveal", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request) => {
    const { organizationId, employeeId: actorId } = request.auth;
    const { id } = idParamSchema.parse(request.params);
    const { fields } = revealSchema.parse(request.body);

    const revealed = await revealStatutoryFields(prisma, {
      organizationId,
      employeeId: id,
      actorEmployeeId: actorId,
      fields,
    });
    return ok({ revealed });
  });

  // Employee self-service: submit a change request
  app.post("/employees/me/statutory/change-request", { preHandler: app.requireAuth }, async (request) => {
    const { organizationId, employeeId } = request.auth;
    const body = changeRequestSchema.parse(request.body);

    const cr = await submitBankChangeRequest(prisma, { organizationId, employeeId, ...body });
    return ok({ changeRequest: { id: cr.id, status: cr.status, createdAt: cr.createdAt } });
  });

  // Employee: get my pending change request
  app.get("/employees/me/statutory/change-request", { preHandler: app.requireAuth }, async (request) => {
    const { organizationId, employeeId } = request.auth;
    const cr = await getMyPendingChangeRequest(prisma, { organizationId, employeeId });
    return ok({ changeRequest: cr });
  });

  // Admin: list change requests
  app.get("/change-requests", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request) => {
    const { organizationId } = request.auth;
    const query = listQuerySchema.parse(request.query);
    const result = await listBankChangeRequests(prisma, { organizationId, ...query });
    return ok(result);
  });

  // Admin: approve/reject change request
  app.post("/change-requests/:id/decide", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request) => {
    const { organizationId, employeeId: actorId } = request.auth;
    const { id } = idParamSchema.parse(request.params);
    const { decision, adminNote } = decideSchema.parse(request.body);

    const cr = await decideBankChangeRequest(prisma, {
      organizationId,
      requestId: id,
      actorEmployeeId: actorId,
      decision,
      adminNote,
    });
    return ok({ changeRequest: { id: cr.id, status: cr.status, decidedAt: cr.decidedAt } });
  });
};
