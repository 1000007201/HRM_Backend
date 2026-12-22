import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { computeCtcBreakdown, type CtcBreakdownInput, type CtcComponentInput } from "./salaryComputation.js";
import { validateLines, type StructureLine } from "./salaryStructures.service.js";

const STATUTORY_DEFAULTS = {
  pfEmployerRate: 0.12,
  pfWageCeiling: 15000,
  edliRate: 0.005,
  edliCeiling: 15000,
  adminChargeRate: 0,
  esiEmployerRate: 0.0325,
  esiGrossCeiling: 21000,
};

const CTC_INCLUSIONS_DEFAULT = {
  employerPf: true,
  employerEsi: false,
  gratuity: true,
  edli: false,
  adminCharge: false,
};

const makeInput = (overrides?: Partial<CtcBreakdownInput>): CtcBreakdownInput => ({
  annualCtc: 1200000,
  components: [],
  statutory: STATUTORY_DEFAULTS,
  ctcInclusions: CTC_INCLUSIONS_DEFAULT,
  pfBase: "STATUTORY_CEILING",
  pfApplicable: true,
  esiApplicable: false,
  ...overrides,
});

// Test case from the spec:
// CTC 12,00,000; Basic 50% of CTC; Special fixed 19,200; Gratuity 4.81% of Basic
// PF statutory ceiling → employer PF 21,600; gratuity 28,860; balance 5,30,340;
// gross 11,49,540; monthly gross 95,795
describe("CTC breakdown: spec test case (CTC 12L, statutory ceiling)", () => {
  const components: CtcComponentInput[] = [
    { id: "basic", sequence: 1, calcType: "PERCENTAGE", percentage: 50, baseComponentId: null, componentType: "EARNING", isPfApplicable: true, name: "Basic Pay", code: "BASIC" },
    { id: "special", sequence: 2, calcType: "FIXED", fixedAmount: 19200, componentType: "EARNING", isPfApplicable: false, name: "Special Allowance", code: "SPECIAL" },
    { id: "balance", sequence: 3, calcType: "BALANCE", componentType: "EARNING", isPfApplicable: false, name: "Other Allowance", code: "OTHER" },
    { id: "gratuity", sequence: 4, calcType: "PERCENTAGE", percentage: 4.81, baseComponentId: "basic", componentType: "EMPLOYER_CONTRIBUTION", isPfApplicable: false, name: "Gratuity", code: "GRATUITY" },
  ];

  const result = computeCtcBreakdown(makeInput({ components }));

  test("Basic = 50% of CTC = 600000", () => {
    const basic = result.earnings.find((e) => e.code === "BASIC");
    assert.equal(basic?.annualAmount, 600000);
  });

  test("Special = 19200 (fixed)", () => {
    const special = result.earnings.find((e) => e.code === "SPECIAL");
    assert.equal(special?.annualAmount, 19200);
  });

  test("Gratuity = 4.81% of Basic = 28860", () => {
    const gratuity = result.employerContributions.find((c) => c.name === "Gratuity");
    assert.equal(gratuity?.annualAmount, 28860);
  });

  test("Employer PF = 15000 × 0.12 × 12 = 21600", () => {
    const pf = result.employerContributions.find((c) => c.name === "Employer PF");
    assert.equal(pf?.annualAmount, 21600);
  });

  test("Balance = 530340", () => {
    const balance = result.earnings.find((e) => e.code === "OTHER");
    assert.equal(balance?.annualAmount, 530340);
  });

  test("Gross = 1149540", () => {
    assert.equal(result.grossAnnual, 1149540);
  });

  test("Monthly gross = 95795", () => {
    assert.equal(result.grossMonthly, 95795);
  });

  test("CTC identity: gross + employer = CTC", () => {
    assert.equal(result.grossAnnual + result.employerTotal, result.ctc);
  });
});

// Actual-wages PF variant: PF on full PF-applicable wages, no ceiling.
describe("CTC breakdown: actual-wages PF variant", () => {
  const components: CtcComponentInput[] = [
    { id: "basic", sequence: 1, calcType: "PERCENTAGE", percentage: 50, baseComponentId: null, componentType: "EARNING", isPfApplicable: true, name: "Basic Pay", code: "BASIC" },
    { id: "balance", sequence: 2, calcType: "BALANCE", componentType: "EARNING", isPfApplicable: true, name: "Special Allowance", code: "SPECIAL" },
    { id: "gratuity", sequence: 3, calcType: "PERCENTAGE", percentage: 4.81, baseComponentId: "basic", componentType: "EMPLOYER_CONTRIBUTION", isPfApplicable: false, name: "Gratuity", code: "GRATUITY" },
  ];

  const result = computeCtcBreakdown(makeInput({
    components,
    pfBase: "ACTUAL_WAGES",
  }));

  test("employer PF > 21600 (above statutory ceiling since actual wages)", () => {
    const pf = result.employerContributions.find((c) => c.name === "Employer PF");
    assert.ok(pf && pf.annualAmount > 21600, `Expected PF > 21600, got ${pf?.annualAmount}`);
  });

  test("CTC identity holds", () => {
    assert.equal(result.grossAnnual + result.employerTotal, result.ctc);
  });

  test("balance is PF-applicable so PF depends on it (iterative)", () => {
    // With actual wages and balance PF-applicable, PF = (basic + balance) × 0.12
    // balance = CTC - basic - gratuity - PF
    // This is the circular case that requires iteration.
    const pf = result.employerContributions.find((c) => c.name === "Employer PF");
    const basic = result.earnings.find((e) => e.code === "BASIC");
    const bal = result.earnings.find((e) => e.code === "SPECIAL");
    assert.ok(pf && basic && bal);
    // Verify: PF ≈ (basic + balance) × 0.12 / 12 × 12 (monthly rounding)
    const expectedMonthlyPfBase = (basic.annualAmount + bal.annualAmount) / 12;
    const expectedMonthlyPf = Math.round(expectedMonthlyPfBase * 0.12);
    assert.equal(pf.annualAmount, expectedMonthlyPf * 12);
  });
});

// Negative balance: components exceed CTC.
describe("CTC breakdown: negative balance error", () => {
  const components: CtcComponentInput[] = [
    { id: "basic", sequence: 1, calcType: "FIXED", fixedAmount: 800000, componentType: "EARNING", isPfApplicable: true, name: "Basic Pay", code: "BASIC" },
    { id: "hra", sequence: 2, calcType: "FIXED", fixedAmount: 500000, componentType: "EARNING", isPfApplicable: false, name: "HRA", code: "HRA" },
    { id: "balance", sequence: 3, calcType: "BALANCE", componentType: "EARNING", isPfApplicable: false, name: "Balance", code: "BALANCE" },
  ];

  const result = computeCtcBreakdown(makeInput({ annualCtc: 1000000, components }));

  test("returns warning about exceeding CTC", () => {
    assert.ok(result.warnings.length > 0);
    assert.ok(result.warnings[0]!.includes("exceed CTC"));
  });

  test("returns empty earnings (invalid structure)", () => {
    assert.equal(result.earnings.length, 0);
  });
});

// No employer PF included in CTC.
describe("CTC breakdown: employer PF excluded from CTC", () => {
  const components: CtcComponentInput[] = [
    { id: "basic", sequence: 1, calcType: "PERCENTAGE", percentage: 50, baseComponentId: null, componentType: "EARNING", isPfApplicable: true, name: "Basic Pay", code: "BASIC" },
    { id: "balance", sequence: 2, calcType: "BALANCE", componentType: "EARNING", isPfApplicable: false, name: "Balance", code: "BALANCE" },
  ];

  const result = computeCtcBreakdown(makeInput({
    components,
    ctcInclusions: { ...CTC_INCLUSIONS_DEFAULT, employerPf: false, gratuity: false },
  }));

  test("gross = CTC when no employer contributions included", () => {
    assert.equal(result.grossAnnual, 1200000);
  });

  test("no employer contributions in result", () => {
    assert.equal(result.employerContributions.length, 0);
  });

  test("balance = CTC - basic = 600000", () => {
    const bal = result.earnings.find((e) => e.code === "BALANCE");
    assert.equal(bal?.annualAmount, 600000);
  });
});

// PF disabled for employee.
describe("CTC breakdown: PF disabled", () => {
  const components: CtcComponentInput[] = [
    { id: "basic", sequence: 1, calcType: "FIXED", fixedAmount: 600000, componentType: "EARNING", isPfApplicable: true, name: "Basic", code: "BASIC" },
    { id: "balance", sequence: 2, calcType: "BALANCE", componentType: "EARNING", isPfApplicable: false, name: "Balance", code: "BALANCE" },
  ];

  const result = computeCtcBreakdown(makeInput({ components, pfApplicable: false }));

  test("no PF employer contribution", () => {
    const pf = result.employerContributions.find((c) => c.name === "Employer PF");
    assert.equal(pf, undefined);
  });
});

// Legacy computeSalaryStructure still works.
describe("Legacy computeSalaryStructure backward compat", () => {
  test("resolves FIXED, PERCENTAGE, BALANCE same as before", async () => {
    const { computeSalaryStructure } = await import("./salaryComputation.js");
    const resolved = computeSalaryStructure(1000000, [
      { id: "basic", sequence: 1, calcType: "FIXED", fixedAmount: 600000 },
      { id: "hra", sequence: 2, calcType: "PERCENTAGE", percentage: 40, baseComponentId: "basic" },
      { id: "special", sequence: 3, calcType: "BALANCE" },
    ]);
    assert.equal(resolved.find((r) => r.componentId === "basic")?.annualAmount, 600000);
    assert.equal(resolved.find((r) => r.componentId === "hra")?.annualAmount, 240000);
    assert.equal(resolved.find((r) => r.componentId === "special")?.annualAmount, 160000);
  });
});

// Basic < minimum % warning.
describe("CTC breakdown: Basic below minimum % warning", () => {
  const components: CtcComponentInput[] = [
    { id: "basic", sequence: 1, calcType: "PERCENTAGE", percentage: 30, baseComponentId: null, componentType: "EARNING", isPfApplicable: true, name: "Basic Pay", code: "BASIC" },
    { id: "balance", sequence: 2, calcType: "BALANCE", componentType: "EARNING", isPfApplicable: false, name: "Balance", code: "BALANCE" },
  ];

  const result = computeCtcBreakdown(makeInput({
    components,
    minimumBasicPercent: 40,
    ctcInclusions: { ...CTC_INCLUSIONS_DEFAULT, employerPf: false, gratuity: false },
  }));

  test("warns about Basic below company minimum", () => {
    assert.ok(result.warnings.some((w) => w.includes("below the company minimum")));
  });
});

// PF base mode: CUSTOM_CAP at 25,000.
describe("CTC breakdown: CUSTOM_CAP PF base", () => {
  const components: CtcComponentInput[] = [
    { id: "basic", sequence: 1, calcType: "PERCENTAGE", percentage: 50, baseComponentId: null, componentType: "EARNING", isPfApplicable: true, name: "Basic Pay", code: "BASIC" },
    { id: "balance", sequence: 2, calcType: "BALANCE", componentType: "EARNING", isPfApplicable: false, name: "Balance", code: "BALANCE" },
    { id: "gratuity", sequence: 3, calcType: "PERCENTAGE", percentage: 4.81, baseComponentId: "basic", componentType: "EMPLOYER_CONTRIBUTION", isPfApplicable: false, name: "Gratuity", code: "GRATUITY" },
  ];

  const result = computeCtcBreakdown(makeInput({
    components,
    pfBase: "CUSTOM_CAP",
    customCapAmount: 25000,
  }));

  test("employer PF = min(50000, 25000) × 0.12 × 12 = 36000", () => {
    const pf = result.employerContributions.find((c) => c.name === "Employer PF");
    assert.equal(pf?.annualAmount, 36000);
  });

  test("CTC identity holds", () => {
    assert.equal(result.grossAnnual + result.employerTotal, result.ctc);
  });
});

// Verify all three PF base modes give different PF amounts for Basic 50k/month.
describe("CTC breakdown: PF base mode comparison (Basic 50k/month)", () => {
  const components: CtcComponentInput[] = [
    { id: "basic", sequence: 1, calcType: "PERCENTAGE", percentage: 50, baseComponentId: null, componentType: "EARNING", isPfApplicable: true, name: "Basic Pay", code: "BASIC" },
    { id: "special", sequence: 2, calcType: "FIXED", fixedAmount: 19200, componentType: "EARNING", isPfApplicable: false, name: "Special", code: "SPECIAL" },
    { id: "balance", sequence: 3, calcType: "BALANCE", componentType: "EARNING", isPfApplicable: false, name: "Balance", code: "BALANCE" },
    { id: "gratuity", sequence: 4, calcType: "PERCENTAGE", percentage: 4.81, baseComponentId: "basic", componentType: "EMPLOYER_CONTRIBUTION", isPfApplicable: false, name: "Gratuity", code: "GRATUITY" },
  ];

  const ceilingResult = computeCtcBreakdown(makeInput({ components, pfBase: "STATUTORY_CEILING" }));
  const actualResult = computeCtcBreakdown(makeInput({ components, pfBase: "ACTUAL_WAGES" }));
  const customResult = computeCtcBreakdown(makeInput({ components, pfBase: "CUSTOM_CAP", customCapAmount: 25000 }));

  test("statutory ceiling → PF 1,800/month (21,600/year)", () => {
    const pf = ceilingResult.employerContributions.find((c) => c.name === "Employer PF");
    assert.equal(pf?.annualAmount, 21600);
    assert.equal(pf?.monthlyAmount, 1800);
  });

  test("actual wages → PF 6,000/month (72,000/year)", () => {
    const pf = actualResult.employerContributions.find((c) => c.name === "Employer PF");
    assert.equal(pf?.annualAmount, 72000);
    assert.equal(pf?.monthlyAmount, 6000);
  });

  test("custom cap 25,000 → PF 3,000/month (36,000/year)", () => {
    const pf = customResult.employerContributions.find((c) => c.name === "Employer PF");
    assert.equal(pf?.annualAmount, 36000);
    assert.equal(pf?.monthlyAmount, 3000);
  });

  test("CTC identity holds for all three modes", () => {
    assert.equal(ceilingResult.grossAnnual + ceilingResult.employerTotal, ceilingResult.ctc);
    assert.equal(actualResult.grossAnnual + actualResult.employerTotal, actualResult.ctc);
    assert.equal(customResult.grossAnnual + customResult.employerTotal, customResult.ctc);
  });
});

// Preview and save use the same function — verify the computation is deterministic.
describe("CTC breakdown: deterministic (preview == save)", () => {
  const components: CtcComponentInput[] = [
    { id: "basic", sequence: 1, calcType: "PERCENTAGE", percentage: 50, baseComponentId: null, componentType: "EARNING", isPfApplicable: true, name: "Basic Pay", code: "BASIC" },
    { id: "special", sequence: 2, calcType: "FIXED", fixedAmount: 19200, componentType: "EARNING", isPfApplicable: false, name: "Special", code: "SPECIAL" },
    { id: "balance", sequence: 3, calcType: "BALANCE", componentType: "EARNING", isPfApplicable: false, name: "Balance", code: "BALANCE" },
    { id: "gratuity", sequence: 4, calcType: "PERCENTAGE", percentage: 4.81, baseComponentId: "basic", componentType: "EMPLOYER_CONTRIBUTION", isPfApplicable: false, name: "Gratuity", code: "GRATUITY" },
  ];

  const input = makeInput({ components });
  const run1 = computeCtcBreakdown(input);
  const run2 = computeCtcBreakdown(input);

  test("two runs produce identical earnings", () => {
    assert.deepStrictEqual(run1.earnings, run2.earnings);
  });

  test("two runs produce identical employer contributions", () => {
    assert.deepStrictEqual(run1.employerContributions, run2.employerContributions);
  });

  test("two runs produce identical totals", () => {
    assert.equal(run1.grossAnnual, run2.grossAnnual);
    assert.equal(run1.employerTotal, run2.employerTotal);
    assert.equal(run1.ctc, run2.ctc);
  });
});

// ── Per-employee line override tests ──

// Remove Special → balance absorbs its amount.
describe("CTC breakdown: remove component, balance absorbs", () => {
  const baseComponents: CtcComponentInput[] = [
    { id: "basic", sequence: 1, calcType: "PERCENTAGE", percentage: 50, baseComponentId: null, componentType: "EARNING", isPfApplicable: true, name: "Basic Pay", code: "BASIC" },
    { id: "special", sequence: 2, calcType: "FIXED", fixedAmount: 19200, componentType: "EARNING", isPfApplicable: false, name: "Special", code: "SPECIAL" },
    { id: "balance", sequence: 3, calcType: "BALANCE", componentType: "EARNING", isPfApplicable: false, name: "Other Allowance", code: "OTHER" },
    { id: "gratuity", sequence: 4, calcType: "PERCENTAGE", percentage: 4.81, baseComponentId: "basic", componentType: "EMPLOYER_CONTRIBUTION", isPfApplicable: false, name: "Gratuity", code: "GRATUITY" },
  ];

  const withSpecial = computeCtcBreakdown(makeInput({ components: baseComponents }));
  const withoutSpecial = computeCtcBreakdown(makeInput({
    components: baseComponents.filter((c) => c.id !== "special"),
  }));

  test("balance increases by exactly the removed Special's amount", () => {
    const balWith = withSpecial.earnings.find((e) => e.code === "OTHER")!.annualAmount;
    const balWithout = withoutSpecial.earnings.find((e) => e.code === "OTHER")!.annualAmount;
    assert.equal(balWithout - balWith, 19200);
  });

  test("CTC identity still holds after removal", () => {
    assert.equal(withoutSpecial.grossAnnual + withoutSpecial.employerTotal, withoutSpecial.ctc);
  });
});

// Override Basic to 45% → HRA (40% of Basic) and Gratuity (4.81% of Basic) recompute.
describe("CTC breakdown: override Basic 45%, HRA and Gratuity recompute", () => {
  const components: CtcComponentInput[] = [
    { id: "basic", sequence: 1, calcType: "PERCENTAGE", percentage: 45, baseComponentId: null, componentType: "EARNING", isPfApplicable: true, name: "Basic Pay", code: "BASIC" },
    { id: "hra", sequence: 2, calcType: "PERCENTAGE", percentage: 40, baseComponentId: "basic", componentType: "EARNING", isPfApplicable: false, name: "HRA", code: "HRA" },
    { id: "balance", sequence: 3, calcType: "BALANCE", componentType: "EARNING", isPfApplicable: false, name: "Balance", code: "BALANCE" },
    { id: "gratuity", sequence: 4, calcType: "PERCENTAGE", percentage: 4.81, baseComponentId: "basic", componentType: "EMPLOYER_CONTRIBUTION", isPfApplicable: false, name: "Gratuity", code: "GRATUITY" },
  ];

  const result = computeCtcBreakdown(makeInput({ components }));

  test("Basic = 45% of CTC = 540000", () => {
    assert.equal(result.earnings.find((e) => e.code === "BASIC")!.annualAmount, 540000);
  });

  test("HRA = 40% of Basic = 216000", () => {
    assert.equal(result.earnings.find((e) => e.code === "HRA")!.annualAmount, 216000);
  });

  test("Gratuity = 4.81% of Basic = 25974", () => {
    const gratuity = result.employerContributions.find((c) => c.name === "Gratuity")!;
    assert.equal(gratuity.annualAmount, 25974);
  });

  test("CTC identity holds", () => {
    assert.equal(result.grossAnnual + result.employerTotal, result.ctc);
  });
});

// ── validateLines tests ──

const makeComponentMap = (entries: Array<{ id: string; code: string; componentType: string; isActive: boolean }>) =>
  new Map(entries.map((e) => [e.id, e]));

describe("validateLines: two BALANCE lines → 422", () => {
  const componentMap = makeComponentMap([
    { id: "basic", code: "BASIC", componentType: "EARNING", isActive: true },
    { id: "bal1", code: "BAL1", componentType: "EARNING", isActive: true },
    { id: "bal2", code: "BAL2", componentType: "EARNING", isActive: true },
  ]);

  const lines: StructureLine[] = [
    { componentId: "basic", calcType: "PERCENT_OF_CTC", value: 50 },
    { componentId: "bal1", calcType: "BALANCE" },
    { componentId: "bal2", calcType: "BALANCE" },
  ];

  test("throws with 422 for two BALANCE lines", () => {
    assert.throws(
      () => validateLines(lines, componentMap, new Set()),
      (err: any) => err.statusCode === 422 && /exactly one/i.test(err.message),
    );
  });
});

describe("validateLines: inactive component not on previous structure → 422", () => {
  const componentMap = makeComponentMap([
    { id: "basic", code: "BASIC", componentType: "EARNING", isActive: true },
    { id: "balance", code: "BALANCE", componentType: "EARNING", isActive: true },
    { id: "retired", code: "RETIRED", componentType: "EARNING", isActive: false },
  ]);

  const lines: StructureLine[] = [
    { componentId: "basic", calcType: "PERCENT_OF_CTC", value: 50 },
    { componentId: "balance", calcType: "BALANCE" },
    { componentId: "retired", calcType: "FIXED", value: 10000 },
  ];

  test("throws for inactive component not on previous structure", () => {
    assert.throws(
      () => validateLines(lines, componentMap, new Set()),
      (err: any) => err.statusCode === 422 || (err.statusCode === 400 && /inactive/i.test(err.message)),
    );
  });

  test("allows inactive component that was on previous structure", () => {
    assert.doesNotThrow(() => validateLines(lines, componentMap, new Set(["retired"])));
  });
});

// Increment % calculation test.
describe("CTC breakdown: increment % correct", () => {
  const components: CtcComponentInput[] = [
    { id: "basic", sequence: 1, calcType: "PERCENTAGE", percentage: 50, baseComponentId: null, componentType: "EARNING", isPfApplicable: true, name: "Basic Pay", code: "BASIC" },
    { id: "balance", sequence: 2, calcType: "BALANCE", componentType: "EARNING", isPfApplicable: false, name: "Balance", code: "BALANCE" },
    { id: "gratuity", sequence: 3, calcType: "PERCENTAGE", percentage: 4.81, baseComponentId: "basic", componentType: "EMPLOYER_CONTRIBUTION", isPfApplicable: false, name: "Gratuity", code: "GRATUITY" },
  ];

  const oldCtc = 1000000;
  const newCtc = 1200000;
  const oldResult = computeCtcBreakdown(makeInput({ annualCtc: oldCtc, components }));
  const newResult = computeCtcBreakdown(makeInput({ annualCtc: newCtc, components }));

  test("increment % = (new - old) / old × 100 = 20%", () => {
    const incrementPct = ((newResult.ctc - oldResult.ctc) / oldResult.ctc) * 100;
    assert.equal(Math.round(incrementPct * 100) / 100, 20);
  });

  test("Basic increases proportionally", () => {
    const oldBasic = oldResult.earnings.find((e) => e.code === "BASIC")!.annualAmount;
    const newBasic = newResult.earnings.find((e) => e.code === "BASIC")!.annualAmount;
    assert.equal(Math.round(((newBasic - oldBasic) / oldBasic) * 100), 20);
  });
});
