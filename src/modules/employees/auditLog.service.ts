import type { Prisma, PrismaClient } from "../../generated/prisma/client.js";

type Db = PrismaClient | Prisma.TransactionClient;

export const writeAuditLog = async (
  db: Db,
  params: {
    organizationId: string;
    actorEmployeeId: string;
    action: string;
    entityType: string;
    entityId: string;
    metadata?: Record<string, unknown>;
  },
) => {
  return db.auditLog.create({
    data: {
      organizationId: params.organizationId,
      actorEmployeeId: params.actorEmployeeId,
      action: params.action,
      entityType: params.entityType,
      entityId: params.entityId,
      metadata: params.metadata as Prisma.InputJsonValue | undefined,
    },
  });
};
