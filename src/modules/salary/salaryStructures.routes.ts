import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../../core/prisma.js";
import { EmployeeRole } from "../../generated/prisma/client.js";
import { ok } from "../../core/response.js";
import { AppError } from "../../core/errors.js";
import {
  LINE_CALC_TYPES, toLineCalcType,
  buildCtcBreakdownForEmployee, createSalaryStructure,
  getActiveSalaryStructure, listSalaryStructureHistory,
  type StructureLine,
} from "./salaryStructures.service.js";

const ADMIN_ROLES = [EmployeeRole.ADMIN];

const employeeIdParamSchema = z.object({ employeeId: z.string().min(1) });

const lineSchema = z.object({
  componentId: z.string().min(1),
  calcType: z.enum(LINE_CALC_TYPES),
  value: z.number().optional(),
});

const previewSchema = z.object({
  annualCtc: z.number().positive(),
  lines: z.array(lineSchema).min(1),
});

const createSalaryStructureSchema = z.object({
  annualCtc: z.number().positive(),
  effectiveFrom: z.coerce.date(),
  lines: z.array(lineSchema).min(1, "At least one component is required"),
});

export const salaryStructureRoutes = async (app: FastifyInstance) => {
  // CTC breakdown preview — computes earnings + employer contributions from lines.
  app.post(
    "/employees/:employeeId/salary-structure/preview",
    { preHandler: app.requireRole(ADMIN_ROLES) },
    async (request) => {
      const { organizationId } = request.auth;
      const { employeeId } = employeeIdParamSchema.parse(request.params);
      const body = previewSchema.parse(request.body);

      const employee = await prisma.employee.findFirst({ where: { id: employeeId, organizationId } });
      if (!employee) throw new AppError(404, "NOT_FOUND", "Employee not found");

      // Get previous structure for inactive-component allowance.
      const prevStructure = await prisma.salaryStructure.findFirst({
        where: { employeeId, effectiveTo: null },
        include: { components: true },
      });
      const previousComponentIds = new Set((prevStructure?.components ?? []).map((c) => c.componentId));

      const result = await buildCtcBreakdownForEmployee(prisma, {
        organizationId,
        employeeId,
        annualCtc: body.annualCtc,
        lines: body.lines as StructureLine[],
        previousComponentIds,
      });

      return ok(result);
    },
  );

  app.post(
    "/employees/:employeeId/salary-structure",
    { preHandler: app.requireRole(ADMIN_ROLES) },
    async (request, reply) => {
      const { organizationId } = request.auth;
      const { employeeId } = employeeIdParamSchema.parse(request.params);
      const body = createSalaryStructureSchema.parse(request.body);

      const result = await createSalaryStructure(prisma, {
        organizationId,
        employeeId,
        annualCtc: body.annualCtc,
        effectiveFrom: body.effectiveFrom,
        lines: body.lines as StructureLine[],
      });

      reply.status(201);
      return ok(result);
    },
  );

  app.get(
    "/employees/:employeeId/salary-structure",
    { preHandler: app.requireRole(ADMIN_ROLES) },
    async (request) => {
      const { organizationId } = request.auth;
      const { employeeId } = employeeIdParamSchema.parse(request.params);

      const structure = await getActiveSalaryStructure(prisma, { organizationId, employeeId });

      // Enrich with line calc type info for the frontend.
      const enriched = {
        ...structure,
        components: structure.components.map((c: typeof structure.components[number]) => ({
          ...c,
          lineCalcTypeDisplay: toLineCalcType(
            c.lineCalcType ?? c.component.calcType,
            c.lineBaseComponentId ?? c.component.baseComponentId,
          ),
        })),
      };

      return ok({ structure: enriched });
    },
  );

  app.get(
    "/employees/:employeeId/salary-structure/history",
    { preHandler: app.requireRole(ADMIN_ROLES) },
    async (request) => {
      const { organizationId } = request.auth;
      const { employeeId } = employeeIdParamSchema.parse(request.params);

      const structures = await listSalaryStructureHistory(prisma, { organizationId, employeeId });
      return ok({ structures });
    },
  );
};
