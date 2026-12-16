import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../../core/prisma.js";
import { EmployeeRole } from "../../generated/prisma/client.js";
import { ok } from "../../core/response.js";
import { getQueueInstance, PAYSLIP_BATCH_TRIGGER_QUEUE } from "../../lib/queue.js";
import {
  approvePayrollRun,
  cancelPayrollRun,
  createPayrollRun,
  getPayrollRun,
  getPreRunWarnings,
  listPayrollRuns,
  markPayrollRunPaid,
  processPayrollRun,
  getEmployeePayrollPreview,
  previewArrears,
} from "./payrollRuns.service.js";

const ADMIN_ROLES = [EmployeeRole.ADMIN];

const runIdParamSchema = z.object({ id: z.string().min(1) });
const createRunSchema = z.object({ month: z.number().int().min(1).max(12), year: z.number().int().min(2000) });
const listQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().positive().max(100).default(20),
});

export const payrollRunRoutes = async (app: FastifyInstance) => {
  app.post("/payroll-runs", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request, reply) => {
    const { organizationId } = request.auth;
    const body = createRunSchema.parse(request.body);

    const run = await createPayrollRun(prisma, { organizationId, actorEmployeeId: request.auth.employeeId, ...body });
    reply.status(201);
    return ok({ run });
  });

  app.get("/payroll-runs", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request) => {
    const { organizationId } = request.auth;
    const { page, pageSize } = listQuerySchema.parse(request.query);

    return ok(await listPayrollRuns(prisma, { organizationId, page, pageSize }));
  });

  app.get("/payroll-runs/:id", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request) => {
    const { organizationId } = request.auth;
    const { id } = runIdParamSchema.parse(request.params);

    const run = await getPayrollRun(prisma, { organizationId, runId: id });
    return ok({ run });
  });

  app.get("/payroll-runs/:id/warnings", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request) => {
    const { organizationId } = request.auth;
    const { id } = runIdParamSchema.parse(request.params);

    const warnings = await getPreRunWarnings(prisma, { organizationId, runId: id });
    return ok({ warnings });
  });

  app.post("/payroll-runs/:id/process", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request) => {
    const { organizationId, employeeId } = request.auth;
    const { id } = runIdParamSchema.parse(request.params);

    const run = await processPayrollRun(prisma, { organizationId, runId: id, actorEmployeeId: employeeId });
    return ok({ run });
  });

  app.post("/payroll-runs/:id/reprocess", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request) => {
    const { organizationId, employeeId } = request.auth;
    const { id } = runIdParamSchema.parse(request.params);

    const run = await processPayrollRun(prisma, { organizationId, runId: id, actorEmployeeId: employeeId });
    return ok({ run });
  });

  app.post("/payroll-runs/:id/approve", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request) => {
    const { organizationId, employeeId } = request.auth;
    const { id } = runIdParamSchema.parse(request.params);

    const run = await approvePayrollRun(prisma, { organizationId, runId: id, approvedByEmployeeId: employeeId });

    // Fire-and-forget: the API responds with the approved run immediately,
    // PDFs/emails generate in the background — see payslip-worker.ts.
    const boss = await getQueueInstance();
    await boss.send(PAYSLIP_BATCH_TRIGGER_QUEUE, { payrollRunId: run.id, organizationId, sendEmail: true });

    return ok({ run });
  });

  app.post("/payroll-runs/:id/pay", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request) => {
    const { organizationId } = request.auth;
    const { id } = runIdParamSchema.parse(request.params);

    const run = await markPayrollRunPaid(prisma, { organizationId, runId: id });
    return ok({ run });
  });

  app.post("/payroll-runs/:id/cancel", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request) => {
    const { organizationId } = request.auth;
    const { id } = runIdParamSchema.parse(request.params);

    const run = await cancelPayrollRun(prisma, { organizationId, runId: id });
    return ok({ run });
  });

  // Dry-run payroll preview for a single employee (no DB writes).
  const previewQuerySchema = z.object({
    month: z.coerce.number().int().min(1).max(12),
    year: z.coerce.number().int().min(2000),
  });

  app.get("/employees/:employeeId/payroll-preview", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request) => {
    const { organizationId } = request.auth;
    const { employeeId } = z.object({ employeeId: z.string().min(1) }).parse(request.params);
    const { month, year } = previewQuerySchema.parse(request.query);
    const preview = await getEmployeePayrollPreview(prisma, { organizationId, employeeId, month, year });
    return ok({ preview });
  });

  // Read-only arrears preview for all employees (no DB writes).
  app.get("/payroll-runs/arrears-preview", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request) => {
    const { organizationId } = request.auth;
    const { month, year } = previewQuerySchema.parse(request.query);
    const previews = await previewArrears(prisma, { organizationId, month, year });
    return ok({ arrears: previews });
  });
};
