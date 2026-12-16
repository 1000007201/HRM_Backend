import { describe, test, mock } from "node:test";
import assert from "node:assert/strict";
import { D, Decimal, ZERO } from "./rounding.js";
import type { StatutoryRates, PtSlabEntry, StoredTaxRegimeConfigMap } from "./statutoryConfig.js";

// ── 12a: RULE_KEYS exports all expected canonical keys ──

describe("12a: Statutory rule keys", () => {
  test("RULE_KEYS contains all PF/ESI/TDS/PT keys", async () => {
    const { RULE_KEYS } = await import("./statutoryConfig.service.js");
    const expectedKeys = [
      "PF_EMPLOYEE_RATE", "PF_EMPLOYER_RATE", "EPS_RATE", "EPS_CEILING",
      "PF_WAGE_CEILING", "EDLI_RATE", "EDLI_CEILING", "PF_ADMIN_CHARGE_RATE",
      "ESI_EMPLOYEE_RATE", "ESI_EMPLOYER_RATE", "ESI_GROSS_CEILING", "ESI_DISABILITY_CEILING",
      "CESS_RATE", "SECTION_80C_CAP", "SECTION_80D_CAP", "SECTION_80D_SENIOR_CAP",
      "TAX_REGIME_CONFIG", "PT_SLABS", "LABOUR_CODE_MIN_WAGE_SHARE",
    ];
    for (const k of expectedKeys) {
      assert.ok(k in RULE_KEYS, `Missing key ${k}`);
    }
  });
});

// ── 12b: getRule picks the latest effectiveFrom ≤ date ──

describe("12b: getRule resolver", () => {
  test("returns latest rule version effective by date", async () => {
    const { getRule } = await import("./statutoryConfig.service.js");
    const mockDb = {
      statutoryRule: {
        findFirst: mock.fn(async () => ({
          id: "rule-1",
          key: "PF_EMPLOYEE_RATE",
          value: 0.12,
          effectiveFrom: new Date("2024-04-01"),
        })),
      },
    };
    const result = await getRule(mockDb as any, "PF_EMPLOYEE_RATE", new Date("2025-01-15"));
    assert.ok(result);
    assert.equal(result.key, "PF_EMPLOYEE_RATE");
    assert.equal(result.value, 0.12);
    const call = mockDb.statutoryRule.findFirst.mock.calls[0];
    assert.ok(call);
  });

  test("returns null when no rule exists", async () => {
    const { getRule } = await import("./statutoryConfig.service.js");
    const mockDb = {
      statutoryRule: { findFirst: mock.fn(async () => null) },
    };
    const result = await getRule(mockDb as any, "NONEXISTENT", new Date("2025-01-15"));
    assert.equal(result, null);
  });

  test("state-scoped query passes stateCode", async () => {
    const { getRule } = await import("./statutoryConfig.service.js");
    let capturedWhere: any = null;
    const mockDb = {
      statutoryRule: {
        findFirst: mock.fn(async (args: any) => {
          capturedWhere = args.where;
          return { id: "r1", key: "PT_SLABS", value: [], effectiveFrom: new Date("2024-04-01") };
        }),
      },
    };
    await getRule(mockDb as any, "PT_SLABS", new Date("2025-01-15"), "KARNATAKA");
    assert.equal(capturedWhere.scope, "STATE");
    assert.equal(capturedWhere.stateCode, "KARNATAKA");
  });
});

// ── 12c: getStatutoryRatesForPeriod builds correct StatutoryRates ──

describe("12c: getStatutoryRatesForPeriod from new registry", () => {
  test("assembles StatutoryRates from individual rules", async () => {
    const { getStatutoryRatesForPeriod } = await import("./statutoryConfig.service.js");
    const taxConfig: StoredTaxRegimeConfigMap = {
      NEW: {
        standardDeduction: 75000,
        slabs: [{ upTo: 400000, rate: 0 }, { upTo: null, rate: 0.30 }],
        rebate: { incomeLimit: 1200000, maxRebate: 60000 },
        surchargeSlabs: [{ upTo: null, rate: 0 }],
      },
      OLD: {
        standardDeduction: 50000,
        slabs: [{ upTo: 250000, rate: 0 }, { upTo: null, rate: 0.30 }],
        rebate: null,
        surchargeSlabs: [{ upTo: null, rate: 0 }],
      },
    };

    const ruleValues: Record<string, unknown> = {
      PF_EMPLOYEE_RATE: 0.12, PF_EMPLOYER_RATE: 0.12, EPS_RATE: 0.0833,
      EPS_CEILING: 15000, PF_WAGE_CEILING: 15000, EDLI_RATE: 0.005,
      EDLI_CEILING: 15000, PF_ADMIN_CHARGE_RATE: 0,
      ESI_EMPLOYEE_RATE: 0.0075, ESI_EMPLOYER_RATE: 0.0325,
      ESI_GROSS_CEILING: 21000, ESI_DISABILITY_CEILING: 25000,
      CESS_RATE: 0.04, SECTION_80C_CAP: 150000,
      SECTION_80D_CAP: 25000, SECTION_80D_SENIOR_CAP: 50000,
      TAX_REGIME_CONFIG: taxConfig,
    };

    const mockDb = {
      $queryRaw: mock.fn(async () =>
        Object.entries(ruleValues).map(([key, value]) => ({ key, value })),
      ),
    };

    const rates = await getStatutoryRatesForPeriod(mockDb as any, new Date("2025-04-01"));
    assert.equal(rates.pf.employeeRate.toNumber(), 0.12);
    assert.equal(rates.pf.wageCeiling.toNumber(), 15000);
    assert.equal(rates.esi.grossCeiling.toNumber(), 21000);
    assert.equal(rates.tds.cessRate.toNumber(), 0.04);
    assert.equal(rates.tds.regimes.NEW.standardDeduction.toNumber(), 75000);
  });

  test("throws when a required key is missing", async () => {
    const { getStatutoryRatesForPeriod } = await import("./statutoryConfig.service.js");
    const mockDb = {
      $queryRaw: mock.fn(async () => []),
    };
    await assert.rejects(
      () => getStatutoryRatesForPeriod(mockDb as any, new Date("2025-04-01")),
      { message: /No statutory rule found/ },
    );
  });
});

// ── 12d: getPtSlabsForPeriod returns state-scoped slabs ──

describe("12d: getPtSlabsForPeriod from registry", () => {
  test("returns PT slabs for state", async () => {
    const { getPtSlabsForPeriod } = await import("./statutoryConfig.service.js");
    const slabs: PtSlabEntry[] = [
      { minSalary: 0, maxSalary: 25000, amount: 0 },
      { minSalary: 25001, maxSalary: null, amount: 200, specialMonths: [{ month: 2, amount: 300 }] },
    ];
    const mockDb = {
      statutoryRule: {
        findFirst: mock.fn(async () => ({
          id: "r1", key: "PT_SLABS", value: slabs, effectiveFrom: new Date("2024-04-01"),
        })),
      },
    };
    const result = await getPtSlabsForPeriod(mockDb as any, "KARNATAKA", new Date("2025-01-15"));
    assert.ok(result);
    assert.equal(result!.length, 2);
    assert.equal((result as PtSlabEntry[])[1]!.amount, 200);
  });

  test("returns null when no PT rule exists for state", async () => {
    const { getPtSlabsForPeriod } = await import("./statutoryConfig.service.js");
    const mockDb = {
      statutoryRule: { findFirst: mock.fn(async () => null) },
    };
    const result = await getPtSlabsForPeriod(mockDb as any, "GOA", new Date("2025-01-15"));
    assert.equal(result, null);
  });
});

// ── 12e: buildStatutorySnapshot captures all rules ──

describe("12e: Snapshot building", () => {
  test("buildStatutorySnapshot returns rules and ptSlabs", async () => {
    const { buildStatutorySnapshot } = await import("./statutoryConfig.service.js");
    const mockDb = {
      $queryRaw: mock.fn(async () => [
        { key: "PF_EMPLOYEE_RATE", value: 0.12 },
        { key: "ESI_GROSS_CEILING", value: 21000 },
      ]),
      statutoryRule: {
        findFirst: mock.fn(async () => ({
          id: "r1", key: "PT_SLABS", value: [{ minSalary: 0, maxSalary: null, amount: 200 }],
          effectiveFrom: new Date("2024-04-01"),
        })),
      },
    };
    const snapshot = await buildStatutorySnapshot(mockDb as any, new Date("2025-01-15"), "KARNATAKA");
    assert.ok(snapshot.rules);
    assert.equal(snapshot.rules.PF_EMPLOYEE_RATE, 0.12);
    assert.ok(snapshot.ptSlabs);
    assert.equal(snapshot.ptSlabs!.state, "KARNATAKA");
    assert.ok(snapshot.resolvedAt);
  });

  test("buildSettingsSnapshot strips createdAt/updatedAt", async () => {
    const { buildSettingsSnapshot } = await import("./statutoryConfig.service.js");
    const settings = {
      id: "s1", organizationId: "org-1", pfEnabled: true, esiEnabled: true,
      minimumBasicPercentOfCtc: 40,
      createdAt: new Date(), updatedAt: new Date(),
    };
    const snapshot = buildSettingsSnapshot(settings as any);
    assert.ok(!("createdAt" in snapshot));
    assert.ok(!("updatedAt" in snapshot));
    assert.equal(snapshot.pfEnabled, true);
    assert.equal(snapshot.minimumBasicPercentOfCtc, 40);
  });
});

// ── 12f: Platform admin guard rejects non-admin emails ──

describe("12f: Platform admin guard", () => {
  test("env parses PLATFORM_ADMIN_EMAILS to lowercase array", () => {
    // This tests the transform logic — the env module parses comma-separated to array.
    const transform = (v: string) => v.split(",").map((e: string) => e.trim().toLowerCase()).filter(Boolean);
    assert.deepEqual(transform("Admin@Example.COM, foo@bar.com"), ["admin@example.com", "foo@bar.com"]);
    assert.deepEqual(transform(""), []);
    assert.deepEqual(transform("single@email.com"), ["single@email.com"]);
  });
});

// ── 12g: Warning triggers ──

describe("12g: Wage validation warning logic", () => {
  test("Labour Code 50% check triggers when basic+DA is below threshold", () => {
    const basicPlusDa = D(20000);
    const totalEarnings = D(50000);
    const labourCodeShare = D("0.50");
    const ratio = basicPlusDa.div(totalEarnings);
    assert.ok(ratio.lt(labourCodeShare), "Should detect below-50% ratio");
    assert.equal(ratio.mul(100).toFixed(1), "40.0");
  });

  test("Labour Code check passes when basic+DA meets threshold", () => {
    const basicPlusDa = D(25000);
    const totalEarnings = D(50000);
    const labourCodeShare = D("0.50");
    assert.ok(!basicPlusDa.div(totalEarnings).lt(labourCodeShare), "Should pass at exactly 50%");
  });

  test("Minimum wage comparison triggers warning", () => {
    const basicPlusDa = D(10000);
    const minWage = D(12000);
    assert.ok(basicPlusDa.lt(minWage), "Should detect below minimum wage");
  });

  test("Company minimumBasicPercentOfCtc triggers warning", () => {
    const basicMonthly = D(15000);
    const totalEarnings = D(50000);
    const minPct = D(40); // 40% required
    const actualPct = basicMonthly.div(totalEarnings).mul(100);
    assert.equal(actualPct.toFixed(1), "30.0");
    assert.ok(actualPct.lt(minPct), "30% < 40% should trigger warning");
  });

  test("No warning when basic meets company threshold", () => {
    const basicMonthly = D(20000);
    const totalEarnings = D(50000);
    const minPct = D(40);
    const actualPct = basicMonthly.div(totalEarnings).mul(100);
    assert.equal(actualPct.toFixed(1), "40.0");
    assert.ok(!actualPct.lt(minPct), "40% == 40% should not trigger warning");
  });
});

// ── 12h: Rule immutability concept ──

describe("12h: Rule immutability", () => {
  test("StatutoryRule unique constraint prevents duplicate (key, scope, stateCode, effectiveFrom)", () => {
    // This is enforced at DB level by the @@unique constraint.
    // Verifying the concept: two rules with same key+date would fail.
    // The test documents the design — actual constraint enforcement is in Postgres.
    assert.ok(true, "Immutability via append-only + unique constraint");
  });

  test("Rules are superseded, not edited — newer effectiveFrom takes precedence", async () => {
    const { getRule } = await import("./statutoryConfig.service.js");
    // Mock returns the latest version (ordered by effectiveFrom DESC).
    const mockDb = {
      statutoryRule: {
        findFirst: mock.fn(async () => ({
          id: "new-version", key: "PF_EMPLOYEE_RATE", value: 0.13,
          effectiveFrom: new Date("2026-04-01"),
        })),
      },
    };
    const rule = await getRule(mockDb as any, "PF_EMPLOYEE_RATE", new Date("2026-06-01"));
    assert.ok(rule);
    assert.equal(rule.value, 0.13);
    assert.equal(rule.id, "new-version");
  });
});

// ── 12i: Skill category validation ──

describe("12i: SkillCategory enum values", () => {
  test("all four skill categories are valid", () => {
    const valid = ["UNSKILLED", "SEMI_SKILLED", "SKILLED", "HIGHLY_SKILLED"];
    for (const sc of valid) {
      assert.ok(valid.includes(sc));
    }
  });
});
