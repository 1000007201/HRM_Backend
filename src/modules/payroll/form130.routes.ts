import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../../core/prisma.js";
import { EmployeeRole } from "../../generated/prisma/client.js";
import { ok } from "../../core/response.js";
import { generateForm130PartB, publishForm130, getForm130ForEmployee, listForm130Certificates } from "./form130.service.js";
import { getForm138Export } from "./form138.service.js";
import { getTaxWorksheet } from "./taxWorksheet.service.js";

const ADMIN_ROLES = [EmployeeRole.ADMIN];

const fySchema = z.object({ financialYear: z.string().regex(/^\d{4}-\d{4}$/) });
const empFySchema = z.object({ employeeId: z.string().min(1), financialYear: z.string().regex(/^\d{4}-\d{4}$/) });
const quarterSchema = z.object({ financialYear: z.string().regex(/^\d{4}-\d{4}$/), quarter: z.coerce.number().int().min(1).max(4) });

export const complianceRoutes = async (app: FastifyInstance) => {
  // --- Form 138 (24Q) quarterly export ---
  app.get("/compliance/form138", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request, reply) => {
    const { organizationId, employeeId } = request.auth;
    const { financialYear, quarter } = quarterSchema.parse(request.query);
    const { buffer, fileName, validation } = await getForm138Export(prisma, {
      organizationId, financialYear, quarter: quarter as 1 | 2 | 3 | 4, actorEmployeeId: employeeId,
    });
    // Return validation alongside the file download link, or just stream the file
    reply.header("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    reply.header("Content-Disposition", `attachment; filename="${fileName}"`);
    return reply.send(buffer);
  });

  app.get("/compliance/form138/validate", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request) => {
    const { organizationId, employeeId } = request.auth;
    const { financialYear, quarter } = quarterSchema.parse(request.query);
    const { validation } = await getForm138Export(prisma, {
      organizationId, financialYear, quarter: quarter as 1 | 2 | 3 | 4, actorEmployeeId: employeeId,
    });
    return ok({ validation });
  });

  // --- Form 130 (Form 16) ---
  app.post("/compliance/form130/generate", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request, reply) => {
    const { organizationId, employeeId: actorId } = request.auth;
    const { employeeId, financialYear } = empFySchema.parse(request.body);
    const { pdfBuffer, fileName } = await generateForm130PartB(prisma, { organizationId, employeeId, financialYear, actorEmployeeId: actorId });
    reply.header("Content-Type", "application/pdf");
    reply.header("Content-Disposition", `attachment; filename="${fileName}"`);
    return reply.send(pdfBuffer);
  });

  app.post("/compliance/form130/publish", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request) => {
    const { organizationId, employeeId } = request.auth;
    const { financialYear } = fySchema.parse(request.body);
    const result = await publishForm130(prisma, { organizationId, financialYear, actorEmployeeId: employeeId });
    return ok(result);
  });

  app.get("/compliance/form130", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request) => {
    const { organizationId } = request.auth;
    const { financialYear } = fySchema.parse(request.query);
    const certificates = await listForm130Certificates(prisma, { organizationId, financialYear });
    return ok({ certificates });
  });

  // Employee self-service: view own Form 130/16
  app.get("/employees/:employeeId/form130/:financialYear", async (request) => {
    const { organizationId, employeeId: requestingId, role } = request.auth;
    const { employeeId, financialYear } = empFySchema.parse(request.params);
    const cert = await getForm130ForEmployee(prisma, {
      organizationId, employeeId, financialYear, requestingEmployeeId: requestingId, requestingRole: role,
    });
    return ok({ certificate: cert });
  });

  // Employee self-service: download own Form 130 Part B PDF
  app.get("/employees/:employeeId/form130/:financialYear/pdf", async (request, reply) => {
    const { organizationId, employeeId: requestingId, role } = request.auth;
    const { employeeId, financialYear } = empFySchema.parse(request.params);
    // Access check
    await getForm130ForEmployee(prisma, {
      organizationId, employeeId, financialYear, requestingEmployeeId: requestingId, requestingRole: role,
    });
    // Generate fresh Part B
    const { pdfBuffer, fileName } = await generateForm130PartB(prisma, { organizationId, employeeId, financialYear, actorEmployeeId: requestingId });
    reply.header("Content-Type", "application/pdf");
    reply.header("Content-Disposition", `attachment; filename="${fileName}"`);
    return reply.send(pdfBuffer);
  });

  // --- Employee Tax Worksheet ("My Tax") ---
  app.get("/employees/:employeeId/tax-worksheet", async (request) => {
    const { organizationId, employeeId: requestingId, role } = request.auth;
    const { employeeId } = z.object({ employeeId: z.string().min(1) }).parse(request.params);
    const worksheet = await getTaxWorksheet(prisma, {
      organizationId, employeeId, requestingEmployeeId: requestingId, requestingRole: role,
    });
    return ok({ worksheet });
  });

  // --- Payment status (bank reconciliation) ---
  app.put("/payroll-runs/:runId/payment-status", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request) => {
    const { organizationId, employeeId: actorId } = request.auth;
    const { runId } = z.object({ runId: z.string().min(1) }).parse(request.params);
    const body = z.object({
      updates: z.array(z.object({
        payslipId: z.string().min(1),
        status: z.enum(["PAID", "FAILED"]),
      })),
    }).parse(request.body);

    const run = await prisma.payrollRun.findFirst({ where: { id: runId, organizationId, status: "APPROVED" } });
    if (!run) {
      const { AppError } = await import("../../core/errors.js");
      throw new AppError(409, "CONFLICT", "Payment status can only be updated on APPROVED runs");
    }

    for (const update of body.updates) {
      await prisma.payslip.updateMany({
        where: { id: update.payslipId, payrollRunId: runId },
        data: { paymentStatus: update.status },
      });
    }

    const { writeAuditLog } = await import("../employees/auditLog.service.js");
    await writeAuditLog(prisma, {
      organizationId, actorEmployeeId: actorId,
      action: "payroll_run.update_payment_status",
      entityType: "PayrollRun", entityId: runId,
      metadata: { updateCount: body.updates.length },
    });

    return ok({ updated: body.updates.length });
  });

  // Mark run as PAID — requires all payslips PAID or explicit confirmation
  app.post("/payroll-runs/:runId/confirm-paid", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request) => {
    const { organizationId } = request.auth;
    const { runId } = z.object({ runId: z.string().min(1) }).parse(request.params);
    const { force } = z.object({ force: z.boolean().optional() }).parse(request.body ?? {});

    const run = await prisma.payrollRun.findFirst({ where: { id: runId, organizationId, status: "APPROVED" } });
    if (!run) {
      const { AppError } = await import("../../core/errors.js");
      throw new AppError(409, "CONFLICT", "Only an APPROVED run can be marked paid");
    }

    if (!force) {
      const failedCount = await prisma.payslip.count({ where: { payrollRunId: runId, paymentStatus: "FAILED" } });
      const pendingCount = await prisma.payslip.count({ where: { payrollRunId: runId, paymentStatus: "PENDING" } });
      if (failedCount > 0 || pendingCount > 0) {
        return ok({ requiresConfirmation: true, failedCount, pendingCount, message: "Some payments are not marked as PAID. Set force=true to proceed." });
      }
    }

    await prisma.payrollRun.update({ where: { id: runId }, data: { status: "PAID", paidAt: new Date() } });
    return ok({ status: "PAID" });
  });
};
