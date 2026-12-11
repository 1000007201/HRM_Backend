import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { computePayroll, type PayrollInput, type PayrollAdjustmentInput, STATUTORY_COMPONENT_NAMES } from "./engine.js";
import { D, Decimal, ZERO } from "./rounding.js";
import type { PtSlabEntry, StatutoryRates } from "./statutoryConfig.js";

// ── Helpers ──

const findComponent = (output: ReturnType<typeof computePayroll>, name: string) =>
  output.components.find((c) => c.name === name);

const assertDecEq = (actual: Decimal, expected: string | number, label: string) => {
  assert.equal(actual.toFixed(2), D(expected).toFixed(2), label);
};

// ── Statutory config fixtures (same as engine.test.ts) ──

const STATUTORY_RATES: StatutoryRates = {
  pf: {
    employeeRate: D("0.12"),
    employerRate: D("0.12"),
    epsRate: D("0.0833"),
    epsCeiling: D(15000),
    wageCeiling: D(15000),
    edliRate: D("0.005"),
    edliCeiling: D(15000),
    adminChargeRate: D(0),
  },
  esi: {
    employeeRate: D("0.0075"),
    employerRate: D("0.0325"),
    grossCeiling: D(21000),
    disabilityCeiling: D(25000),
  },
  tds: {
    cessRate: D("0.04"),
    section80cCap: D(150000),
    section80dCap: D(25000),
    regimes: {
      NEW: {
        standardDeduction: D(75000),
        slabs: [
          { upTo: D(400000), rate: D(0) },
          { upTo: D(800000), rate: D("0.05") },
          { upTo: D(1200000), rate: D("0.10") },
          { upTo: D(1600000), rate: D("0.15") },
          { upTo: D(2000000), rate: D("0.20") },
          { upTo: D(2400000), rate: D("0.25") },
          { upTo: null, rate: D("0.30") },
        ],
        rebate: { incomeLimit: D(1200000), maxRebate: D(60000) },
        surchargeSlabs: [
          { upTo: D(5000000), rate: D(0) },
          { upTo: D(10000000), rate: D("0.10") },
          { upTo: D(20000000), rate: D("0.15") },
          { upTo: D(50000000), rate: D("0.25") },
          { upTo: null, rate: D("0.25") },
        ],
      },
      OLD: {
        standardDeduction: D(50000),
        slabs: [
          { upTo: D(250000), rate: D(0) },
          { upTo: D(500000), rate: D("0.05") },
          { upTo: D(1000000), rate: D("0.20") },
          { upTo: null, rate: D("0.30") },
        ],
        rebate: { incomeLimit: D(500000), maxRebate: D(12500) },
        surchargeSlabs: [
          { upTo: D(5000000), rate: D(0) },
          { upTo: D(10000000), rate: D("0.10") },
          { upTo: D(20000000), rate: D("0.15") },
          { upTo: D(50000000), rate: D("0.25") },
          { upTo: null, rate: D("0.37") },
        ],
      },
    },
  },
};

const KARNATAKA_PT: PtSlabEntry[] = [
  { minSalary: 0, maxSalary: 24999, amount: 0 },
  { minSalary: 25000, maxSalary: null, amount: 200, specialMonths: [{ month: 2, amount: 300 }] },
];

const makeInput = (overrides: Partial<PayrollInput> = {}): PayrollInput => ({
  employee: {
    id: "emp1",
    gender: "M",
    salaryComponents: [
      { componentId: "basic", code: "BASIC", name: "Basic Pay", componentType: "EARNING", monthlyAmount: D(72000), isPfApplicable: true },
      { componentId: "hra", code: "HRA", name: "HRA", componentType: "EARNING", monthlyAmount: D(28800), isPfApplicable: false },
      { componentId: "special", code: "SPECIAL", name: "Special Allowance", componentType: "EARNING", monthlyAmount: D(19200), isPfApplicable: false },
    ],
  },
  period: { month: 12, year: 2026, daysInMonth: 31 },
  paidDays: 31,
  settings: { pfEnabled: true, pfCeiling: true, employeePfBase: "STATUTORY_CEILING" as const, employerPfBase: "STATUTORY_CEILING" as const, customCapAmount: null, esiEnabled: false, ptEnabled: true, ptState: "KARNATAKA" },
  statutoryRates: STATUTORY_RATES,
  ptSlabs: KARNATAKA_PT,
  taxDeclaration: null,
  ytdEarnings: ZERO,
  ytdTdsDeducted: ZERO,
  monthsRemainingInFy: 4,
  esiCoveredInPeriod: null,
  ...overrides,
});

// ── 8a: Opening balance — go-live December 2026, ₹1,20,000/month, new regime ──
// Opening: gross 9,60,000, TDS 58,760 (Apr–Nov, 8 months).
// December: gross 1,20,000; projected annual = 9,60,000 + 1,20,000 × 4 = 14,40,000.
// Taxable = 14,40,000 − 75,000 SD = 13,65,000.
// Tax: 4L@0 + 4L@5% + 4L@10% + 1,65,000@15% = 84,750. Cess 4% = 3,390. Total = 88,140.
// Already paid = 58,760. Remaining = 29,380. Monthly = 29,380 / 4 = 7,345.

describe("8a: Opening balance — ₹1,20,000/month, go-live Dec 2026", () => {
  const result = computePayroll(makeInput({
    ytdEarnings: D(960000),
    ytdTdsDeducted: D(58760),
    monthsRemainingInFy: 4,
    period: { month: 12, year: 2026, daysInMonth: 31 },
    paidDays: 31,
  }));

  test("gross = 1,20,000", () => assertDecEq(result.grossEarnings, 120000, "gross"));
  test("TDS = 7,345", () => assertDecEq(findComponent(result, STATUTORY_COMPONENT_NAMES.TDS)!.amount, 7345, "TDS"));
});

describe("8a-control: Same without opening balance — TDS differs", () => {
  const result = computePayroll(makeInput({
    ytdEarnings: ZERO,
    ytdTdsDeducted: ZERO,
    monthsRemainingInFy: 4,
    period: { month: 12, year: 2026, daysInMonth: 31 },
    paidDays: 31,
  }));

  test("TDS without opening balance differs from 7,345", () => {
    const tds = findComponent(result, STATUTORY_COMPONENT_NAMES.TDS);
    // With ytd 0, projected = 120000 × 4 = 480000. Taxable = 405000. Under rebate limit → TDS 0.
    assert.equal(tds, undefined, "TDS should be 0 (under rebate limit)");
  });
});

// ── 8b: Retro arrears ──
// Basic 10,000 → 12,000 effective 1 July, PF ceiling on. July+Aug PAID.
// September: arrear Basic = 2 × (12,000 − 10,000) = 4,000.
// PF on arrears: 12% of 4,000 = 480. Taxable in September.

describe("8b: Retro arrears — Basic 10k→12k, 2 months", () => {
  const arrearAdj: PayrollAdjustmentInput[] = [
    { id: "arr1", type: "ARREAR", label: "Salary Revision Arrears (Jul, Aug)", amount: D(4000), isTaxable: true, isPfApplicable: true, isEsiApplicable: false },
  ];

  const result = computePayroll(makeInput({
    employee: {
      id: "emp1", gender: "M",
      salaryComponents: [
        { componentId: "basic", code: "BASIC", name: "Basic Pay", componentType: "EARNING", monthlyAmount: D(12000), isPfApplicable: true },
      ],
    },
    period: { month: 9, year: 2026, daysInMonth: 30 },
    paidDays: 30,
    settings: { pfEnabled: true, pfCeiling: true, employeePfBase: "STATUTORY_CEILING" as const, employerPfBase: "STATUTORY_CEILING" as const, customCapAmount: null, esiEnabled: false, ptEnabled: false, ptState: "KARNATAKA" },
    adjustments: arrearAdj,
    monthsRemainingInFy: 7,
  }));

  test("gross includes arrears = 12,000 + 4,000 = 16,000", () => assertDecEq(result.grossEarnings, 16000, "gross"));
  test("arrear line item present", () => {
    const arrearLine = result.components.find((c) => c.name.includes("Arrears"));
    assert.ok(arrearLine, "arrear component should exist");
    assertDecEq(arrearLine!.amount, 4000, "arrear amount");
  });
  // PF base = min(12,000 + 4,000, 15,000) = 15,000. Employee PF = 12% × 15,000 = 1,800.
  test("PF = 1,800 (capped at ceiling including arrear)", () => {
    assertDecEq(findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYEE_PF)!.amount, 1800, "PF");
  });
});

// ── 8c: Mid-month revision ──
// Basic 10,000 → 12,400 from 16th of a 30-day month.
// Basic = 10,000 × 15/30 + 12,400 × 15/30 = 5,000 + 6,200 = 11,200.
// This is handled by the service layer (two structures, proration) — the engine
// sees just one salary input. We test the engine sees the right amount.

describe("8c: Mid-month revision — Basic = 11,200 (passed pre-computed)", () => {
  const result = computePayroll(makeInput({
    employee: {
      id: "emp1", gender: "M",
      salaryComponents: [
        { componentId: "basic", code: "BASIC", name: "Basic Pay", componentType: "EARNING", monthlyAmount: D(11200), isPfApplicable: true },
      ],
    },
    period: { month: 10, year: 2026, daysInMonth: 30 },
    paidDays: 30,
    settings: { pfEnabled: true, pfCeiling: true, employeePfBase: "STATUTORY_CEILING" as const, employerPfBase: "STATUTORY_CEILING" as const, customCapAmount: null, esiEnabled: false, ptEnabled: false, ptState: "KARNATAKA" },
    monthsRemainingInFy: 6,
  }));

  test("gross = 11,200", () => assertDecEq(result.grossEarnings, 11200, "gross"));
});

// ── 8d: TDS override ──
// Computed TDS = 7,345 (same as 8a). Override to 5,000.

describe("8d: TDS override — computed 7,345 → overridden to 5,000", () => {
  const tdsOverride: PayrollAdjustmentInput[] = [
    { id: "ovr1", type: "TDS_OVERRIDE", label: "TDS Override", amount: D(5000), isTaxable: false, isPfApplicable: false, isEsiApplicable: false },
  ];

  const result = computePayroll(makeInput({
    ytdEarnings: D(960000),
    ytdTdsDeducted: D(58760),
    monthsRemainingInFy: 4,
    adjustments: tdsOverride,
  }));

  test("payslip TDS = 5,000 (overridden)", () => {
    assertDecEq(findComponent(result, STATUTORY_COMPONENT_NAMES.TDS)!.amount, 5000, "TDS override");
  });
  test("computedTds = 7,345 (reference)", () => {
    assertDecEq(result.computedTds, 7345, "computed TDS");
  });
});

// ── 8d-next: Next month TDS self-corrects ──
// After override in Dec: ytdTdsDeducted = 58,760 + 5,000 = 63,760.
// Jan: remaining = 3. Annual tax = 88,140. Remaining = 88,140 − 63,760 = 24,380.
// Monthly = 24,380 / 3 = 8,127 (rounded).

describe("8d-next: Month after TDS override — TDS self-corrects", () => {
  const result = computePayroll(makeInput({
    ytdEarnings: D(960000 + 120000),
    ytdTdsDeducted: D(58760 + 5000),
    monthsRemainingInFy: 3,
    period: { month: 1, year: 2027, daysInMonth: 31 },
    paidDays: 31,
  }));

  test("TDS = 8,127 (self-corrects)", () => {
    assertDecEq(findComponent(result, STATUTORY_COMPONENT_NAMES.TDS)!.amount, 8127, "TDS next month");
  });
});

// ── 8e: One-time bonus ₹50,000 (taxable, not PF-applicable) ──

describe("8e: One-time bonus ₹50,000 — raises gross and TDS, PF unchanged", () => {
  const bonus: PayrollAdjustmentInput[] = [
    { id: "bonus1", type: "ONE_TIME_EARNING", label: "Performance Bonus", amount: D(50000), isTaxable: true, isPfApplicable: false, isEsiApplicable: false },
  ];

  const withBonus = computePayroll(makeInput({
    ytdEarnings: D(960000),
    ytdTdsDeducted: D(58760),
    monthsRemainingInFy: 4,
    adjustments: bonus,
  }));

  const withoutBonus = computePayroll(makeInput({
    ytdEarnings: D(960000),
    ytdTdsDeducted: D(58760),
    monthsRemainingInFy: 4,
  }));

  test("gross = 1,70,000 (1,20,000 + 50,000)", () => assertDecEq(withBonus.grossEarnings, 170000, "gross"));
  test("PF unchanged (not PF-applicable)", () => {
    assertDecEq(
      findComponent(withBonus, STATUTORY_COMPONENT_NAMES.EMPLOYEE_PF)!.amount,
      findComponent(withoutBonus, STATUTORY_COMPONENT_NAMES.EMPLOYEE_PF)!.amount.toFixed(2),
      "PF",
    );
  });
  test("TDS increases with bonus", () => {
    const tdsWith = findComponent(withBonus, STATUTORY_COMPONENT_NAMES.TDS)!.amount;
    const tdsWithout = findComponent(withoutBonus, STATUTORY_COMPONENT_NAMES.TDS)!.amount;
    assert.ok(tdsWith.gt(tdsWithout), "TDS with bonus should be higher");
  });
});

// ── 8f: Reprocessing keeps exactly one copy of each adjustment ──
// This is a service-layer test (the engine is stateless). We verify that the
// engine produces the same output when called twice with the same adjustments.

describe("8f: Reprocessing idempotency — same adjustments = same output", () => {
  const adj: PayrollAdjustmentInput[] = [
    { id: "bonus1", type: "ONE_TIME_EARNING", label: "Bonus", amount: D(10000), isTaxable: true, isPfApplicable: false, isEsiApplicable: false },
  ];

  const run1 = computePayroll(makeInput({ adjustments: adj }));
  const run2 = computePayroll(makeInput({ adjustments: adj }));

  test("gross is identical", () => assertDecEq(run1.grossEarnings, run2.grossEarnings.toFixed(2), "gross"));
  test("netPay is identical", () => assertDecEq(run1.netPay, run2.netPay.toFixed(2), "net"));
  test("component count is identical", () => assert.equal(run1.components.length, run2.components.length));
});

// ── 8g: Adjustments rejected on APPROVED runs ──
// This is a service-layer constraint. The engine doesn't enforce it. We just
// verify the engine doesn't have anything that blocks adjustments from being
// processed (it's the service that checks run status).

describe("8g: Engine processes adjustments regardless of run status (service enforces)", () => {
  const adj: PayrollAdjustmentInput[] = [
    { id: "ded1", type: "ONE_TIME_DEDUCTION", label: "Recovery", amount: D(2000), isTaxable: false, isPfApplicable: false, isEsiApplicable: false },
  ];

  const result = computePayroll(makeInput({ adjustments: adj }));

  test("deduction appears in components", () => {
    const recovery = result.components.find((c) => c.name === "Recovery");
    assert.ok(recovery);
    assertDecEq(recovery!.amount, 2000, "recovery amount");
  });
  test("net is reduced by deduction", () => {
    const noAdj = computePayroll(makeInput());
    assert.ok(result.netPay.lt(noAdj.netPay), "net with deduction should be less");
  });
});

// ── 8e-projection: Bonus is NOT projected over remaining months ──

describe("8e-projection: One-time bonus not multiplied by remaining months in TDS", () => {
  // With a 50k bonus in a month where gross = 120k:
  // Wrong projection would be: ytd + (120k + 50k) × 4 = ytd + 680k
  // Correct: ytd + (120k × 4) + 50k = ytd + 530k
  // The difference should be 50k × 3 = 150k in projected annual.

  const bonusAdj: PayrollAdjustmentInput[] = [
    { id: "b1", type: "ONE_TIME_EARNING", label: "Bonus", amount: D(50000), isTaxable: true, isPfApplicable: false, isEsiApplicable: false },
  ];

  const withBonus4Months = computePayroll(makeInput({
    ytdEarnings: D(960000),
    ytdTdsDeducted: D(58760),
    monthsRemainingInFy: 4,
    adjustments: bonusAdj,
  }));

  // If the bonus were projected, TDS would be much higher. We verify by computing
  // what the annual tax would be with 50k × 4 extra vs 50k × 1 extra.
  // Projected annual with correct logic: 960000 + 120000 × 4 + 50000 = 1490000
  // Taxable = 1490000 − 75000 = 1415000
  // Tax: 400k@0 + 400k@5% + 400k@10% + 215k@15% = 0 + 20000 + 40000 + 32250 = 92250 + cess 3690 = 95940
  // Remaining = 95940 − 58760 = 37180. Monthly = 37180 / 4 = 9295.

  test("TDS = 9,295 (bonus not multiplied)", () => {
    assertDecEq(findComponent(withBonus4Months, STATUTORY_COMPONENT_NAMES.TDS)!.amount, 9295, "TDS with correct bonus projection");
  });
});
