import type { FastifyInstance } from "fastify";
import { EmployeeRole } from "../../generated/prisma/client.js";
import { prisma } from "../../core/prisma.js";
import { ok } from "../../core/response.js";
import { parseCsvText, dryRunImport, commitImport, CSV_TEMPLATE, type DryRunResult } from "./statutoryBulkImport.service.js";

export const statutoryBulkImportRoutes = async (app: FastifyInstance) => {
  // GET CSV template
  app.get("/employees/statutory/import-template", { preHandler: app.requireRole([EmployeeRole.ADMIN]) }, async (_request, reply) => {
    reply.header("Content-Type", "text/csv");
    reply.header("Content-Disposition", "attachment; filename=statutory-import-template.csv");
    return reply.send(CSV_TEMPLATE);
  });

  // POST dry-run preview
  app.post("/employees/statutory/import/preview", { preHandler: app.requireRole([EmployeeRole.ADMIN]) }, async (request) => {
    const { organizationId } = request.auth;
    const data = await request.file();
    if (!data) return ok({ error: "No file uploaded" });

    const buffer = await data.toBuffer();
    const text = buffer.toString("utf8");
    const rows = parseCsvText(text);
    const result = await dryRunImport(prisma, { organizationId, rows });
    return ok({ preview: result });
  });

  // POST commit import (requires the preview result)
  app.post("/employees/statutory/import/commit", { preHandler: app.requireRole([EmployeeRole.ADMIN]) }, async (request) => {
    const { organizationId, employeeId: actorId } = request.auth;
    const body = request.body as { dryRunResult: DryRunResult };
    const result = await commitImport(prisma, { organizationId, actorEmployeeId: actorId, dryRunResult: body.dryRunResult });
    return ok(result);
  });
};
