import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../../core/prisma.js";
import { EmployeeRole } from "../../generated/prisma/client.js";
import { ok } from "../../core/response.js";
import {
  createAdjustment,
  updateAdjustment,
  deleteAdjustment,
  listAdjustmentsForRun,
  listAdjustmentsForEmployee,
} from "./adjustment.service.js";

const ADMIN_ROLES = [EmployeeRole.ADMIN];

const createSchema = z.object({
  employeeId: z.string().min(1),
  type: z.enum(["ONE_TIME_EARNING", "ONE_TIME_DEDUCTION", "ARREAR", "TDS_OVERRIDE"]),
  componentCode: z.string().nullable().optional(),
  label: z.string().min(1),
  amount: z.number().positive(),
  isTaxable: z.boolean().optional(),
  isPfApplicable: z.boolean().optional(),
  isEsiApplicable: z.boolean().optional(),
  reason: z.string().min(1),
});

const updateSchema = z.object({
  label: z.string().min(1).optional(),
  amount: z.number().positive().optional(),
  isTaxable: z.boolean().optional(),
  isPfApplicable: z.boolean().optional(),
  isEsiApplicable: z.boolean().optional(),
  reason: z.string().min(1).optional(),
});

export const adjustmentRoutes = async (app: FastifyInstance) => {
  app.get("/payroll-runs/:runId/adjustments", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request) => {
    const { runId } = z.object({ runId: z.string().min(1) }).parse(request.params);
    const adjustments = await listAdjustmentsForRun(prisma, { organizationId: request.auth.organizationId, payrollRunId: runId });
    return ok({ adjustments });
  });

  app.get("/payroll-runs/:runId/employees/:employeeId/adjustments", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request) => {
    const { runId, employeeId } = z.object({ runId: z.string().min(1), employeeId: z.string().min(1) }).parse(request.params);
    const adjustments = await listAdjustmentsForEmployee(prisma, { organizationId: request.auth.organizationId, payrollRunId: runId, employeeId });
    return ok({ adjustments });
  });

  app.post("/payroll-runs/:runId/adjustments", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request, reply) => {
    const { runId } = z.object({ runId: z.string().min(1) }).parse(request.params);
    const body = createSchema.parse(request.body);
    const adjustment = await createAdjustment(prisma, {
      organizationId: request.auth.organizationId,
      payrollRunId: runId,
      actorEmployeeId: request.auth.employeeId,
      ...body,
    });
    reply.status(201);
    return ok({ adjustment });
  });

  app.put("/adjustments/:id", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = updateSchema.parse(request.body);
    const adjustment = await updateAdjustment(prisma, {
      organizationId: request.auth.organizationId,
      adjustmentId: id,
      actorEmployeeId: request.auth.employeeId,
      ...body,
    });
    return ok({ adjustment });
  });

  app.delete("/adjustments/:id", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
    await deleteAdjustment(prisma, {
      organizationId: request.auth.organizationId,
      adjustmentId: id,
      actorEmployeeId: request.auth.employeeId,
    });
    return ok({ deleted: true });
  });
};
