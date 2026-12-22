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

// ── Rule key metadata for the UI ──

interface RuleKeyMeta {
  key: string;
  label: string;
  unit: "percent" | "amount" | "slabs" | "months" | "object";
  description: string;
}

const RULE_KEY_METADATA: RuleKeyMeta[] = [
  { key: RULE_KEYS.PF_EMPLOYEE_RATE, label: "PF employee rate", unit: "percent", description: "Employee contribution rate to EPF" },
  { key: RULE_KEYS.PF_EMPLOYER_RATE, label: "PF employer rate", unit: "percent", description: "Employer contribution rate to EPF (excluding EPS)" },
  { key: RULE_KEYS.EPS_RATE, label: "EPS rate", unit: "percent", description: "Employer contribution rate diverted to EPS" },
  { key: RULE_KEYS.EPS_CEILING, label: "EPS wage ceiling", unit: "amount", description: "Monthly wage ceiling for EPS contributions" },
  { key: RULE_KEYS.PF_WAGE_CEILING, label: "PF wage ceiling", unit: "amount", description: "Monthly wage ceiling for PF contributions" },
  { key: RULE_KEYS.EDLI_RATE, label: "EDLI rate", unit: "percent", description: "Employer EDLI insurance contribution rate" },
  { key: RULE_KEYS.EDLI_CEILING, label: "EDLI wage ceiling", unit: "amount", description: "Monthly wage ceiling for EDLI contributions" },
  { key: RULE_KEYS.PF_ADMIN_CHARGE_RATE, label: "PF admin charges", unit: "percent", description: "Employer PF administrative charge rate" },
  { key: RULE_KEYS.ESI_EMPLOYEE_RATE, label: "ESI employee rate", unit: "percent", description: "Employee contribution rate to ESI" },
  { key: RULE_KEYS.ESI_EMPLOYER_RATE, label: "ESI employer rate", unit: "percent", description: "Employer contribution rate to ESI" },
  { key: RULE_KEYS.ESI_GROSS_CEILING, label: "ESI gross ceiling", unit: "amount", description: "Monthly gross salary ceiling for ESI applicability" },
  { key: RULE_KEYS.ESI_DISABILITY_CEILING, label: "ESI disability ceiling", unit: "amount", description: "Monthly gross salary ceiling for ESI (persons with disability)" },
  { key: RULE_KEYS.CESS_RATE, label: "Health & education cess", unit: "percent", description: "Cess rate on income tax" },
  { key: RULE_KEYS.SECTION_80C_CAP, label: "Section 80C cap", unit: "amount", description: "Maximum deduction under Section 80C (old regime)" },
  { key: RULE_KEYS.SECTION_80D_CAP, label: "Section 80D cap", unit: "amount", description: "Maximum deduction under Section 80D (old regime)" },
  { key: RULE_KEYS.SECTION_80D_SENIOR_CAP, label: "Section 80D senior cap", unit: "amount", description: "Maximum deduction under Section 80D for senior citizens" },
  { key: RULE_KEYS.TAX_REGIME_CONFIG, label: "Tax regime config", unit: "object", description: "Tax slabs, rebate, surcharge for OLD/NEW regimes" },
  { key: RULE_KEYS.PT_SLABS, label: "Professional tax slabs", unit: "slabs", description: "State-level PT slab schedule (scope: STATE)" },
  { key: RULE_KEYS.LABOUR_CODE_MIN_WAGE_SHARE, label: "Labour code min-wage share", unit: "percent", description: "Minimum share of CTC that must be basic under new labour codes" },
];

// ── Value shape validation per key ──

const RATE_KEYS = new Set<string>([
  RULE_KEYS.PF_EMPLOYEE_RATE, RULE_KEYS.PF_EMPLOYER_RATE, RULE_KEYS.EPS_RATE,
  RULE_KEYS.EDLI_RATE, RULE_KEYS.PF_ADMIN_CHARGE_RATE,
  RULE_KEYS.ESI_EMPLOYEE_RATE, RULE_KEYS.ESI_EMPLOYER_RATE,
  RULE_KEYS.CESS_RATE, RULE_KEYS.LABOUR_CODE_MIN_WAGE_SHARE,
]);

const AMOUNT_KEYS = new Set<string>([
  RULE_KEYS.EPS_CEILING, RULE_KEYS.PF_WAGE_CEILING, RULE_KEYS.EDLI_CEILING,
  RULE_KEYS.ESI_GROSS_CEILING, RULE_KEYS.ESI_DISABILITY_CEILING,
  RULE_KEYS.SECTION_80C_CAP, RULE_KEYS.SECTION_80D_CAP, RULE_KEYS.SECTION_80D_SENIOR_CAP,
]);

const ptSlabEntrySchema = z.object({
  minSalary: z.number().min(0),
  maxSalary: z.number().min(0).nullable(),
  amount: z.number().min(0),
  gender: z.string().nullable().optional(),
  specialMonths: z.array(z.object({ month: z.number().int().min(1).max(12), amount: z.number().min(0) })).optional(),
});

const validateRuleValue = (key: string, value: unknown): void => {
  if (RATE_KEYS.has(key)) {
    const v = z.number().min(0).max(1).safeParse(value);
    if (!v.success) throw new AppError(400, "VALIDATION", `Value for ${key} must be a number between 0 and 1`);
    return;
  }
  if (AMOUNT_KEYS.has(key)) {
    const v = z.number().min(0).safeParse(value);
    if (!v.success) throw new AppError(400, "VALIDATION", `Value for ${key} must be a non-negative number`);
    return;
  }
  if (key === RULE_KEYS.PT_SLABS) {
    const v = z.array(ptSlabEntrySchema).min(1).safeParse(value);
    if (!v.success) throw new AppError(400, "VALIDATION", `Value for PT_SLABS must be a non-empty array of slab entries`);
    const slabs = v.data;
    for (let i = 1; i < slabs.length; i++) {
      const prev = slabs[i - 1];
      const curr = slabs[i];
      if (!prev || !curr) continue;
      const prevMax = prev.maxSalary ?? prev.minSalary;
      if (curr.minSalary <= prevMax) {
        throw new AppError(400, "VALIDATION", "PT slabs must be ascending and non-overlapping");
      }
    }
    return;
  }
  if (key === RULE_KEYS.TAX_REGIME_CONFIG) {
    if (typeof value !== "object" || value === null) {
      throw new AppError(400, "VALIDATION", "TAX_REGIME_CONFIG must be an object with OLD and NEW keys");
    }
    const obj = value as Record<string, unknown>;
    if (!obj.OLD || !obj.NEW) {
      throw new AppError(400, "VALIDATION", "TAX_REGIME_CONFIG must contain OLD and NEW regime configurations");
    }
    return;
  }
};

// ── Snapshot reference counting ──

const countSnapshotReferences = async (ruleId: string): Promise<number> => {
  const result: [{ count: bigint }] = await prisma.$queryRaw`
    SELECT COUNT(*)::bigint AS count FROM "PayrollRun"
    WHERE "statutorySnapshot" IS NOT NULL
    AND "statutorySnapshot"->'ruleIds' @> ${JSON.stringify([ruleId])}::jsonb
  `;
  return Number(result[0].count);
};

// ── Platform audit log ──

const logPlatformAction = async (
  email: string,
  action: string,
  entityType: string,
  entityId: string,
  metadata?: Record<string, unknown>,
) => {
  await prisma.platformAuditLog.create({
    data: { actorEmail: email, action, entityType, entityId, metadata: metadata as any ?? undefined },
  });
};

// ── Schemas ──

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
  preview: z.boolean().optional(),
});

const importMinWagesSchema = z.object({
  minimumWages: z.array(createMinWageSchema).min(1).max(500),
  preview: z.boolean().optional(),
});

// ── Platform admin routes ──

export const platformStatutoryRoutes = async (app: FastifyInstance) => {

  // Rule key metadata for UI rendering.
  app.get("/platform/statutory-rules/metadata", { preHandler: app.requirePlatformAdmin }, async () => {
    return ok({ keys: RULE_KEY_METADATA });
  });

  // List all rules with usedByRuns count and isCurrent flag.
  app.get("/platform/statutory-rules", { preHandler: app.requirePlatformAdmin }, async (request) => {
    const query = request.query as { key?: string; scope?: string; stateCode?: string };
    const where: Record<string, unknown> = {};
    if (query.key) where.key = query.key;
    if (query.scope) where.scope = query.scope;
    if (query.stateCode) where.stateCode = query.stateCode;

    const rules = await prisma.statutoryRule.findMany({
      where,
      orderBy: [{ key: "asc" }, { scope: "asc" }, { stateCode: "asc" }, { effectiveFrom: "desc" }],
    });

    // Batch-count snapshot references for all rule IDs in one query.
    const refCounts = new Map<string, number>();
    if (rules.length > 0) {
      const ids = rules.map((r) => r.id);
      const rows: { id: string; cnt: bigint }[] = await prisma.$queryRaw`
        SELECT sr.id, COALESCE(rc.cnt, 0)::bigint AS cnt
        FROM "StatutoryRule" sr
        LEFT JOIN LATERAL (
          SELECT COUNT(*)::bigint AS cnt FROM "PayrollRun"
          WHERE "statutorySnapshot" IS NOT NULL
          AND "statutorySnapshot"->'ruleIds' @> to_jsonb(ARRAY[sr.id])
        ) rc ON TRUE
        WHERE sr.id = ANY(${ids})
      `;
      for (const r of rows) refCounts.set(r.id, Number(r.cnt));
    }

    // Mark isCurrent: for each key+scope+stateCode group, the first (latest effectiveFrom ≤ today) is current.
    const now = new Date();
    const currentIds = new Set<string>();
    const seen = new Set<string>();
    for (const r of rules) {
      const groupKey = `${r.key}|${r.scope}|${r.stateCode ?? ""}`;
      if (!seen.has(groupKey) && r.effectiveFrom <= now) {
        currentIds.add(r.id);
        seen.add(groupKey);
      }
    }

    const enriched = rules.map((r) => ({
      ...r,
      usedByRuns: refCounts.get(r.id) ?? 0,
      isCurrent: currentIds.has(r.id),
    }));

    return ok({ rules: enriched, validKeys: VALID_RULE_KEYS, metadata: RULE_KEY_METADATA });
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

    validateRuleValue(body.key, body.value);

    // Reject duplicate key+scope+stateCode+effectiveFrom.
    const duplicate = await prisma.statutoryRule.findFirst({
      where: {
        key: body.key,
        scope: body.scope,
        stateCode: body.stateCode ?? null,
        effectiveFrom: new Date(body.effectiveFrom),
      },
    });
    if (duplicate) {
      throw new AppError(409, "CONFLICT", `A rule version for ${body.key} (${body.scope}${body.stateCode ? "/" + body.stateCode : ""}) effective ${body.effectiveFrom} already exists`);
    }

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
    await logPlatformAction(request.platformAdmin.email, "CREATE", "StatutoryRule", rule.id, { key: body.key, scope: body.scope, stateCode: body.stateCode ?? null, effectiveFrom: body.effectiveFrom });
    return ok({ rule });
  });

  // Update a rule version — only if not referenced by any payroll run.
  app.patch("/platform/statutory-rules/:id", { preHandler: app.requirePlatformAdmin }, async (request) => {
    const { id } = request.params as { id: string };
    const body = z.object({
      value: z.unknown().optional(),
      effectiveFrom: z.string().date().optional(),
      source: z.string().min(1).nullable().optional(),
    }).parse(request.body);

    const existing = await prisma.statutoryRule.findUnique({ where: { id } });
    if (!existing) throw new AppError(404, "NOT_FOUND", "Rule version not found");

    if (body.value !== undefined) validateRuleValue(existing.key, body.value);

    const usedByRuns = await countSnapshotReferences(id);
    if (usedByRuns > 0) throw new AppError(409, "CONFLICT", `Used by ${usedByRuns} payroll run(s); add a new version instead`);

    const rule = await prisma.statutoryRule.update({
      where: { id },
      data: {
        ...(body.value !== undefined ? { value: body.value as any } : {}),
        ...(body.effectiveFrom ? { effectiveFrom: new Date(body.effectiveFrom) } : {}),
        ...(body.source !== undefined ? { source: body.source } : {}),
      },
    });
    await logPlatformAction(request.platformAdmin.email, "UPDATE", "StatutoryRule", id, { key: existing.key, changes: body });
    return ok({ rule });
  });

  // Delete a rule version — only if not referenced by any payroll run.
  app.delete("/platform/statutory-rules/:id", { preHandler: app.requirePlatformAdmin }, async (request) => {
    const { id } = request.params as { id: string };

    const existing = await prisma.statutoryRule.findUnique({ where: { id } });
    if (!existing) throw new AppError(404, "NOT_FOUND", "Rule version not found");

    const usedByRuns = await countSnapshotReferences(id);
    if (usedByRuns > 0) throw new AppError(409, "CONFLICT", `Used by ${usedByRuns} payroll run(s); add a new version instead`);

    await prisma.statutoryRule.delete({ where: { id } });
    await logPlatformAction(request.platformAdmin.email, "DELETE", "StatutoryRule", id, { key: existing.key });
    return ok({ deleted: true });
  });

  // Bulk import rules (JSON), with optional preview mode.
  app.post("/platform/statutory-rules/import", { preHandler: app.requirePlatformAdmin }, async (request) => {
    const { rules, preview } = importRulesSchema.parse(request.body);

    // Validate every value shape.
    for (const r of rules) validateRuleValue(r.key, r.value);

    if (preview) {
      return ok({ preview: true, count: rules.length, rules: rules.map((r) => ({ key: r.key, scope: r.scope, stateCode: r.stateCode ?? null, effectiveFrom: r.effectiveFrom })) });
    }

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
    await logPlatformAction(request.platformAdmin.email, "IMPORT", "StatutoryRule", "bulk", { count: created.count });
    return ok({ preview: false, count: created.count });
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
    await logPlatformAction(request.platformAdmin.email, "CREATE", "MinimumWage", wage.id, { stateCode: body.stateCode, skillCategory: body.skillCategory });
    return ok({ minimumWage: wage });
  });

  app.patch("/platform/minimum-wages/:id", { preHandler: app.requirePlatformAdmin }, async (request) => {
    const { id } = request.params as { id: string };
    const body = z.object({
      monthlyAmount: z.number().positive().optional(),
      effectiveFrom: z.string().date().optional(),
      source: z.string().min(1).nullable().optional(),
    }).parse(request.body);

    const existing = await prisma.minimumWage.findUnique({ where: { id } });
    if (!existing) throw new AppError(404, "NOT_FOUND", "Minimum wage entry not found");

    const wage = await prisma.minimumWage.update({
      where: { id },
      data: {
        ...(body.monthlyAmount !== undefined ? { monthlyAmount: body.monthlyAmount } : {}),
        ...(body.effectiveFrom ? { effectiveFrom: new Date(body.effectiveFrom) } : {}),
        ...(body.source !== undefined ? { source: body.source } : {}),
      },
    });
    await logPlatformAction(request.platformAdmin.email, "UPDATE", "MinimumWage", id, { changes: body });
    return ok({ minimumWage: wage });
  });

  app.delete("/platform/minimum-wages/:id", { preHandler: app.requirePlatformAdmin }, async (request) => {
    const { id } = request.params as { id: string };

    const existing = await prisma.minimumWage.findUnique({ where: { id } });
    if (!existing) throw new AppError(404, "NOT_FOUND", "Minimum wage entry not found");

    await prisma.minimumWage.delete({ where: { id } });
    await logPlatformAction(request.platformAdmin.email, "DELETE", "MinimumWage", id, { stateCode: existing.stateCode, skillCategory: existing.skillCategory });
    return ok({ deleted: true });
  });

  app.post("/platform/minimum-wages/import", { preHandler: app.requirePlatformAdmin }, async (request) => {
    const { minimumWages, preview } = importMinWagesSchema.parse(request.body);

    if (preview) {
      return ok({ preview: true, count: minimumWages.length, minimumWages: minimumWages.map((w) => ({ stateCode: w.stateCode, skillCategory: w.skillCategory, effectiveFrom: w.effectiveFrom })) });
    }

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
    await logPlatformAction(request.platformAdmin.email, "IMPORT", "MinimumWage", "bulk", { count: created.count });
    return ok({ preview: false, count: created.count });
  });
};

// ── Company admin: read-only view of statutory rules in use ──

export const companyStatutoryRulesRoutes = async (app: FastifyInstance) => {
  app.get("/statutory-rules", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request) => {
    const rules = await prisma.statutoryRule.findMany({
      where: { scope: "NATIONAL" },
      orderBy: [{ key: "asc" }, { effectiveFrom: "desc" }],
    });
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

  app.get("/statutory-rules/effective", { preHandler: app.requireRole(ADMIN_ROLES) }, async (request) => {
    const query = z.object({
      date: z.string().date(),
      state: z.string().min(1).optional(),
    }).parse(request.query);

    const periodDate = new Date(query.date);
    const rates = await getStatutoryRatesForPeriod(prisma, periodDate);
    const ptSlabs = query.state ? await getPtSlabsForPeriod(prisma, query.state, periodDate) : null;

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
