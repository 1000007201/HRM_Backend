import type { Prisma, PrismaClient } from "../../generated/prisma/client.js";
import { AppError } from "../../core/errors.js";
import { D } from "./rounding.js";
import type {
  PtSlabEntry,
  StatutoryRates,
  StoredTaxRegimeConfigMap,
  TaxRegimeConfig,
  TaxSlabBand,
  SurchargeSlabBand,
} from "./statutoryConfig.js";

type Db = PrismaClient | Prisma.TransactionClient;

// ── Canonical rule keys ──

export const RULE_KEYS = {
  PF_EMPLOYEE_RATE: "PF_EMPLOYEE_RATE",
  PF_EMPLOYER_RATE: "PF_EMPLOYER_RATE",
  EPS_RATE: "EPS_RATE",
  EPS_CEILING: "EPS_CEILING",
  PF_WAGE_CEILING: "PF_WAGE_CEILING",
  EDLI_RATE: "EDLI_RATE",
  EDLI_CEILING: "EDLI_CEILING",
  PF_ADMIN_CHARGE_RATE: "PF_ADMIN_CHARGE_RATE",
  ESI_EMPLOYEE_RATE: "ESI_EMPLOYEE_RATE",
  ESI_EMPLOYER_RATE: "ESI_EMPLOYER_RATE",
  ESI_GROSS_CEILING: "ESI_GROSS_CEILING",
  ESI_DISABILITY_CEILING: "ESI_DISABILITY_CEILING",
  CESS_RATE: "CESS_RATE",
  SECTION_80C_CAP: "SECTION_80C_CAP",
  SECTION_80D_CAP: "SECTION_80D_CAP",
  SECTION_80D_SENIOR_CAP: "SECTION_80D_SENIOR_CAP",
  TAX_REGIME_CONFIG: "TAX_REGIME_CONFIG",
  PT_SLABS: "PT_SLABS",
  LABOUR_CODE_MIN_WAGE_SHARE: "LABOUR_CODE_MIN_WAGE_SHARE",
} as const;

export type RuleKey = (typeof RULE_KEYS)[keyof typeof RULE_KEYS];

const NATIONAL_NUMERIC_KEYS: RuleKey[] = [
  RULE_KEYS.PF_EMPLOYEE_RATE, RULE_KEYS.PF_EMPLOYER_RATE, RULE_KEYS.EPS_RATE,
  RULE_KEYS.EPS_CEILING, RULE_KEYS.PF_WAGE_CEILING, RULE_KEYS.EDLI_RATE,
  RULE_KEYS.EDLI_CEILING, RULE_KEYS.PF_ADMIN_CHARGE_RATE,
  RULE_KEYS.ESI_EMPLOYEE_RATE, RULE_KEYS.ESI_EMPLOYER_RATE,
  RULE_KEYS.ESI_GROSS_CEILING, RULE_KEYS.ESI_DISABILITY_CEILING,
  RULE_KEYS.CESS_RATE, RULE_KEYS.SECTION_80C_CAP,
  RULE_KEYS.SECTION_80D_CAP, RULE_KEYS.SECTION_80D_SENIOR_CAP,
];

// ── Low-level resolver ──

interface ResolvedRule {
  id: string;
  key: string;
  value: unknown;
  effectiveFrom: Date;
}

export const getRule = async (
  db: Db,
  key: string,
  periodDate: Date,
  stateCode?: string | null,
): Promise<ResolvedRule | null> => {
  const scope = stateCode ? "STATE" : "NATIONAL";
  const row = await (db as PrismaClient).statutoryRule.findFirst({
    where: {
      key,
      scope,
      ...(stateCode ? { stateCode } : { stateCode: null }),
      effectiveFrom: { lte: periodDate },
    },
    orderBy: { effectiveFrom: "desc" },
  });
  if (!row) return null;
  return { id: row.id, key: row.key, value: row.value, effectiveFrom: row.effectiveFrom };
};

interface ResolvedNationalRule { id: string; key: string; value: unknown }

// Batch-fetch all NATIONAL rules effective by periodDate (one query).
const resolveNationalRules = async (
  db: Db,
  periodDate: Date,
): Promise<ResolvedNationalRule[]> => {
  return await (db as PrismaClient).$queryRaw`
    SELECT DISTINCT ON (key) id, key, value
    FROM "StatutoryRule"
    WHERE scope = 'NATIONAL' AND "stateCode" IS NULL AND "effectiveFrom" <= ${periodDate}
    ORDER BY key, "effectiveFrom" DESC
  `;
};

// ── Slab converters (same as before) ──

const toDecimalSlab = (s: { upTo: number | null; rate: number }): TaxSlabBand => ({
  upTo: s.upTo !== null ? D(s.upTo) : null,
  rate: D(s.rate),
});

const toDecimalSurcharge = (s: { upTo: number | null; rate: number }): SurchargeSlabBand => ({
  upTo: s.upTo !== null ? D(s.upTo) : null,
  rate: D(s.rate),
});

const convertRegime = (stored: StoredTaxRegimeConfigMap[keyof StoredTaxRegimeConfigMap]): TaxRegimeConfig => ({
  standardDeduction: D(stored.standardDeduction),
  slabs: stored.slabs.map(toDecimalSlab),
  rebate: stored.rebate ? { incomeLimit: D(stored.rebate.incomeLimit), maxRebate: D(stored.rebate.maxRebate) } : null,
  surchargeSlabs: stored.surchargeSlabs.map(toDecimalSurcharge),
});

// ── High-level adapters (same interface as before) ──

const requireNumeric = (rules: Map<string, unknown>, key: string): string => {
  const v = rules.get(key);
  if (v === undefined || v === null) throw new AppError(500, "INTERNAL", `No statutory rule found for ${key} — seed the StatutoryRule table`);
  return String(v);
};

export const getStatutoryRatesForPeriod = async (
  db: Db,
  periodDate: Date,
): Promise<StatutoryRates> => {
  const resolved = await resolveNationalRules(db, periodDate);
  const rules = new Map(resolved.map((r) => [r.key, r.value]));

  // Ensure all required keys exist.
  for (const k of NATIONAL_NUMERIC_KEYS) {
    if (!rules.has(k)) throw new AppError(500, "INTERNAL", `No statutory rule found for ${k} — seed the StatutoryRule table`);
  }

  const taxConfig = rules.get(RULE_KEYS.TAX_REGIME_CONFIG) as StoredTaxRegimeConfigMap | undefined;
  if (!taxConfig) throw new AppError(500, "INTERNAL", "No TAX_REGIME_CONFIG rule found — seed the StatutoryRule table");

  return {
    pf: {
      employeeRate: D(requireNumeric(rules, RULE_KEYS.PF_EMPLOYEE_RATE)),
      employerRate: D(requireNumeric(rules, RULE_KEYS.PF_EMPLOYER_RATE)),
      epsRate: D(requireNumeric(rules, RULE_KEYS.EPS_RATE)),
      epsCeiling: D(requireNumeric(rules, RULE_KEYS.EPS_CEILING)),
      wageCeiling: D(requireNumeric(rules, RULE_KEYS.PF_WAGE_CEILING)),
      edliRate: D(requireNumeric(rules, RULE_KEYS.EDLI_RATE)),
      edliCeiling: D(requireNumeric(rules, RULE_KEYS.EDLI_CEILING)),
      adminChargeRate: D(requireNumeric(rules, RULE_KEYS.PF_ADMIN_CHARGE_RATE)),
    },
    esi: {
      employeeRate: D(requireNumeric(rules, RULE_KEYS.ESI_EMPLOYEE_RATE)),
      employerRate: D(requireNumeric(rules, RULE_KEYS.ESI_EMPLOYER_RATE)),
      grossCeiling: D(requireNumeric(rules, RULE_KEYS.ESI_GROSS_CEILING)),
      disabilityCeiling: D(requireNumeric(rules, RULE_KEYS.ESI_DISABILITY_CEILING)),
    },
    tds: {
      cessRate: D(requireNumeric(rules, RULE_KEYS.CESS_RATE)),
      section80cCap: D(requireNumeric(rules, RULE_KEYS.SECTION_80C_CAP)),
      section80dCap: D(requireNumeric(rules, RULE_KEYS.SECTION_80D_CAP)),
      regimes: {
        NEW: convertRegime(taxConfig.NEW),
        OLD: convertRegime(taxConfig.OLD),
      },
    },
  };
};

export const getPtSlabsForPeriod = async (
  db: Db,
  state: string,
  periodDate: Date,
): Promise<PtSlabEntry[] | null> => {
  const rule = await getRule(db, RULE_KEYS.PT_SLABS, periodDate, state);
  return rule ? (rule.value as unknown as PtSlabEntry[]) : null;
};

// ── Snapshot helpers ──

export interface StatutorySnapshot {
  rules: Record<string, unknown>;
  ruleIds: string[];
  ptSlabs: { state: string; slabs: PtSlabEntry[] } | null;
  ptRuleId: string | null;
  resolvedAt: string;
}

export const buildStatutorySnapshot = async (
  db: Db,
  periodDate: Date,
  ptState: string | null,
): Promise<StatutorySnapshot> => {
  const resolved = await resolveNationalRules(db, periodDate);
  const rulesObj = Object.fromEntries(resolved.map((r) => [r.key, r.value]));
  const ruleIds = resolved.map((r) => r.id);
  let ptSlabs: StatutorySnapshot["ptSlabs"] = null;
  let ptRuleId: string | null = null;
  if (ptState) {
    const ptRule = await getRule(db, RULE_KEYS.PT_SLABS, periodDate, ptState);
    if (ptRule) {
      ptSlabs = { state: ptState, slabs: ptRule.value as unknown as PtSlabEntry[] };
      ptRuleId = ptRule.id;
      ruleIds.push(ptRuleId);
    }
  }
  return { rules: rulesObj, ruleIds, ptSlabs, ptRuleId, resolvedAt: new Date().toISOString() };
};

export const buildSettingsSnapshot = (settings: Record<string, unknown>): Record<string, unknown> => {
  const { createdAt, updatedAt, ...rest } = settings;
  return rest;
};
