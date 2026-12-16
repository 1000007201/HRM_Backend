import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../../core/prisma.js";
import { EmployeeRole } from "../../generated/prisma/client.js";
import { ok } from "../../core/response.js";
import { AppError } from "../../core/errors.js";
import { RULE_KEYS, type RuleKey, getStatutoryRatesForPeriod, getPtSlabsForPeriod } from "./statutoryConfig.service.js";

const ADMIN_ROLES = [EmployeeRole.ADMIN];
const VALID_RULE_KEYS = Object.values(RULE_KEYS);
const SKILL_CATEGORIES = ["UNSKILLED", "SEMI_SKILLED", "SKILLED", "HIGHLY_SKILLED"] as const;

// Check if a StatutoryRule is referenced by any PayrollRun's statutorySnapshot.ruleIds array.
const isRuleReferencedBySnapshot = async (ruleId: string): Promise<boolean> => {
  const count: [{ count: bigint }] = await prisma.$queryRaw`
    SELECT COUNT(*)::bigint AS count FROM "PayrollRun"
    WHERE "statutorySnapshot" IS NOT NULL
    AND "statutorySnapshot"->'ruleIds' @> ${JSON.stringify([ruleId])}::jsonb
  `;
  return count[0].count > 0n;
};

// ── Platform admin routes (require platform admin, no org context) ──

const createRuleSchema = z.object({
  key: z.string().refine((k): k is RuleKey => VALID_RULE_KEYS.includes(k as RuleKey), { message: "Invalid rule key" }),
  scope: z.enum(["NATIONAL", "STATE"]).default("NATIONAL"),
  stateCode: z.string().min(1).nullable().optional(),
  value: z.unknown(),
  effectiveFrom: z.string().date(),
  source: z.string().min(1).optional(),
}).refine((d) => d.scope !== "STATE" || d.stateCode, { message: "stateCode required for STATE scope", path: ["stateCode"] });

const createMinWageSchema = z.object({
  stateCode: z.string().min(1),
  skillCategory: z.enum(SKILL_CATEGORIES),
  zone: z.string().min(1).nullable().optional(),
  monthlyAmount: z.number().positive(),
  effectiveFrom: z.string().date(),
  source: z.string().min(1).optional(),
});

const importRulesSchema = z.object({
  rules: z.array(createRuleSchema).min(1).max(500),
});

const importMinWagesSchema = z.object({
  minimumWages: z.array(createMinWageSchema).min(1).max(500),
});

export const platformStatutoryRoutes = async (app: FastifyInstance) => {
  // List all statutory rules, optionally filtered by key/scope.
  app.get("/platform/statutory-rules", { preHandler: app.requirePlatformAdmin }, async (request) => {
    const query = request.query as { key?: string; scope?: string; stateCode?: string };
    const where: Record<string, unknown> = {};
    if (query.key) where.key = query.key;
    if (query.scope) where.scope = query.scope;
    if (query.stateCode) where.stateCode = query.stateCode;
    const rules = await prisma.statutoryRule.findMany({
      where,
      orderBy: [{ key: "asc" }, { effectiveFrom: "desc" }],
    });
    return ok({ rules, validKeys: VALID_RULE_KEYS });
  });

  // Version history for a specific key.
  app.get("/platform/statutory-rules/history/:key", { preHandler: app.requirePlatformAdmin }, async (request) => {
    const { key } = request.params as { key: string };
    const query = request.query as { stateCode?: string };
    const where: Record<string, unknown> = { key };
    if (query.stateCode) {
      where.scope = "STATE";
      where.stateCode = query.stateCode;
    }
    const versions = await prisma.statutoryRule.findMany({
      where,
      orderBy: { effectiveFrom: "desc" },
    });
    return ok({ versions });
  });

  // Create a new rule version.
  app.post("/platform/statutory-rules", { preHandler: app.requirePlatformAdmin }, async (request) => {
    const body = createRuleSchema.parse(request.body);
    const rule = await prisma.statutoryRule.create({
      data: {
        key: body.key,
        scope: body.scope,
        stateCode: body.stateCode ?? null,
        value: body.value as any,
        effectiveFrom: new Date(body.effectiveFrom),
        source: body.source ?? null,
        createdByEmail: request.platformAdmin.email,
      },
    });
    return ok({ rule });
  });

  // Update a rule version — only if no PayrollRun snapshot references it.
  app.patch("/platform/statutory-rules/:id", { preHandler: app.requirePlatformAdmin }, async (request) => {
    const { id } = request.params as { id: string };
    const body = z.object({
      value: z.unknown().optional(),
      effectiveFrom: z.string().date().optional(),
      source: z.string().min(1).nullable().optional(),
    }).parse(request.body);

    const existing = await prisma.statutoryRule.findUnique({ where: { id } });
    if (!existing) throw new AppError(404, "NOT_FOUND", "Rule version not found");

    const referenced = await isRuleReferencedBySnapshot(id);
    if (referenced) throw new AppError(409, "CONFLICT", "Cannot modify a rule version that is referenced by a payroll run snapshot");

    const rule = await prisma.statutoryRule.update({
      where: { id },
      data: {
        ...(body.value !== undefined ? { value: body.value as any } : {}),
        ...(body.effectiveFrom ? { effectiveFrom: new Date(body.effectiveFrom) } : {}),
        ...(body.source !== undefined ? { source: body.source } : {}),
      },
    });
    return ok({ rule });
  });

  // Delete a rule version — only if no PayrollRun snapshot references it.
  app.delete("/platform/statutory-rules/:id", { preHandler: app.requirePlatformAdmin }, async (request) => {
    const { id } = request.params as { id: string };

    const existing = await prisma.statutoryRule.findUnique({ where: { id } });
    if (!existing) throw new AppError(404, "NOT_FOUND", "Rule version not found");

    const referenced = await isRuleReferencedBySnapshot(id);
    if (referenced) throw new AppError(409, "CONFLICT", "Cannot delete a rule version that is referenced by a payroll run snapshot");

    await prisma.statutoryRule.delete({ where: { id } });
    return ok({ deleted: true });
  });

  // Bulk import rules (JSON).
  app.post("/platform/statutory-rules/import", { preHandler: app.requirePlatformAdmin }, async (request) => {
    const { rules } = importRulesSchema.parse(request.body);
    const created = await prisma.statutoryRule.createMany({
      data: rules.map((r) => ({
        key: r.key,
        scope: r.scope,
        stateCode: r.stateCode ?? null,
        value: r.value as any,
        effectiveFrom: new Date(r.effectiveFrom),
        source: r.source ?? null,
        createdByEmail: request.platformAdmin.email,
      })),
    });
    return ok({ count: created.count });
  });

  // Export all rules as JSON.
  app.get("/platform/statutory-rules/export", { preHandler: app.requirePlatformAdmin }, async () => {
    const rules = await prisma.statutoryRule.findMany({ orderBy: [{ key: "asc" }, { effectiveFrom: "desc" }] });
    const minimumWages = await prisma.minimumWage.findMany({ orderBy: [{ stateCode: "asc" }, { effectiveFrom: "desc" }] });
    return ok({ rules, minimumWages });
  });

  // ── Minimum wages ──

  app.get("/platform/minimum-wages", { preHandler: app.requirePlatformAdmin }, async (request) => {
    const query = request.query as { stateCode?: string; skillCategory?: string };
    const where: Record<string, unknown> = {};
    if (query.stateCode) where.stateCode = query.stateCode;
    if (query.skillCategory) where.skillCategory = query.skillCategory;
    const wages = await prisma.minimumWage.findMany({
      where,
      orderBy: [{ stateCode: "asc" }, { skillCategory: "asc" }, { effectiveFrom: "desc" }],
    });
    return ok({ minimumWages: wages, skillCategories: SKILL_CATEGORIES });
  });

  app.post("/platform/minimum-wages", { preHandler: app.requirePlatformAdmin }, async (request) => {
    const body = createMinWageSchema.parse(request.body);
    const wage = await prisma.minimumWage.create({
      data: {
        stateCode: body.stateCode,
        skillCategory: body.skillCategory,
        zone: body.zone ?? null,
        monthlyAmount: body.monthlyAmount,
        effectiveFrom: new Date(body.effectiveFrom),
        source: body.source ?? null,
        createdByEmail: request.platformAdmin.email,
      },
    });
    return ok({ minimumWage: wage });
  });

  app.post("/platform/minimum-wages/import", { preHandler: app.requirePlatformAdmin }, async (request) => {
    const { minimumWages } = importMinWagesSchema.parse(request.body);
    const created = await prisma.minimumWage.createMany({
      data: minimumWages.map((w) => ({
        stateCode: w.stateCode,
        skillCategory: w.skillCategory,
        zone: w.zone ?? null,
        monthlyAmount: w.monthlyAmount,
        effectiveFrom: new Date(w.effectiveFrom),
        source: w.source ?? null,
        createdByEmail: request.platformAdmin.email,
      })),
    });
    return ok({ count: created.count });
  });
};

// ── Company admin: read-only view of statutory rules in use ──

export const companyStatutoryRulesRoutes = async (app: FastifyInstance) => {
  app.get("/statutory-rules", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request) => {
    const rules = await prisma.statutoryRule.findMany({
      where: { scope: "NATIONAL" },
      orderBy: [{ key: "asc" }, { effectiveFrom: "desc" }],
    });
    // Deduplicate: only latest version per key.
    const latestByKey = new Map<string, typeof rules[0]>();
    for (const r of rules) {
      if (!latestByKey.has(r.key)) latestByKey.set(r.key, r);
    }
    return ok({ rules: Array.from(latestByKey.values()), validKeys: VALID_RULE_KEYS });
  });

  app.get("/statutory-rules/state/:stateCode", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request) => {
    const { stateCode } = request.params as { stateCode: string };
    const rules = await prisma.statutoryRule.findMany({
      where: { scope: "STATE", stateCode },
      orderBy: [{ key: "asc" }, { effectiveFrom: "desc" }],
    });
    const latestByKey = new Map<string, typeof rules[0]>();
    for (const r of rules) {
      if (!latestByKey.has(r.key)) latestByKey.set(r.key, r);
    }
    return ok({ rules: Array.from(latestByKey.values()) });
  });

  // Resolved effective values for a specific date (and optionally state for PT).
  app.get("/statutory-rules/effective", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request) => {
    const query = z.object({
      date: z.string().date(),
      state: z.string().min(1).optional(),
    }).parse(request.query);

    const periodDate = new Date(query.date);
    const rates = await getStatutoryRatesForPeriod(prisma, periodDate);
    const ptSlabs = query.state ? await getPtSlabsForPeriod(prisma, query.state, periodDate) : null;

    // Serialize Decimals to numbers for the response.
    const toNum = (d: { toNumber(): number }) => d.toNumber();
    return ok({
      date: query.date,
      state: query.state ?? null,
      pf: {
        employeeRate: toNum(rates.pf.employeeRate),
        employerRate: toNum(rates.pf.employerRate),
        epsRate: toNum(rates.pf.epsRate),
        epsCeiling: toNum(rates.pf.epsCeiling),
        wageCeiling: toNum(rates.pf.wageCeiling),
        edliRate: toNum(rates.pf.edliRate),
        edliCeiling: toNum(rates.pf.edliCeiling),
        adminChargeRate: toNum(rates.pf.adminChargeRate),
      },
      esi: {
        employeeRate: toNum(rates.esi.employeeRate),
        employerRate: toNum(rates.esi.employerRate),
        grossCeiling: toNum(rates.esi.grossCeiling),
        disabilityCeiling: toNum(rates.esi.disabilityCeiling),
      },
      tds: {
        cessRate: toNum(rates.tds.cessRate),
        section80cCap: toNum(rates.tds.section80cCap),
        section80dCap: toNum(rates.tds.section80dCap),
        regimes: Object.fromEntries(
          Object.entries(rates.tds.regimes).map(([regime, config]) => [regime, {
            standardDeduction: toNum(config.standardDeduction),
            slabs: config.slabs.map((s) => ({ upTo: s.upTo ? toNum(s.upTo) : null, rate: toNum(s.rate) })),
            rebate: config.rebate ? { incomeLimit: toNum(config.rebate.incomeLimit), maxRebate: toNum(config.rebate.maxRebate) } : null,
            surchargeSlabs: config.surchargeSlabs.map((s) => ({ upTo: s.upTo ? toNum(s.upTo) : null, rate: toNum(s.rate) })),
          }]),
        ),
      },
      ptSlabs,
    });
  });

  app.get("/minimum-wages", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request) => {
    const query = request.query as { stateCode?: string };
    const where: Record<string, unknown> = {};
    if (query.stateCode) where.stateCode = query.stateCode;
    const wages = await prisma.minimumWage.findMany({
      where,
      orderBy: [{ stateCode: "asc" }, { skillCategory: "asc" }, { effectiveFrom: "desc" }],
    });
    return ok({ minimumWages: wages });
  });
};
