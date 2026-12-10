import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../../core/prisma.js";
import { EmployeeRole } from "../../generated/prisma/client.js";
import { ok } from "../../core/response.js";

const ADMIN_ROLES = [EmployeeRole.ADMIN];

const listSchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().positive().max(100).default(25),
  dateFrom: z.coerce.date().optional(),
  dateTo: z.coerce.date().optional(),
  actorEmployeeId: z.string().optional(),
  entityType: z.string().optional(),
  entityId: z.string().optional(),
  action: z.string().optional(),
});

export const auditLogRoutes = async (app: FastifyInstance) => {
  app.get("/audit-logs", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request) => {
    const { organizationId } = request.auth;
    const q = listSchema.parse(request.query);

    const where = {
      organizationId,
      ...(q.actorEmployeeId ? { actorEmployeeId: q.actorEmployeeId } : {}),
      ...(q.entityType ? { entityType: q.entityType } : {}),
      ...(q.entityId ? { entityId: q.entityId } : {}),
      ...(q.action ? { action: { contains: q.action } } : {}),
      ...((q.dateFrom || q.dateTo) ? {
        createdAt: {
          ...(q.dateFrom ? { gte: q.dateFrom } : {}),
          ...(q.dateTo ? { lte: q.dateTo } : {}),
        },
      } : {}),
    };

    const [logs, total] = await Promise.all([
      prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      prisma.auditLog.count({ where }),
    ]);

    return ok({ logs, page: q.page, pageSize: q.pageSize, total });
  });

  app.get("/audit-logs/export", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request, reply) => {
    const { organizationId } = request.auth;
    const q = listSchema.parse(request.query);

    const where = {
      organizationId,
      ...(q.actorEmployeeId ? { actorEmployeeId: q.actorEmployeeId } : {}),
      ...(q.entityType ? { entityType: q.entityType } : {}),
      ...(q.entityId ? { entityId: q.entityId } : {}),
      ...(q.action ? { action: { contains: q.action } } : {}),
      ...((q.dateFrom || q.dateTo) ? {
        createdAt: {
          ...(q.dateFrom ? { gte: q.dateFrom } : {}),
          ...(q.dateTo ? { lte: q.dateTo } : {}),
        },
      } : {}),
    };

    const logs = await prisma.auditLog.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: 10000,
    });

    const header = "id,createdAt,actorEmployeeId,action,entityType,entityId\n";
    const rows = logs.map((l) =>
      `${l.id},${l.createdAt.toISOString()},${l.actorEmployeeId},${l.action},${l.entityType},${l.entityId}`,
    ).join("\n");

    reply.header("Content-Type", "text/csv");
    reply.header("Content-Disposition", "attachment; filename=audit-log.csv");
    return header + rows;
  });
};
