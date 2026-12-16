import type { ComponentType, TaxRegime } from "../../generated/prisma/client.js";
import type { PtSlabEntry, StatutoryRates } from "./statutoryConfig.js";
import { computeProfessionalTax } from "./ptSlabs.js";
import { computeAnnualTax } from "./taxSlabs.js";
import { D, Decimal, dMax, dMin, round2, roundEsi, roundPf, roundPt, roundTds, ZERO } from "./rounding.js";

// Pure — no DB, no clock, no config reads. Called from payrollRuns.service.ts
// once per employee inside the process transaction.

export type PfBaseType = "STATUTORY_CEILING" | "ACTUAL_WAGES" | "CUSTOM_CAP";

export interface PayrollSalaryComponentInput {
  componentId: string;
  code: string;
  name: string;
  componentType: ComponentType;
  monthlyAmount: Decimal;
  isPfApplicable: boolean;
}

export interface PayrollTaxDeclarationInput {
  regime: TaxRegime;
  previousEmployerIncome: Decimal;
  previousEmployerTds: Decimal;
  section80C: Decimal;
  section80D: Decimal;
  hraExemption: Decimal;
  otherDeductions: Decimal;
}

export interface PayrollSettingsInput {
  pfEnabled: boolean;
  pfCeiling: boolean;
  employeePfBase: PfBaseType;
  employerPfBase: PfBaseType;
  customCapAmount: Decimal | null;
  esiEnabled: boolean;
  ptEnabled: boolean;
  ptState: string | null;
}

export interface EmployeeStatutoryOverrides {
  pfApplicable: boolean | null;
  pfOnActualWages: boolean | null;
  employeePfBaseOverride: PfBaseType | null;
  employerPfBaseOverride: PfBaseType | null;
  customCapOverride: Decimal | null;
  epsEligible: boolean | null;
  esiApplicable: boolean | null;
  esiMode: "AUTO" | "EXEMPT";
  isPersonWithDisability: boolean;
  ptApplicable: boolean | null;
  vpfType: "NONE" | "PERCENT" | "AMOUNT";
  vpfValue: Decimal | null;
}

export interface PayrollAdjustmentInput {
  id: string;
  type: "ONE_TIME_EARNING" | "ONE_TIME_DEDUCTION" | "ARREAR" | "TDS_OVERRIDE";
  label: string;
  amount: Decimal;
  isTaxable: boolean;
  isPfApplicable: boolean;
  isEsiApplicable: boolean;
}

export interface PayrollInput {
  employee: {
    id: string;
    gender: string | null;
    salaryComponents: PayrollSalaryComponentInput[];
  };
  period: { month: number; year: number; daysInMonth: number };
  paidDays: number;
  settings: PayrollSettingsInput;
  employeeOverrides?: EmployeeStatutoryOverrides | null;
  adjustments?: PayrollAdjustmentInput[];
  statutoryRates: StatutoryRates;
  ptSlabs: PtSlabEntry[] | null;
  taxDeclaration: PayrollTaxDeclarationInput | null;
  ytdEarnings: Decimal;
  ytdTdsDeducted: Decimal;
  monthsRemainingInFy: number;
  esiCoveredInPeriod: boolean | null;
}

export interface PayrollComponentOutput {
  componentId: string | null;
  name: string;
  componentType: ComponentType;
  amount: Decimal;
}

export interface PayrollWarning {
  employeeId: string;
  code: string;
  message: string;
}

export interface PfWageData {
  epfWages: Decimal;
  epsWages: Decimal;
  edliWages: Decimal;
  ncpDays: number;
  pfRateEmployee: Decimal;
  pfRateEmployer: Decimal;
  epsRate: Decimal;
}

export interface PayrollOutput {
  paidDays: number;
  components: PayrollComponentOutput[];
  grossEarnings: Decimal;
  totalDeductions: Decimal;
  netPay: Decimal;
  employerCost: Decimal;
  computedTds: Decimal;
  warnings: PayrollWarning[];
  pfWageData: PfWageData | null;
}

export const STATUTORY_COMPONENT_NAMES = {
  EMPLOYEE_PF: "Employee PF",
  EMPLOYER_EPF: "Employer EPF",
  EMPLOYER_EPS: "Employer EPS",
  EMPLOYER_EDLI: "Employer EDLI",
  EMPLOYER_PF_ADMIN: "PF Admin Charges",
  EMPLOYEE_ESI: "Employee ESI",
  EMPLOYER_ESI: "Employer ESI",
  PROFESSIONAL_TAX: "Professional Tax",
  VPF: "Voluntary PF",
  TDS: "TDS",
} as const;

export const computePayroll = (input: PayrollInput): PayrollOutput => {
  const { employee, period, paidDays, settings, employeeOverrides, adjustments, statutoryRates, ptSlabs, taxDeclaration, ytdEarnings, ytdTdsDeducted, monthsRemainingInFy: monthsRemaining, esiCoveredInPeriod } = input;
  const warnings: PayrollWarning[] = [];
  const ov = employeeOverrides;
  const adj = adjustments ?? [];

  // Resolve effective flags: employee override (non-null) wins over org default.
  const pfActive = ov?.pfApplicable ?? settings.pfEnabled;
  const esiActive = ov?.esiApplicable ?? settings.esiEnabled;
  const ptActive = ov?.ptApplicable ?? settings.ptEnabled;
  const epsEligible = ov?.epsEligible ?? true;

  // Resolve PF base: per-employee override → legacy pfOnActualWages → company setting.
  const resolveBase = (empOverride: PfBaseType | null | undefined, companyBase: PfBaseType): PfBaseType => {
    if (empOverride) return empOverride;
    if (ov?.pfOnActualWages) return "ACTUAL_WAGES";
    return companyBase;
  };
  const employeePfBase = resolveBase(ov?.employeePfBaseOverride, settings.employeePfBase);
  const employerPfBase = resolveBase(ov?.employerPfBaseOverride, settings.employerPfBase);
  const customCap = ov?.customCapOverride ?? settings.customCapAmount;

  const daysInMonth = D(period.daysInMonth);
  const prorationFactor = daysInMonth.gt(ZERO) ? D(paidDays).div(daysInMonth) : ZERO;

  // Pass 1 — LOP proration of every EARNING component.
  const earningComponents = employee.salaryComponents.filter((c) => c.componentType === "EARNING");
  const components: PayrollComponentOutput[] = earningComponents.map((c) => ({
    componentId: c.componentId,
    name: c.name,
    componentType: c.componentType,
    amount: round2(c.monthlyAmount.times(prorationFactor)),
  }));

  // Pass 1b — Earning adjustments (ONE_TIME_EARNING, ARREAR).
  const earningAdj = adj.filter((a) => a.type === "ONE_TIME_EARNING" || a.type === "ARREAR");
  for (const a of earningAdj) {
    components.push({ componentId: null, name: a.label, componentType: "EARNING", amount: round2(a.amount) });
  }

  const grossEarnings = round2(components.filter((c) => c.componentType === "EARNING").reduce((sum, c) => sum.plus(c.amount), ZERO));

  // Extra PF-applicable amounts from adjustments.
  const adjPfExtra = round2(earningAdj.filter((a) => a.isPfApplicable).reduce((s, a) => s.plus(a.amount), ZERO));

  // Pass 2 — PF (employee) + EPF/EPS split (employer) + EDLI + admin charges.
  let pfWageData: PfWageData | null = null;
  if (pfActive) {
    const { pf } = statutoryRates;

    // PF wages = sum of isPfApplicable earning components (prorated) + PF-applicable adjustments.
    const pfApplicableComponents = earningComponents.filter((c) => c.isPfApplicable);
    const proratedPfWages = round2(pfApplicableComponents.reduce(
      (sum, c) => sum.plus(round2(c.monthlyAmount.times(prorationFactor))), ZERO,
    ));
    const pfWagesTotal = proratedPfWages.plus(adjPfExtra);

    // base(): resolve the PF wage base per the chosen PfBase mode.
    const applyBase = (mode: PfBaseType, wages: Decimal): Decimal => {
      switch (mode) {
        case "STATUTORY_CEILING": return dMin(wages, pf.wageCeiling);
        case "ACTUAL_WAGES": return wages;
        case "CUSTOM_CAP": return customCap ? dMin(wages, customCap) : wages;
      }
    };

    const eeBase = applyBase(employeePfBase, pfWagesTotal);
    const erBase = applyBase(employerPfBase, pfWagesTotal);

    const employeePf = roundPf(eeBase.times(pf.employeeRate));

    if (epsEligible) {
      // EPS always on min(PF wages, statutory EPS ceiling) regardless of PfBase.
      const epsBase = dMin(pfWagesTotal, pf.epsCeiling);
      const employerEps = roundPf(epsBase.times(pf.epsRate));
      const totalEmployerPf = roundPf(erBase.times(pf.employerRate));
      const employerEpf = totalEmployerPf.minus(employerEps);
      components.push(
        { componentId: null, name: STATUTORY_COMPONENT_NAMES.EMPLOYEE_PF, componentType: "EMPLOYEE_DEDUCTION", amount: employeePf },
        { componentId: null, name: STATUTORY_COMPONENT_NAMES.EMPLOYER_EPF, componentType: "EMPLOYER_CONTRIBUTION", amount: employerEpf },
        { componentId: null, name: STATUTORY_COMPONENT_NAMES.EMPLOYER_EPS, componentType: "EMPLOYER_CONTRIBUTION", amount: employerEps },
      );
    } else {
      const totalEmployerPf = roundPf(erBase.times(pf.employerRate));
      components.push(
        { componentId: null, name: STATUTORY_COMPONENT_NAMES.EMPLOYEE_PF, componentType: "EMPLOYEE_DEDUCTION", amount: employeePf },
        { componentId: null, name: STATUTORY_COMPONENT_NAMES.EMPLOYER_EPF, componentType: "EMPLOYER_CONTRIBUTION", amount: totalEmployerPf },
      );
    }

    // EDLI: on min(PF wages, EDLI ceiling) — always statutory, not company base.
    if (pf.edliRate.gt(ZERO)) {
      const edliBase = dMin(pfWagesTotal, pf.edliCeiling);
      const edli = roundPf(edliBase.times(pf.edliRate));
      components.push({ componentId: null, name: STATUTORY_COMPONENT_NAMES.EMPLOYER_EDLI, componentType: "EMPLOYER_CONTRIBUTION", amount: edli });
    }

    // PF admin charges — on employer PF base.
    if (pf.adminChargeRate.gt(ZERO)) {
      const adminCharge = roundPf(erBase.times(pf.adminChargeRate));
      components.push({ componentId: null, name: STATUTORY_COMPONENT_NAMES.EMPLOYER_PF_ADMIN, componentType: "EMPLOYER_CONTRIBUTION", amount: adminCharge });
    }

    // Store PF wage data for ECR exports — no reverse-computing from deductions.
    const storedEpsWages = epsEligible ? dMin(pfWagesTotal, pf.epsCeiling) : ZERO;
    const storedEdliWages = pf.edliRate.gt(ZERO) ? dMin(pfWagesTotal, pf.edliCeiling) : ZERO;
    pfWageData = {
      epfWages: eeBase,
      epsWages: storedEpsWages,
      edliWages: storedEdliWages,
      ncpDays: period.daysInMonth - paidDays,
      pfRateEmployee: pf.employeeRate,
      pfRateEmployer: pf.employerRate,
      epsRate: pf.epsRate,
    };

    // VPF — voluntary additional PF by the employee, based on prorated PF wages.
    if (ov && ov.vpfType !== "NONE" && ov.vpfValue && ov.vpfValue.gt(ZERO)) {
      const vpfAmount = ov.vpfType === "PERCENT"
        ? roundPf(proratedPfWages.times(ov.vpfValue.div(100)))
        : roundPf(ov.vpfValue);
      if (vpfAmount.gt(ZERO)) {
        components.push({ componentId: null, name: STATUTORY_COMPONENT_NAMES.VPF, componentType: "EMPLOYEE_DEDUCTION", amount: vpfAmount });
      }
    }
  }

  // Pass 3 — ESI. grossEarnings already includes earning adjustments.
  const esiExempt = ov?.esiMode === "EXEMPT";
  if (esiActive && !esiExempt) {
    const { esi } = statutoryRates;
    const esiCeiling = ov?.isPersonWithDisability ? esi.disabilityCeiling : esi.grossCeiling;
    // ESI contribution period: once covered at the start of a period (Apr–Sep, Oct–Mar),
    // keep deducting for the whole period even if gross rises — confirm with CA.
    const esiApplies = esiCoveredInPeriod === true || grossEarnings.lte(esiCeiling);
    if (esiApplies) {
      components.push(
        { componentId: null, name: STATUTORY_COMPONENT_NAMES.EMPLOYEE_ESI, componentType: "EMPLOYEE_DEDUCTION", amount: roundEsi(grossEarnings.times(esi.employeeRate)) },
        { componentId: null, name: STATUTORY_COMPONENT_NAMES.EMPLOYER_ESI, componentType: "EMPLOYER_CONTRIBUTION", amount: roundEsi(grossEarnings.times(esi.employerRate)) },
      );
    }
  }

  // Pass 4 — Professional Tax.
  if (ptActive) {
    const ptAmount = computeProfessionalTax(ptSlabs, grossEarnings, period.month, employee.gender);
    if (ptAmount === null) {
      if (settings.ptState) {
        warnings.push({ employeeId: employee.id, code: "PT_STATE_UNCONFIGURED", message: `No PT slabs configured for state ${settings.ptState} — PT not deducted` });
      }
    } else if (ptAmount.gt(ZERO)) {
      components.push({ componentId: null, name: STATUTORY_COMPONENT_NAMES.PROFESSIONAL_TAX, componentType: "EMPLOYEE_DEDUCTION", amount: roundPt(ptAmount) });
    }
  }

  // Pass 5 — TDS.
  const tdsOverride = adj.find((a) => a.type === "TDS_OVERRIDE");
  const regime: TaxRegime = taxDeclaration?.regime ?? "NEW";
  const regimeConfig = statutoryRates.tds.regimes[regime];

  // Taxable one-time amounts are added as a lump sum (not multiplied by remaining months).
  const taxableOneTimeAmount = adj
    .filter((a) => (a.type === "ONE_TIME_EARNING" || a.type === "ARREAR") && a.isTaxable)
    .reduce((sum, a) => sum.plus(a.amount), ZERO);

  const projectedAnnualGross = ytdEarnings
    .plus(grossEarnings.minus(taxableOneTimeAmount).times(monthsRemaining))
    .plus(taxableOneTimeAmount);
  let taxableIncome = projectedAnnualGross
    .plus(taxDeclaration?.previousEmployerIncome ?? ZERO)
    .minus(regimeConfig.standardDeduction);

  if (regime === "OLD" && taxDeclaration) {
    const section80c = dMin(taxDeclaration.section80C, statutoryRates.tds.section80cCap);
    const section80d = dMin(taxDeclaration.section80D, statutoryRates.tds.section80dCap);
    taxableIncome = taxableIncome
      .minus(section80c)
      .minus(section80d)
      .minus(taxDeclaration.hraExemption)
      .minus(taxDeclaration.otherDeductions);
  }
  taxableIncome = dMax(ZERO, taxableIncome);

  const annualTax = computeAnnualTax(taxableIncome, regimeConfig, statutoryRates.tds.cessRate);
  const tdsAlreadyPaid = (taxDeclaration?.previousEmployerTds ?? ZERO).plus(ytdTdsDeducted);
  const remainingTax = annualTax.minus(tdsAlreadyPaid);
  const computedMonthlyTds = remainingTax.lte(ZERO) || monthsRemaining <= 0
    ? ZERO
    : roundTds(remainingTax.div(monthsRemaining));

  const monthlyTds = tdsOverride ? round2(tdsOverride.amount) : computedMonthlyTds;
  if (monthlyTds.gt(ZERO)) {
    components.push({ componentId: null, name: STATUTORY_COMPONENT_NAMES.TDS, componentType: "EMPLOYEE_DEDUCTION", amount: monthlyTds });
  }

  // Pass 5b — One-time deduction adjustments.
  for (const a of adj.filter((a) => a.type === "ONE_TIME_DEDUCTION")) {
    components.push({ componentId: null, name: a.label, componentType: "EMPLOYEE_DEDUCTION", amount: round2(a.amount) });
  }

  // Pass 6 — Totals.
  const totalDeductions = round2(
    components.filter((c) => c.componentType === "EMPLOYEE_DEDUCTION").reduce((sum, c) => sum.plus(c.amount), ZERO),
  );
  const totalEmployerContributions = round2(
    components.filter((c) => c.componentType === "EMPLOYER_CONTRIBUTION").reduce((sum, c) => sum.plus(c.amount), ZERO),
  );

  return {
    paidDays,
    components,
    grossEarnings,
    totalDeductions,
    netPay: round2(grossEarnings.minus(totalDeductions)),
    employerCost: round2(grossEarnings.plus(totalEmployerContributions)),
    computedTds: computedMonthlyTds,
    warnings,
    pfWageData,
  };
};
