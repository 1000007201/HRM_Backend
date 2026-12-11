import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { computePayroll, type PayrollInput, type EmployeeStatutoryOverrides, STATUTORY_COMPONENT_NAMES } from "./engine.js";
import { computeAnnualTax, computeSlabTax, applyRebate } from "./taxSlabs.js";
import { computeProfessionalTax } from "./ptSlabs.js";
import { D, Decimal, ZERO } from "./rounding.js";
import type { PtSlabEntry, StatutoryRates, TaxRegimeConfig } from "./statutoryConfig.js";

// ── Helpers ──

const findComponent = (output: ReturnType<typeof computePayroll>, name: string) =>
  output.components.find((c) => c.name === name);

const assertDecEq = (actual: Decimal, expected: string | number, label: string) => {
  assert.equal(actual.toFixed(2), D(expected).toFixed(2), label);
};

// ── Statutory config fixtures (matching the seed in migration) ──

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

const MAHARASHTRA_PT: PtSlabEntry[] = [
  { minSalary: 0, maxSalary: 7500, amount: 0 },
  { minSalary: 7501, maxSalary: 10000, amount: 175, gender: "M" },
  { minSalary: 7501, maxSalary: 10000, amount: 0, gender: "F" },
  { minSalary: 10001, maxSalary: 25000, amount: 200, gender: "M", specialMonths: [{ month: 2, amount: 300 }] },
  { minSalary: 10001, maxSalary: 25000, amount: 0, gender: "F" },
  { minSalary: 25001, maxSalary: null, amount: 200, gender: "M", specialMonths: [{ month: 2, amount: 300 }] },
  { minSalary: 25001, maxSalary: null, amount: 200, gender: "F", specialMonths: [{ month: 2, amount: 300 }] },
];

// ── Base input factory ──

const makeInput = (overrides: Partial<PayrollInput> = {}): PayrollInput => ({
  employee: {
    id: "emp1",
    gender: "M",
    salaryComponents: [
      { componentId: "basic", code: "BASIC", name: "Basic Pay", componentType: "EARNING", monthlyAmount: D(10800), isPfApplicable: true },
      { componentId: "hra", code: "HRA", name: "HRA", componentType: "EARNING", monthlyAmount: D(7200), isPfApplicable: false },
    ],
  },
  period: { month: 6, year: 2026, daysInMonth: 30 },
  paidDays: 30,
  settings: { pfEnabled: true, pfCeiling: true, employeePfBase: "STATUTORY_CEILING" as const, employerPfBase: "STATUTORY_CEILING" as const, customCapAmount: null, esiEnabled: true, ptEnabled: true, ptState: "KARNATAKA" },
  statutoryRates: STATUTORY_RATES,
  ptSlabs: KARNATAKA_PT,
  taxDeclaration: null,
  ytdEarnings: ZERO,
  ytdTdsDeducted: ZERO,
  monthsRemainingInFy: 10,
  esiCoveredInPeriod: null,
  ...overrides,
});

// ── 9a: ₹18,000 gross, Karnataka, full month ──

describe("9a: ₹18,000 gross, Karnataka, basic 10,800, full month", () => {
  const result = computePayroll(makeInput());

  test("gross = 18,000", () => assertDecEq(result.grossEarnings, 18000, "gross"));
  test("paid days = 30", () => assert.equal(result.paidDays, 30));
  test("employee PF = 1,296", () => assertDecEq(findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYEE_PF)!.amount, 1296, "PF"));
  test("employer EPS = 900", () => assertDecEq(findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYER_EPS)!.amount, 900, "EPS"));
  test("employer EPF = 396", () => assertDecEq(findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYER_EPF)!.amount, 396, "EPF"));
  test("ESI employee = 135", () => assertDecEq(findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYEE_ESI)!.amount, 135, "ESI ee"));
  test("ESI employer = 585", () => assertDecEq(findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYER_ESI)!.amount, 585, "ESI er"));
  test("PT = 0 (below ₹25,000 threshold)", () => assert.equal(findComponent(result, STATUTORY_COMPONENT_NAMES.PROFESSIONAL_TAX), undefined));
  test("TDS = 0", () => assert.equal(findComponent(result, STATUTORY_COMPONENT_NAMES.TDS), undefined));
  test("net = 16,569", () => assertDecEq(result.netPay, 16569, "net"));
});

// ── 9b: Same, 3 LOP days of 30 ──

describe("9b: 3 LOP days of 30, gross 16,200", () => {
  const result = computePayroll(makeInput({ paidDays: 27 }));

  test("gross = 16,200", () => assertDecEq(result.grossEarnings, 16200, "gross"));
  test("employee PF = 1,166", () => assertDecEq(findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYEE_PF)!.amount, 1166, "PF"));
  test("ESI employee = 122 (rounded up)", () => assertDecEq(findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYEE_ESI)!.amount, 122, "ESI"));
  test("PT = 0", () => assert.equal(findComponent(result, STATUTORY_COMPONENT_NAMES.PROFESSIONAL_TAX), undefined));
  test("net = 14,912", () => assertDecEq(result.netPay, 14912, "net"));
});

// ── 9c: Joined on 16th (15 paid days of 30) ──

describe("9c: joined 16th, gross 9,000", () => {
  const result = computePayroll(makeInput({ paidDays: 15 }));

  test("gross = 9,000", () => assertDecEq(result.grossEarnings, 9000, "gross"));
  test("employee PF = 648", () => assertDecEq(findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYEE_PF)!.amount, 648, "PF"));
  test("ESI employee = 68 (rounded up)", () => assertDecEq(findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYEE_ESI)!.amount, 68, "ESI"));
  test("PT = 0", () => assert.equal(findComponent(result, STATUTORY_COMPONENT_NAMES.PROFESSIONAL_TAX), undefined));
  test("net = 8,284", () => assertDecEq(result.netPay, 8284, "net"));
});

// ── 9d: ₹80,000/month new regime, rebate zeroes TDS ──

describe("9d: ₹80,000/month from April, new regime, TDS = 0 via rebate", () => {
  const result = computePayroll(makeInput({
    employee: {
      id: "emp_d",
      gender: "M",
      salaryComponents: [
        { componentId: "basic", code: "BASIC", name: "Basic Pay", componentType: "EARNING", monthlyAmount: D(80000), isPfApplicable: true },
      ],
    },
    period: { month: 4, year: 2026, daysInMonth: 30 },
    paidDays: 30,
    settings: { pfEnabled: false, pfCeiling: false, employeePfBase: "STATUTORY_CEILING" as const, employerPfBase: "STATUTORY_CEILING" as const, customCapAmount: null, esiEnabled: false, ptEnabled: false, ptState: null },
    ptSlabs: null,
    ytdEarnings: ZERO,
    ytdTdsDeducted: ZERO,
    monthsRemainingInFy: 12,
  }));

  test("taxable 8,85,000 → slab tax 28,500 → rebate zeroes it", () => {
    // 80000*12 = 960000; 960000 - 75000 SD = 885000; slab tax = 20000+8500 = 28500
    // 885000 ≤ 1200000 → full rebate → TDS 0
    assert.equal(findComponent(result, STATUTORY_COMPONENT_NAMES.TDS), undefined);
  });
});

// ── 9e: Taxable ₹12,10,000 new regime, marginal relief ──

describe("9e: taxable ₹12,10,000 new regime, marginal relief → 10,400 annual", () => {
  const regime = STATUTORY_RATES.tds.regimes.NEW;

  test("slab tax = 61,500", () => {
    const slabTax = computeSlabTax(D(1210000), regime.slabs);
    assertDecEq(slabTax, 61500, "slab tax");
  });

  test("after rebate marginal relief = 10,000", () => {
    const slabTax = computeSlabTax(D(1210000), regime.slabs);
    const afterRebate = applyRebate(slabTax, D(1210000), regime.rebate);
    assertDecEq(afterRebate, 10000, "after rebate");
  });

  test("annual tax with cess = 10,400", () => {
    const annual = computeAnnualTax(D(1210000), regime, D("0.04"));
    assertDecEq(annual, 10400, "annual tax");
  });
});

// ── 9f: ₹1,20,000/month from April, new regime ──

describe("9f: ₹1,20,000/month from April, new regime, annual tax 88,140, TDS 7,345/month", () => {
  test("annual tax = 88,140", () => {
    // 120000*12 = 1440000; taxable = 1440000 - 75000 = 1365000
    // slab: 0 + 20000 + 40000 + 24750 = 84750
    // rebate: 1365000 > 1200000, min(84750, 165000) = 84750 → no reduction
    // surcharge: 1365000 ≤ 5000000 → 0
    // cess: 84750 * 0.04 = 3390
    // total: 88140
    const regime = STATUTORY_RATES.tds.regimes.NEW;
    const annual = computeAnnualTax(D(1365000), regime, D("0.04"));
    assertDecEq(annual, 88140, "annual tax");
  });

  test("monthly TDS = 7,345 (88140 / 12 rounded)", () => {
    const result = computePayroll(makeInput({
      employee: {
        id: "emp_f",
        gender: "M",
        salaryComponents: [
          { componentId: "basic", code: "BASIC", name: "Basic Pay", componentType: "EARNING", monthlyAmount: D(120000), isPfApplicable: true },
        ],
      },
      period: { month: 4, year: 2026, daysInMonth: 30 },
      paidDays: 30,
      settings: { pfEnabled: false, pfCeiling: false, employeePfBase: "STATUTORY_CEILING" as const, employerPfBase: "STATUTORY_CEILING" as const, customCapAmount: null, esiEnabled: false, ptEnabled: false, ptState: null },
      ptSlabs: null,
      ytdEarnings: ZERO,
      ytdTdsDeducted: ZERO,
      monthsRemainingInFy: 12,
    }));
    const tds = findComponent(result, STATUTORY_COMPONENT_NAMES.TDS);
    assert.ok(tds, "TDS component should exist");
    assertDecEq(tds.amount, 7345, "monthly TDS");
  });
});

// ── 9g: Karnataka PT, February vs March ──

describe("9g: Karnataka PT ₹30,000 gross", () => {
  test("February → PT 300", () => {
    const pt = computeProfessionalTax(KARNATAKA_PT, D(30000), 2, "M");
    assert.ok(pt !== null);
    assertDecEq(pt, 300, "PT Feb");
  });

  test("March → PT 200", () => {
    const pt = computeProfessionalTax(KARNATAKA_PT, D(30000), 3, "M");
    assert.ok(pt !== null);
    assertDecEq(pt, 200, "PT Mar");
  });
});

// ── 9h: Maharashtra PT, gender difference ──

describe("9h: Maharashtra PT ₹20,000 gross", () => {
  test("woman → PT 0", () => {
    const pt = computeProfessionalTax(MAHARASHTRA_PT, D(20000), 6, "F");
    assert.ok(pt !== null);
    assertDecEq(pt, 0, "PT woman");
  });

  test("man → PT 200", () => {
    const pt = computeProfessionalTax(MAHARASHTRA_PT, D(20000), 6, "M");
    assert.ok(pt !== null);
    assertDecEq(pt, 200, "PT man");
  });
});

// ── 9i: Decimal reconciliation (repeating decimals) ──

describe("9i: decimal reconciliation — gross minus deductions equals net", () => {
  // 7 paid days of 30 with ₹10,800 basic + ₹7,200 HRA
  // → proration 7/30 = repeating decimal
  const result = computePayroll(makeInput({ paidDays: 7 }));

  test("gross − deductions = net (exact)", () => {
    const computedNet = result.grossEarnings.minus(result.totalDeductions);
    assert.ok(computedNet.eq(result.netPay), `${result.grossEarnings} - ${result.totalDeductions} should = ${result.netPay}, got ${computedNet}`);
  });

  test("sum of earning lines = gross", () => {
    const earningSum = result.components
      .filter((c) => c.componentType === "EARNING")
      .reduce((s, c) => s.plus(c.amount), ZERO);
    assert.ok(earningSum.eq(result.grossEarnings), `earning lines sum ${earningSum} ≠ gross ${result.grossEarnings}`);
  });

  test("sum of deduction lines = totalDeductions", () => {
    const dedSum = result.components
      .filter((c) => c.componentType === "EMPLOYEE_DEDUCTION")
      .reduce((s, c) => s.plus(c.amount), ZERO);
    assert.ok(dedSum.eq(result.totalDeductions), `deduction lines sum ${dedSum} ≠ total ${result.totalDeductions}`);
  });
});

// ── 9j: LEAVE_ONLY with no attendance → full salary ──

describe("9j: full month, full paidDays → full salary (simulates LEAVE_ONLY with no attendance)", () => {
  const result = computePayroll(makeInput({ paidDays: 30 }));

  test("gross equals sum of full monthly components", () => {
    // 10800 + 7200 = 18000
    assertDecEq(result.grossEarnings, 18000, "gross");
  });

  test("paid days = daysInMonth", () => {
    assert.equal(result.paidDays, 30);
  });

  test("no warnings", () => {
    assert.equal(result.warnings.length, 0);
  });
});

// ── 9k: Per-employee PF disabled override ──

const noOverrides: EmployeeStatutoryOverrides = {
  pfApplicable: null, pfOnActualWages: null,
  employeePfBaseOverride: null, employerPfBaseOverride: null, customCapOverride: null,
  epsEligible: null,
  esiApplicable: null, esiMode: "AUTO", isPersonWithDisability: false,
  ptApplicable: null,
  vpfType: "NONE", vpfValue: null,
};

describe("9k: employee override — PF disabled while org has PF enabled", () => {
  const result = computePayroll(makeInput({
    employeeOverrides: { ...noOverrides, pfApplicable: false },
  }));

  test("no PF component", () => assert.equal(findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYEE_PF), undefined));
  test("no EPF component", () => assert.equal(findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYER_EPF), undefined));
  test("ESI still present", () => assert.ok(findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYEE_ESI)));
  test("net = gross - ESI = 18000 - 135 = 17865", () => assertDecEq(result.netPay, 17865, "net"));
});

// ── 9l: pfOnActualWages — no ceiling ──

describe("9l: pfOnActualWages removes ceiling, basic 25000", () => {
  const result = computePayroll(makeInput({
    employee: {
      id: "emp1", gender: "M",
      salaryComponents: [
        { componentId: "basic", code: "BASIC", name: "Basic Pay", componentType: "EARNING", monthlyAmount: D(25000), isPfApplicable: true },
      ],
    },
    settings: { pfEnabled: true, pfCeiling: true, employeePfBase: "STATUTORY_CEILING" as const, employerPfBase: "STATUTORY_CEILING" as const, customCapAmount: null, esiEnabled: false, ptEnabled: false, ptState: "KARNATAKA" },
    employeeOverrides: { ...noOverrides, pfOnActualWages: true },
  }));

  // Without ceiling: PF base = 25000 (not capped at 15000)
  test("employee PF = 12% of 25000 = 3000", () => assertDecEq(findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYEE_PF)!.amount, 3000, "PF"));
});

// ── 9m: epsEligible false — full employer PF to EPF, no EPS ──

describe("9m: epsEligible false — no EPS split", () => {
  const result = computePayroll(makeInput({
    settings: { pfEnabled: true, pfCeiling: true, employeePfBase: "STATUTORY_CEILING" as const, employerPfBase: "STATUTORY_CEILING" as const, customCapAmount: null, esiEnabled: false, ptEnabled: false, ptState: "KARNATAKA" },
    employeeOverrides: { ...noOverrides, epsEligible: false },
  }));

  test("no EPS component", () => assert.equal(findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYER_EPS), undefined));
  test("employer EPF = full 12% of 10800 = 1296", () => assertDecEq(findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYER_EPF)!.amount, 1296, "EPF"));
});

// ── 9n: VPF percent ──

describe("9n: VPF at 5% of basic", () => {
  const result = computePayroll(makeInput({
    settings: { pfEnabled: true, pfCeiling: true, employeePfBase: "STATUTORY_CEILING" as const, employerPfBase: "STATUTORY_CEILING" as const, customCapAmount: null, esiEnabled: false, ptEnabled: false, ptState: "KARNATAKA" },
    employeeOverrides: { ...noOverrides, vpfType: "PERCENT", vpfValue: D(5) },
  }));

  // VPF = roundPf(10800 * 5/100) = 540
  test("VPF = 540", () => assertDecEq(findComponent(result, STATUTORY_COMPONENT_NAMES.VPF)!.amount, 540, "VPF"));
  test("net includes VPF deduction", () => {
    const pf = findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYEE_PF)!.amount;
    const vpf = findComponent(result, STATUTORY_COMPONENT_NAMES.VPF)!.amount;
    assertDecEq(result.netPay, D(18000).minus(pf).minus(vpf).toFixed(2), "net");
  });
});

// ── 9o: VPF fixed amount ──

describe("9o: VPF fixed ₹1000", () => {
  const result = computePayroll(makeInput({
    settings: { pfEnabled: true, pfCeiling: true, employeePfBase: "STATUTORY_CEILING" as const, employerPfBase: "STATUTORY_CEILING" as const, customCapAmount: null, esiEnabled: false, ptEnabled: false, ptState: "KARNATAKA" },
    employeeOverrides: { ...noOverrides, vpfType: "AMOUNT", vpfValue: D(1000) },
  }));

  test("VPF = 1000", () => assertDecEq(findComponent(result, STATUTORY_COMPONENT_NAMES.VPF)!.amount, 1000, "VPF"));
});

// ── 9p: VPF NONE produces no VPF component ──

describe("9p: VPF NONE — no VPF component", () => {
  const result = computePayroll(makeInput({
    settings: { pfEnabled: true, pfCeiling: true, employeePfBase: "STATUTORY_CEILING" as const, employerPfBase: "STATUTORY_CEILING" as const, customCapAmount: null, esiEnabled: false, ptEnabled: false, ptState: "KARNATAKA" },
    employeeOverrides: noOverrides,
  }));

  test("no VPF component", () => assert.equal(findComponent(result, STATUTORY_COMPONENT_NAMES.VPF), undefined));
});

// ── 9q: VPF not computed when PF is disabled ──

describe("9q: VPF ignored when PF is off (even if vpfType set)", () => {
  const result = computePayroll(makeInput({
    settings: { pfEnabled: false, pfCeiling: true, employeePfBase: "STATUTORY_CEILING" as const, employerPfBase: "STATUTORY_CEILING" as const, customCapAmount: null, esiEnabled: false, ptEnabled: false, ptState: "KARNATAKA" },
    employeeOverrides: { ...noOverrides, vpfType: "PERCENT", vpfValue: D(10) },
  }));

  test("no VPF component", () => assert.equal(findComponent(result, STATUTORY_COMPONENT_NAMES.VPF), undefined));
  test("no PF component", () => assert.equal(findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYEE_PF), undefined));
});
