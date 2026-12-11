import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { computePayroll, type PayrollInput, type EmployeeStatutoryOverrides, type PfBaseType, STATUTORY_COMPONENT_NAMES } from "./engine.js";
import { D, Decimal, ZERO } from "./rounding.js";
import type { PtSlabEntry, StatutoryRates } from "./statutoryConfig.js";

// ── Helpers ──

const findComponent = (output: ReturnType<typeof computePayroll>, name: string) =>
  output.components.find((c) => c.name === name);

const assertDecEq = (actual: Decimal, expected: string | number, label: string) => {
  assert.equal(actual.toFixed(2), D(expected).toFixed(2), label);
};

// ── Statutory config fixtures ──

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

const noOverrides: EmployeeStatutoryOverrides = {
  pfApplicable: null, pfOnActualWages: null,
  employeePfBaseOverride: null, employerPfBaseOverride: null, customCapOverride: null,
  epsEligible: null,
  esiApplicable: null, esiMode: "AUTO", isPersonWithDisability: false,
  ptApplicable: null,
  vpfType: "NONE", vpfValue: null,
};

const makeSettings = (overrides: Partial<PayrollInput["settings"]> = {}): PayrollInput["settings"] => ({
  pfEnabled: true,
  pfCeiling: true,
  employeePfBase: "STATUTORY_CEILING",
  employerPfBase: "STATUTORY_CEILING",
  customCapAmount: null,
  esiEnabled: false,
  ptEnabled: false,
  ptState: null,
  ...overrides,
});

const makeInput = (overrides: Partial<PayrollInput> = {}): PayrollInput => ({
  employee: {
    id: "emp1",
    gender: "M",
    salaryComponents: [
      { componentId: "basic", code: "BASIC", name: "Basic Pay", componentType: "EARNING", monthlyAmount: D(30000), isPfApplicable: true },
    ],
  },
  period: { month: 6, year: 2026, daysInMonth: 30 },
  paidDays: 30,
  settings: makeSettings(),
  statutoryRates: STATUTORY_RATES,
  ptSlabs: null,
  taxDeclaration: null,
  ytdEarnings: ZERO,
  ytdTdsDeducted: ZERO,
  monthsRemainingInFy: 10,
  esiCoveredInPeriod: null,
  ...overrides,
});

// ── 11a: Basic 30,000, both STATUTORY_CEILING ──
// PF wages = 30,000; EE base = min(30000, 15000) = 15,000; ER base = 15,000.
// EE PF = 12% × 15,000 = 1,800. ER PF = 12% × 15,000 = 1,800.
// EPS = 8.33% × min(30000, 15000) = 1,250. EPF ER = 1,800 - 1,250 = 550.

describe("11a: Basic 30,000, both STATUTORY_CEILING", () => {
  const result = computePayroll(makeInput());

  test("EE PF = 1,800", () => assertDecEq(findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYEE_PF)!.amount, 1800, "EE PF"));
  test("ER PF total (EPF + EPS) = 1,800", () => {
    const epf = findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYER_EPF)!.amount;
    const eps = findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYER_EPS)!.amount;
    assertDecEq(epf.plus(eps), 1800, "ER PF");
  });
  test("EPS = 1,250", () => assertDecEq(findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYER_EPS)!.amount, 1250, "EPS"));
  test("EPF ER = 550", () => assertDecEq(findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYER_EPF)!.amount, 550, "EPF ER"));
});

// ── 11b: Basic 30,000, employee ACTUAL, employer STATUTORY_CEILING ──
// EE base = 30,000 (actual). ER base = 15,000 (ceiling).
// EE PF = 12% × 30,000 = 3,600. ER PF = 12% × 15,000 = 1,800.
// EPS = 8.33% × min(30000, 15000) = 1,250. EPF ER = 1,800 - 1,250 = 550.

describe("11b: Basic 30,000, employee ACTUAL, employer STATUTORY_CEILING", () => {
  const result = computePayroll(makeInput({
    settings: makeSettings({ employeePfBase: "ACTUAL_WAGES", employerPfBase: "STATUTORY_CEILING" }),
  }));

  test("EE PF = 3,600", () => assertDecEq(findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYEE_PF)!.amount, 3600, "EE PF"));
  test("ER PF = 1,800", () => {
    const epf = findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYER_EPF)!.amount;
    const eps = findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYER_EPS)!.amount;
    assertDecEq(epf.plus(eps), 1800, "ER PF");
  });
  test("EPS = 1,250", () => assertDecEq(findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYER_EPS)!.amount, 1250, "EPS"));
  test("EPF ER = 550", () => assertDecEq(findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYER_EPF)!.amount, 550, "EPF ER"));
});

// ── 11c: Basic 30,000, both CUSTOM_CAP 21,000 ──
// EE base = min(30000, 21000) = 21,000. ER base = 21,000.
// EE PF = 12% × 21,000 = 2,520. ER PF = 12% × 21,000 = 2,520.
// EPS = 8.33% × min(30000, 15000) = 1,250. EPF ER = 2,520 - 1,250 = 1,270.

describe("11c: Basic 30,000, both CUSTOM_CAP 21,000", () => {
  const result = computePayroll(makeInput({
    settings: makeSettings({ employeePfBase: "CUSTOM_CAP", employerPfBase: "CUSTOM_CAP", customCapAmount: D(21000) }),
  }));

  test("EE PF = 2,520", () => assertDecEq(findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYEE_PF)!.amount, 2520, "EE PF"));
  test("ER PF = 2,520", () => {
    const epf = findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYER_EPF)!.amount;
    const eps = findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYER_EPS)!.amount;
    assertDecEq(epf.plus(eps), 2520, "ER PF");
  });
  test("EPS = 1,250", () => assertDecEq(findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYER_EPS)!.amount, 1250, "EPS"));
  test("EPF ER = 1,270", () => assertDecEq(findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYER_EPF)!.amount, 1270, "EPF ER"));
});

// ── 11d: Basic 10,800, ACTUAL_WAGES ──
// PF wages = 10,800. EE base = 10,800 (actual, below ceiling anyway).
// EE PF = 12% × 10,800 = 1,296. ER PF = 1,296.
// EPS = 8.33% × 10,800 = 900 (rounded). EPF ER = 1,296 - 900 = 396.

describe("11d: Basic 10,800, ACTUAL_WAGES", () => {
  const result = computePayroll(makeInput({
    employee: {
      id: "emp1", gender: "M",
      salaryComponents: [
        { componentId: "basic", code: "BASIC", name: "Basic Pay", componentType: "EARNING", monthlyAmount: D(10800), isPfApplicable: true },
      ],
    },
    settings: makeSettings({ employeePfBase: "ACTUAL_WAGES", employerPfBase: "ACTUAL_WAGES" }),
  }));

  test("EE PF = 1,296", () => assertDecEq(findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYEE_PF)!.amount, 1296, "EE PF"));
  test("ER PF = 1,296", () => {
    const epf = findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYER_EPF)!.amount;
    const eps = findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYER_EPS)!.amount;
    assertDecEq(epf.plus(eps), 1296, "ER PF");
  });
  test("EPS = 900", () => assertDecEq(findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYER_EPS)!.amount, 900, "EPS"));
  test("EPF ER = 396", () => assertDecEq(findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYER_EPF)!.amount, 396, "EPF ER"));
});

// ── 11e: Employee PF base override beats company default ──
// Company: STATUTORY_CEILING. Employee override: ACTUAL_WAGES.
// Basic 30,000. EE should get 3,600 (actual), not 1,800 (ceiling).

describe("11e: Employee PF base override beats company default", () => {
  const result = computePayroll(makeInput({
    settings: makeSettings({ employeePfBase: "STATUTORY_CEILING", employerPfBase: "STATUTORY_CEILING" }),
    employeeOverrides: { ...noOverrides, employeePfBaseOverride: "ACTUAL_WAGES" },
  }));

  test("EE PF = 3,600 (override to actual)", () => assertDecEq(findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYEE_PF)!.amount, 3600, "EE PF"));
  test("ER PF = 1,800 (still company default ceiling)", () => {
    const epf = findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYER_EPF)!.amount;
    const eps = findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYER_EPS)!.amount;
    assertDecEq(epf.plus(eps), 1800, "ER PF");
  });
});

// ── 11f: pfApplicable false → no PF/EPS/EDLI ──

describe("11f: pfApplicable false — no PF lines", () => {
  const result = computePayroll(makeInput({
    employeeOverrides: { ...noOverrides, pfApplicable: false },
  }));

  test("no Employee PF", () => assert.equal(findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYEE_PF), undefined));
  test("no Employer EPF", () => assert.equal(findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYER_EPF), undefined));
  test("no Employer EPS", () => assert.equal(findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYER_EPS), undefined));
  test("no EDLI", () => assert.equal(findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYER_EDLI), undefined));
});

// ── 11g: ESI contribution period — covered in April, gross rises in July, still deducted ──
// April: gross 20,000 ≤ 21,000 → ESI applies, esiCoveredInPeriod set to true.
// July: gross 23,000 > 21,000 but esiCoveredInPeriod=true → ESI still deducted.

describe("11g: ESI contribution period — covered, gross rises, still deducted through Sep", () => {
  // July scenario: gross 23,000, covered in period
  const julyResult = computePayroll(makeInput({
    employee: {
      id: "emp1", gender: "M",
      salaryComponents: [
        { componentId: "basic", code: "BASIC", name: "Basic Pay", componentType: "EARNING", monthlyAmount: D(23000), isPfApplicable: true },
      ],
    },
    settings: makeSettings({ pfEnabled: false, esiEnabled: true }),
    period: { month: 7, year: 2026, daysInMonth: 31 },
    paidDays: 31,
    esiCoveredInPeriod: true,
  }));

  test("ESI employee deducted in July (covered in period)", () => {
    const esi = findComponent(julyResult, STATUTORY_COMPONENT_NAMES.EMPLOYEE_ESI);
    assert.ok(esi, "ESI should be deducted");
    // 23000 × 0.0075 = 172.50 → 173 (rounded up)
    assertDecEq(esi!.amount, 173, "ESI ee");
  });

  // October scenario: new period, not covered yet, gross 23,000 > 21,000 → no ESI
  const octResult = computePayroll(makeInput({
    employee: {
      id: "emp1", gender: "M",
      salaryComponents: [
        { componentId: "basic", code: "BASIC", name: "Basic Pay", componentType: "EARNING", monthlyAmount: D(23000), isPfApplicable: true },
      ],
    },
    settings: makeSettings({ pfEnabled: false, esiEnabled: true }),
    period: { month: 10, year: 2026, daysInMonth: 31 },
    paidDays: 31,
    esiCoveredInPeriod: null,
  }));

  test("no ESI in October (new period, gross > ceiling)", () => {
    assert.equal(findComponent(octResult, STATUTORY_COMPONENT_NAMES.EMPLOYEE_ESI), undefined);
  });
});

// ── 11h: ESI EXEMPT → no ESI; person with disability at gross 24,000 → ESI applies ──

describe("11h: ESI EXEMPT vs person with disability", () => {
  // EXEMPT
  const exemptResult = computePayroll(makeInput({
    employee: {
      id: "emp1", gender: "M",
      salaryComponents: [
        { componentId: "basic", code: "BASIC", name: "Basic Pay", componentType: "EARNING", monthlyAmount: D(18000), isPfApplicable: true },
      ],
    },
    settings: makeSettings({ pfEnabled: false, esiEnabled: true }),
    employeeOverrides: { ...noOverrides, esiMode: "EXEMPT" },
  }));

  test("EXEMPT → no ESI", () => {
    assert.equal(findComponent(exemptResult, STATUTORY_COMPONENT_NAMES.EMPLOYEE_ESI), undefined);
  });

  // Person with disability: gross 24,000 > 21,000 normal ceiling, but ≤ 25,000 disability ceiling
  const disabilityResult = computePayroll(makeInput({
    employee: {
      id: "emp1", gender: "M",
      salaryComponents: [
        { componentId: "basic", code: "BASIC", name: "Basic Pay", componentType: "EARNING", monthlyAmount: D(24000), isPfApplicable: true },
      ],
    },
    settings: makeSettings({ pfEnabled: false, esiEnabled: true }),
    employeeOverrides: { ...noOverrides, isPersonWithDisability: true },
  }));

  test("person with disability at gross 24,000 → ESI applies", () => {
    const esi = findComponent(disabilityResult, STATUTORY_COMPONENT_NAMES.EMPLOYEE_ESI);
    assert.ok(esi, "ESI should apply with disability ceiling");
    // 24000 × 0.0075 = 180
    assertDecEq(esi!.amount, 180, "ESI ee");
  });
});

// ── 11i: customCapAmount below 15,000 is rejected (validation) ──
// This is a route-level validation, not engine-level. The engine trusts its inputs.
// We test that the engine works correctly when customCap is at the boundary.

describe("11i: customCap at exactly 15,000 (boundary)", () => {
  const result = computePayroll(makeInput({
    settings: makeSettings({ employeePfBase: "CUSTOM_CAP", employerPfBase: "CUSTOM_CAP", customCapAmount: D(15000) }),
  }));

  // Same as STATUTORY_CEILING since cap equals ceiling.
  test("EE PF = 1,800", () => assertDecEq(findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYEE_PF)!.amount, 1800, "EE PF"));
  test("ER PF = 1,800", () => {
    const epf = findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYER_EPF)!.amount;
    const eps = findComponent(result, STATUTORY_COMPONENT_NAMES.EMPLOYER_EPS)!.amount;
    assertDecEq(epf.plus(eps), 1800, "ER PF");
  });
});
