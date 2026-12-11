import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../../../core/prisma.js";
import { EmployeeRole } from "../../../generated/prisma/client.js";
import { ok } from "../../../core/response.js";
import {
  getPayrollRegisterXlsx, getPayrollRegisterCsv,
  getBankFileValidation, getBankFileCsv,
  getPfEcrText, getEsiFile, getPtReport,
} from "./exports.service.js";

const ADMIN_ROLES = [EmployeeRole.ADMIN];
const runIdSchema = z.object({ runId: z.string().min(1) });

export const exportsRoutes = async (app: FastifyInstance) => {
  // --- Payroll Register ---
  app.get("/payroll-runs/:runId/exports/register.xlsx", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request, reply) => {
    const { organizationId, employeeId } = request.auth;
    const { runId } = runIdSchema.parse(request.params);
    const { buffer, fileName } = await getPayrollRegisterXlsx(prisma, { organizationId, runId, actorEmployeeId: employeeId });
    reply.header("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    reply.header("Content-Disposition", `attachment; filename="${fileName}"`);
    return reply.send(buffer);
  });

  app.get("/payroll-runs/:runId/exports/register.csv", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request, reply) => {
    const { organizationId, employeeId } = request.auth;
    const { runId } = runIdSchema.parse(request.params);
    const { csv, fileName } = await getPayrollRegisterCsv(prisma, { organizationId, runId, actorEmployeeId: employeeId });
    reply.header("Content-Type", "text/csv");
    reply.header("Content-Disposition", `attachment; filename="${fileName}"`);
    return reply.send(csv);
  });

  // --- Bank File ---
  app.get("/payroll-runs/:runId/exports/bank-file/validate", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request) => {
    const { organizationId } = request.auth;
    const { runId } = runIdSchema.parse(request.params);
    const validation = await getBankFileValidation(prisma, { organizationId, runId });
    return ok({
      includedCount: validation.included.length,
      excludedCash: validation.excludedCash.map((e) => ({ fullName: e.fullName, employeeCode: e.employeeCode })),
      excludedZeroNet: validation.excludedZeroNet.map((e) => ({ fullName: e.fullName, employeeCode: e.employeeCode })),
      missingBankDetails: validation.missingBankDetails,
    });
  });

  app.get("/payroll-runs/:runId/exports/bank-file.csv", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request, reply) => {
    const { organizationId, employeeId } = request.auth;
    const { runId } = runIdSchema.parse(request.params);
    const { csv, fileName } = await getBankFileCsv(prisma, { organizationId, runId, actorEmployeeId: employeeId });
    reply.header("Content-Type", "text/csv");
    reply.header("Content-Disposition", `attachment; filename="${fileName}"`);
    return reply.send(csv);
  });

  // --- PF ECR ---
  app.get("/payroll-runs/:runId/exports/pf-ecr/validate", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request) => {
    const { organizationId } = request.auth;
    const { runId } = runIdSchema.parse(request.params);
    // Quick validate without generating
    const result = await getPfEcrText(prisma, { organizationId, runId, actorEmployeeId: request.auth.employeeId });
    return ok({
      includedCount: result.validation.included.length,
      missingUan: result.validation.missingUan.map((e) => ({ fullName: e.fullName })),
      summary: result.summary,
    });
  });

  app.get("/payroll-runs/:runId/exports/pf-ecr.txt", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request, reply) => {
    const { organizationId, employeeId } = request.auth;
    const { runId } = runIdSchema.parse(request.params);
    const result = await getPfEcrText(prisma, { organizationId, runId, actorEmployeeId: employeeId });
    reply.header("Content-Type", "text/plain");
    reply.header("Content-Disposition", `attachment; filename="${result.fileName}"`);
    return reply.send(result.text);
  });

  // --- ESI File ---
  app.get("/payroll-runs/:runId/exports/esi-file/validate", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request) => {
    const { organizationId } = request.auth;
    const { runId } = runIdSchema.parse(request.params);
    const result = await getEsiFile(prisma, { organizationId, runId, actorEmployeeId: request.auth.employeeId });
    return ok({
      includedCount: result.validation.included.length,
      missingEsicNumber: result.validation.missingEsicNumber.map((e) => ({ fullName: e.fullName })),
      summary: result.summary,
    });
  });

  app.get("/payroll-runs/:runId/exports/esi-file.csv", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request, reply) => {
    const { organizationId, employeeId } = request.auth;
    const { runId } = runIdSchema.parse(request.params);
    const result = await getEsiFile(prisma, { organizationId, runId, actorEmployeeId: employeeId });
    reply.header("Content-Type", "text/csv");
    reply.header("Content-Disposition", `attachment; filename="${result.fileName}"`);
    return reply.send(result.csv);
  });

  // --- PT Report ---
  app.get("/payroll-runs/:runId/exports/pt-report.xlsx", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request, reply) => {
    const { organizationId, employeeId } = request.auth;
    const { runId } = runIdSchema.parse(request.params);
    const { buffer, fileName } = await getPtReport(prisma, { organizationId, runId, actorEmployeeId: employeeId });
    reply.header("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    reply.header("Content-Disposition", `attachment; filename="${fileName}"`);
    return reply.send(buffer);
  });
};
