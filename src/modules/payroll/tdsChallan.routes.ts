import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../../core/prisma.js";
import { EmployeeRole } from "../../generated/prisma/client.js";
import { ok } from "../../core/response.js";
import { createTdsChallan, updateTdsChallan, listTdsChallans, deleteTdsChallan } from "./tdsChallan.service.js";

const ADMIN_ROLES = [EmployeeRole.ADMIN];

const createSchema = z.object({
  financialYear: z.string().regex(/^\d{4}-\d{4}$/),
  month: z.number().int().min(1).max(12),
  bsrCode: z.string().min(1),
  challanSerialNo: z.string().min(1),
  depositDate: z.coerce.date(),
  taxAmount: z.number().min(0),
  surchargeAmount: z.number().min(0).optional(),
  cessAmount: z.number().min(0).optional(),
  interestAmount: z.number().min(0).optional(),
  feeAmount: z.number().min(0).optional(),
  linkedRunIds: z.array(z.string()).optional(),
  notes: z.string().optional(),
});

const updateSchema = createSchema.partial();
const listQuerySchema = z.object({ financialYear: z.string().regex(/^\d{4}-\d{4}$/).optional() });
const idSchema = z.object({ id: z.string().min(1) });

export const tdsChallanRoutes = async (app: FastifyInstance) => {
  app.post("/tds-challans", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request, reply) => {
    const { organizationId, employeeId } = request.auth;
    const body = createSchema.parse(request.body);
    const challan = await createTdsChallan(prisma, { organizationId, actorEmployeeId: employeeId, ...body });
    reply.status(201);
    return ok({ challan });
  });

  app.get("/tds-challans", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request) => {
    const { organizationId } = request.auth;
    const { financialYear } = listQuerySchema.parse(request.query);
    const challans = await listTdsChallans(prisma, { organizationId, financialYear });
    return ok({ challans });
  });

  app.put("/tds-challans/:id", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request) => {
    const { organizationId, employeeId } = request.auth;
    const { id } = idSchema.parse(request.params);
    const body = updateSchema.parse(request.body);
    const challan = await updateTdsChallan(prisma, { organizationId, challanId: id, actorEmployeeId: employeeId, ...body });
    return ok({ challan });
  });

  app.delete("/tds-challans/:id", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request, reply) => {
    const { organizationId, employeeId } = request.auth;
    const { id } = idSchema.parse(request.params);
    await deleteTdsChallan(prisma, { organizationId, challanId: id, actorEmployeeId: employeeId });
    reply.status(204);
    return reply.send();
  });
};
