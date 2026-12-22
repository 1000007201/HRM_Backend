import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../../core/prisma.js";
import { EmployeeRole } from "../../generated/prisma/client.js";
import { ok } from "../../core/response.js";
import { LINE_CALC_TYPES, toLineCalcType, listSalaryTemplates, getSalaryTemplate, createSalaryTemplate, updateSalaryTemplate, deleteSalaryTemplate, type TemplateLine } from "./salaryStructures.service.js";

const ADMIN_ROLES = [EmployeeRole.ADMIN];

const templateLineSchema = z.object({
  componentId: z.string().min(1),
  calcType: z.enum(LINE_CALC_TYPES),
  value: z.number().optional(),
});

const createTemplateSchema = z.object({
  name: z.string().trim().min(1).max(200),
  lines: z.array(templateLineSchema).min(1),
});

const updateTemplateSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  lines: z.array(templateLineSchema).min(1).optional(),
});

/** Enrich template lines with the user-friendly LineCalcType. */
function enrichTemplate(template: Awaited<ReturnType<typeof getSalaryTemplate>>) {
  return {
    ...template,
    lines: template.lines.map((l: typeof template.lines[number]) => ({
      ...l,
      lineCalcTypeDisplay: toLineCalcType(l.calcType, l.baseComponentId),
      value: l.value?.toNumber() ?? null,
    })),
  };
}

export const salaryTemplateRoutes = async (app: FastifyInstance) => {
  app.get(
    "/salary-templates",
    { preHandler: app.requireRole(ADMIN_ROLES) },
    async (request) => {
      const { organizationId } = request.auth;
      const templates = await listSalaryTemplates(prisma, { organizationId });
      return ok({ templates: templates.map(enrichTemplate) });
    },
  );

  app.get(
    "/salary-templates/:id",
    { preHandler: app.requireRole(ADMIN_ROLES) },
    async (request) => {
      const { organizationId } = request.auth;
      const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
      const template = await getSalaryTemplate(prisma, { organizationId, id });
      return ok({ template: enrichTemplate(template) });
    },
  );

  app.post(
    "/salary-templates",
    { preHandler: app.requireRole(ADMIN_ROLES) },
    async (request, reply) => {
      const { organizationId } = request.auth;
      const body = createTemplateSchema.parse(request.body);
      const template = await createSalaryTemplate(prisma, { organizationId, name: body.name, lines: body.lines as TemplateLine[] });
      reply.status(201);
      return ok({ template: enrichTemplate(template) });
    },
  );

  app.put(
    "/salary-templates/:id",
    { preHandler: app.requireRole(ADMIN_ROLES) },
    async (request) => {
      const { organizationId } = request.auth;
      const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
      const body = updateTemplateSchema.parse(request.body);
      const template = await updateSalaryTemplate(prisma, { organizationId, id, name: body.name, lines: body.lines as TemplateLine[] | undefined });
      return ok({ template: enrichTemplate(template) });
    },
  );

  app.delete(
    "/salary-templates/:id",
    { preHandler: app.requireRole(ADMIN_ROLES) },
    async (request) => {
      const { organizationId } = request.auth;
      const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
      await deleteSalaryTemplate(prisma, { organizationId, id });
      return ok({ deleted: true });
    },
  );
};
