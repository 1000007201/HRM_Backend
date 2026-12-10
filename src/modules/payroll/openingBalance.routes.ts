import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../../core/prisma.js";
import { EmployeeRole } from "../../generated/prisma/client.js";
import { ok } from "../../core/response.js";
import { upsertOpeningBalance, getOpeningBalance, listOpeningBalances, deleteOpeningBalance, currentFinancialYear } from "./openingBalance.service.js";

const ADMIN_ROLES = [EmployeeRole.ADMIN];

const fySchema = z.string().regex(/^\d{4}-\d{4}$/);

const upsertSchema = z.object({
  financialYear: fySchema,
  upToMonth: z.number().int().min(1).max(12),
  grossEarnings: z.number().min(0),
  taxableIncome: z.number().min(0),
  tdsDeducted: z.number().min(0),
  pfEmployee: z.number().min(0).optional(),
  vpf: z.number().min(0).optional(),
  esiEmployee: z.number().min(0).optional(),
  ptPaid: z.number().min(0).optional(),
  componentBreakup: z.record(z.string(), z.unknown()).nullable().optional(),
});

export const openingBalanceRoutes = async (app: FastifyInstance) => {
  app.put("/employees/:employeeId/opening-balance", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request) => {
    const { employeeId } = z.object({ employeeId: z.string().min(1) }).parse(request.params);
    const body = upsertSchema.parse(request.body);
    const result = await upsertOpeningBalance(prisma, {
      organizationId: request.auth.organizationId,
      employeeId,
      actorEmployeeId: request.auth.employeeId,
      ...body,
    });
    return ok(result);
  });

  app.get("/employees/:employeeId/opening-balance", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request) => {
    const { employeeId } = z.object({ employeeId: z.string().min(1) }).parse(request.params);
    const { financialYear } = z.object({ financialYear: fySchema.optional() }).parse(request.query);
    const fy = financialYear ?? currentFinancialYear(new Date().getMonth() + 1, new Date().getFullYear());
    const balance = await getOpeningBalance(prisma, { organizationId: request.auth.organizationId, employeeId, financialYear: fy });
    return ok({ balance });
  });

  app.get("/opening-balances", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request) => {
    const { financialYear } = z.object({ financialYear: fySchema.optional() }).parse(request.query);
    const fy = financialYear ?? currentFinancialYear(new Date().getMonth() + 1, new Date().getFullYear());
    const balances = await listOpeningBalances(prisma, { organizationId: request.auth.organizationId, financialYear: fy });
    return ok({ balances });
  });

  app.delete("/employees/:employeeId/opening-balance/:financialYear", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request) => {
    const { employeeId, financialYear } = z.object({ employeeId: z.string().min(1), financialYear: fySchema }).parse(request.params);
    await deleteOpeningBalance(prisma, {
      organizationId: request.auth.organizationId,
      employeeId,
      financialYear,
      actorEmployeeId: request.auth.employeeId,
    });
    return ok({ deleted: true });
  });
};
