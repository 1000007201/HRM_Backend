import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../../core/prisma.js";
import { EmployeeRole } from "../../generated/prisma/client.js";
import { ok } from "../../core/response.js";
import { AppError } from "../../core/errors.js";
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

  // Bulk import: array of opening balances keyed by employeeCode.
  const bulkRowSchema = z.object({
    employeeCode: z.string().min(1),
    financialYear: fySchema,
    upToMonth: z.number().int().min(1).max(12),
    grossEarnings: z.number().min(0),
    taxableIncome: z.number().min(0),
    tdsDeducted: z.number().min(0),
    pfEmployee: z.number().min(0).optional(),
    vpf: z.number().min(0).optional(),
    esiEmployee: z.number().min(0).optional(),
    ptPaid: z.number().min(0).optional(),
  });

  const bulkImportSchema = z.object({
    rows: z.array(bulkRowSchema).min(1).max(1000),
  });

  app.post("/opening-balances/import", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request) => {
    const { organizationId, employeeId: actorEmployeeId } = request.auth;
    const { rows } = bulkImportSchema.parse(request.body);

    const codes = [...new Set(rows.map((r) => r.employeeCode))];
    const employees = await prisma.employee.findMany({
      where: { organizationId, employeeCode: { in: codes } },
      select: { id: true, employeeCode: true },
    });
    const codeToId = new Map(employees.map((e) => [e.employeeCode, e.id]));

    const errors: { row: number; employeeCode: string; error: string }[] = [];
    let successCount = 0;

    let rowNum = 0;
    for (const row of rows) {
      rowNum++;
      const empId = codeToId.get(row.employeeCode);
      if (!empId) {
        errors.push({ row: rowNum, employeeCode: row.employeeCode, error: "Employee code not found" });
        continue;
      }
      try {
        await upsertOpeningBalance(prisma, {
          organizationId,
          employeeId: empId,
          actorEmployeeId,
          financialYear: row.financialYear,
          upToMonth: row.upToMonth,
          grossEarnings: row.grossEarnings,
          taxableIncome: row.taxableIncome,
          tdsDeducted: row.tdsDeducted,
          pfEmployee: row.pfEmployee,
          vpf: row.vpf,
          esiEmployee: row.esiEmployee,
          ptPaid: row.ptPaid,
        });
        successCount++;
      } catch (err: any) {
        errors.push({ row: rowNum, employeeCode: row.employeeCode, error: err.message ?? "Unknown error" });
      }
    }

    return ok({ successCount, errorCount: errors.length, errors });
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
