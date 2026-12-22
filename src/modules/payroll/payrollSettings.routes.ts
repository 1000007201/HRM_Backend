import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../../core/prisma.js";
import { EmployeeRole } from "../../generated/prisma/client.js";
import { ok } from "../../core/response.js";
import { getOrCreatePayrollSettings, updatePayrollSettings } from "./payrollSettings.service.js";

const ADMIN_ROLES = [EmployeeRole.ADMIN];

const PF_BASE_VALUES = ["STATUTORY_CEILING", "ACTUAL_WAGES", "CUSTOM_CAP"] as const;

const updateSettingsSchema = z.object({
  pfEnabled: z.boolean().optional(),
  pfCeiling: z.boolean().optional(),
  employeePfBase: z.enum(PF_BASE_VALUES).optional(),
  employerPfBase: z.enum(PF_BASE_VALUES).optional(),
  customCapAmount: z.number().positive().nullable().optional(),
  esiEnabled: z.boolean().optional(),
  ptEnabled: z.boolean().optional(),
  ptState: z.string().min(1).nullable().optional(),
  lopBasis: z.enum(["CALENDAR_DAYS", "WORKING_DAYS"]).optional(),
  lopSource: z.enum(["ATTENDANCE", "LEAVE_ONLY"]).optional(),
  minimumBasicPercentOfCtc: z.number().min(0).max(100).nullable().optional(),
  ctcIncludesEmployerPf: z.boolean().optional(),
  ctcIncludesGratuity: z.boolean().optional(),
  ctcIncludesEmployerEsi: z.boolean().optional(),
  ctcIncludesEdli: z.boolean().optional(),
  ctcIncludesAdminCharge: z.boolean().optional(),
}).superRefine((data, ctx) => {
  if ((data.employeePfBase === "CUSTOM_CAP" || data.employerPfBase === "CUSTOM_CAP") && !data.customCapAmount) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "customCapAmount required when PfBase is CUSTOM_CAP", path: ["customCapAmount"] });
  }
  // customCapAmount must be ≥ statutory ceiling (₹15,000) — confirm with CA
  if (data.customCapAmount !== undefined && data.customCapAmount !== null && data.customCapAmount < 15000) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "customCapAmount must be ≥ ₹15,000 (statutory ceiling)", path: ["customCapAmount"] });
  }
});

export const payrollSettingsRoutes = async (app: FastifyInstance) => {
  app.get("/payroll-settings", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request) => {
    const settings = await getOrCreatePayrollSettings(prisma, { organizationId: request.auth.organizationId });
    return ok({ settings });
  });

  app.put("/payroll-settings", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request) => {
    const body = updateSettingsSchema.parse(request.body);
    const settings = await updatePayrollSettings(prisma, { organizationId: request.auth.organizationId, ...body });
    return ok({ settings });
  });
};
