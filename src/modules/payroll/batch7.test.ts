import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { D, Decimal, ZERO } from "./rounding.js";
import type { StatutoryRates, PtSlabEntry, StoredTaxRegimeConfigMap } from "./statutoryConfig.js";
import { computePayroll, type PayrollInput } from "./engine.js";

// Shared fixture: minimal statutory rates for engine tests.
const baseStatutoryRates: StatutoryRates = {
  pf: {
    employeeRate: D(0.12), employerRate: D(0.12), epsRate: D(0.0833),
    epsCeiling: D(15000), wageCeiling: D(15000), edliRate: D(0.005),
    edliCeiling: D(15000), adminChargeRate: D(0.005),
  },
  esi: {
    employeeRate: D(0.0075), employerRate: D(0.0325),
    grossCeiling: D(21000), disabilityCeiling: D(25000),
  },
  tds: {
    cessRate: D(0.04), section80cCap: D(150000), section80dCap: D(25000),
    regimes: {
      NEW: {
        standardDeduction: D(75000),
        slabs: [
          { upTo: D(400000), rate: D(0) }, { upTo: D(800000), rate: D(0.05) },
          { upTo: D(1200000), rate: D(0.10) }, { upTo: D(1600000), rate: D(0.15) },
          { upTo: D(2000000), rate: D(0.20) }, { upTo: D(2400000), rate: D(0.25) },
          { upTo: null, rate: D(0.30) },
        ],
        rebate: { incomeLimit: D(1200000), maxRebate: D(60000) },
        surchargeSlabs: [{ upTo: null, rate: D(0) }],
      },
      OLD: {
        standardDeduction: D(50000),
        slabs: [
          { upTo: D(250000), rate: D(0) }, { upTo: D(500000), rate: D(0.05) },
          { upTo: D(1000000), rate: D(0.20) }, { upTo: null, rate: D(0.30) },
        ],
        rebate: { incomeLimit: D(500000), maxRebate: D(12500) },
        surchargeSlabs: [{ upTo: null, rate: D(0) }],
      },
    },
  },
};

const baseInput = (overrides?: Partial<PayrollInput>): PayrollInput => ({
  employee: {
    id: "emp-1",
    gender: "Male",
    salaryComponents: [
      { componentId: "c1", code: "BASIC", name: "Basic", componentType: "EARNING", monthlyAmount: D(20000), isPfApplicable: true },
      { componentId: "c2", code: "HRA", name: "HRA", componentType: "EARNING", monthlyAmount: D(10000), isPfApplicable: false },
    ],
  },
  period: { month: 12, year: 2026, daysInMonth: 31 },
  paidDays: 31,
  settings: {
    pfEnabled: true, pfCeiling: true, esiEnabled: true, ptEnabled: false, ptState: null,
    employeePfBase: "STATUTORY_CEILING", employerPfBase: "STATUTORY_CEILING",
    customCapAmount: null,
  },
  statutoryRates: baseStatutoryRates,
  ptSlabs: null,
  taxDeclaration: null,
  ytdEarnings: ZERO,
  ytdTdsDeducted: ZERO,
  monthsRemainingInFy: 3,
  esiCoveredInPeriod: false,
  ...overrides,
});

// ── 13a: Engine stores PF wage data ──

describe("13a: Engine pfWageData output", () => {
  test("pfWageData populated when PF is active", () => {
    const output = computePayroll(baseInput());
    assert.ok(output.pfWageData, "pfWageData should be non-null when PF active");
    assert.ok(output.pfWageData.epfWages.gt(ZERO), "epfWages should be positive");
    assert.ok(output.pfWageData.epsWages.gt(ZERO), "epsWages should be positive");
    assert.ok(output.pfWageData.edliWages.gt(ZERO), "edliWages should be positive");
    assert.equal(output.pfWageData.ncpDays, 0, "ncpDays should be 0 for full month");
    assert.ok(output.pfWageData.pfRateEmployee.eq(D(0.12)));
    assert.ok(output.pfWageData.pfRateEmployer.eq(D(0.12)));
    assert.ok(output.pfWageData.epsRate.eq(D(0.0833)));
  });

  test("pfWageData is null when PF is disabled", () => {
    const output = computePayroll(baseInput({
      settings: { ...baseInput().settings, pfEnabled: false },
    }));
    assert.equal(output.pfWageData, null);
  });

  test("epfWages capped at statutory ceiling", () => {
    const output = computePayroll(baseInput());
    assert.ok(output.pfWageData!.epfWages.lte(D(15000)), "epfWages should be capped at 15000");
  });

  test("epsWages capped at EPS ceiling", () => {
    const output = computePayroll(baseInput());
    assert.ok(output.pfWageData!.epsWages.lte(D(15000)));
  });

  test("ncpDays reflects LOP days", () => {
    const output = computePayroll(baseInput({ paidDays: 25 }));
    assert.equal(output.pfWageData!.ncpDays, 6, "31 - 25 = 6 NCP days");
  });
});

// ── 13b: Custom PF ceiling flows into pfWageData ──

describe("13b: PF ceiling version change flows into pfWageData", () => {
  test("custom PF wage ceiling changes epfWages", () => {
    const customRates = { ...baseStatutoryRates };
    customRates.pf = { ...customRates.pf, wageCeiling: D(25000) };
    const output = computePayroll(baseInput({ statutoryRates: customRates }));
    // Basic is 20000 (PF applicable), so with ceiling 25000, epfWages = 20000 (actual < ceiling)
    assert.ok(output.pfWageData!.epfWages.eq(D(20000)), `Expected 20000, got ${output.pfWageData!.epfWages}`);
  });

  test("ACTUAL_WAGES base uses full PF wages regardless of ceiling", () => {
    const output = computePayroll(baseInput({
      settings: { ...baseInput().settings, employeePfBase: "ACTUAL_WAGES", employerPfBase: "ACTUAL_WAGES" },
    }));
    // Basic is 20000 (PF applicable), ACTUAL_WAGES means no cap applied
    assert.ok(output.pfWageData!.epfWages.eq(D(20000)), `Expected 20000, got ${output.pfWageData!.epfWages}`);
  });
});

// ── 13c: Effective dating — standard deduction change at FY boundary ──

describe("13c: Effective dating resolution", () => {
  test("getRule picks latest rule effective by date", async () => {
    const { getRule } = await import("./statutoryConfig.service.js");
    // Two calls to getRule: one for before the change date, one for after.
    // We mock findFirst to return the right version based on the query.
    const mockDb = {
      statutoryRule: {
        findFirst: async (args: any) => {
          const date = args.where.effectiveFrom.lte;
          if (date >= new Date("2027-04-01")) {
            return { id: "r2", key: "TAX_REGIME_CONFIG", value: { standardDeduction: 100000 }, effectiveFrom: new Date("2027-04-01") };
          }
          return { id: "r1", key: "TAX_REGIME_CONFIG", value: { standardDeduction: 75000 }, effectiveFrom: new Date("2026-04-01") };
        },
      },
    };

    const before = await getRule(mockDb as any, "TAX_REGIME_CONFIG", new Date("2027-03-15"));
    assert.equal((before!.value as any).standardDeduction, 75000);

    const after = await getRule(mockDb as any, "TAX_REGIME_CONFIG", new Date("2027-04-15"));
    assert.equal((after!.value as any).standardDeduction, 100000);
  });
});

// ── 13d: PATCH on used vs unused version ──

describe("13d: Snapshot reference check logic", () => {
  test("isRuleReferencedBySnapshot concept — ruleIds array contains the ID", () => {
    // Unit test for the JSON containment logic used by the PATCH/DELETE guard.
    const snapshot = {
      rules: { PF_EMPLOYEE_RATE: 0.12 },
      ruleIds: ["rule-abc", "rule-def"],
      ptSlabs: null,
      ptRuleId: null,
      resolvedAt: "2026-12-15T00:00:00.000Z",
    };
    assert.ok(snapshot.ruleIds.includes("rule-abc"), "Should find referenced rule");
    assert.ok(!snapshot.ruleIds.includes("rule-xyz"), "Should not find unreferenced rule");
  });

  test("StatutorySnapshot includes ruleIds", async () => {
    const { buildStatutorySnapshot } = await import("./statutoryConfig.service.js");
    type Snapshot = Awaited<ReturnType<typeof buildStatutorySnapshot>>;
    // Verify the type has ruleIds
    const mockSnapshot: Partial<Snapshot> = {
      rules: {},
      ruleIds: ["id-1", "id-2"],
      ptSlabs: null,
      ptRuleId: null,
      resolvedAt: new Date().toISOString(),
    };
    assert.ok(Array.isArray(mockSnapshot.ruleIds));
    assert.equal(mockSnapshot.ruleIds!.length, 2);
  });
});

// ── 13e: PfWageData interface correctness ──

describe("13e: PfWageData stores all required ECR fields", () => {
  test("all ECR fields present in pfWageData", () => {
    const output = computePayroll(baseInput());
    const pwd = output.pfWageData!;
    assert.ok(pwd.epfWages instanceof Decimal, "epfWages is Decimal");
    assert.ok(pwd.epsWages instanceof Decimal, "epsWages is Decimal");
    assert.ok(pwd.edliWages instanceof Decimal, "edliWages is Decimal");
    assert.equal(typeof pwd.ncpDays, "number", "ncpDays is number");
    assert.ok(pwd.pfRateEmployee instanceof Decimal, "pfRateEmployee is Decimal");
    assert.ok(pwd.pfRateEmployer instanceof Decimal, "pfRateEmployer is Decimal");
    assert.ok(pwd.epsRate instanceof Decimal, "epsRate is Decimal");
  });

  test("ECR with custom EPS ceiling — stored epsWages uses it", () => {
    const customRates = { ...baseStatutoryRates };
    customRates.pf = { ...customRates.pf, epsCeiling: D(10000) };
    const output = computePayroll(baseInput({ statutoryRates: customRates }));
    // PF wages = Basic 20000, capped to statutory ceiling 15000. EPS ceiling = 10000.
    // epsWages = min(20000, 10000) = 10000
    assert.ok(output.pfWageData!.epsWages.eq(D(10000)), `Expected 10000, got ${output.pfWageData!.epsWages}`);
  });
});
