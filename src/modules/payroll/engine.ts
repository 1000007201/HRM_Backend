import type { ComponentType, TaxRegime } from "../../generated/prisma/client.js";
import type { PtSlabEntry, StatutoryRates } from "./statutoryConfig.js";
import { computeProfessionalTax } from "./ptSlabs.js";
import { computeAnnualTax } from "./taxSlabs.js";
import { D, Decimal, dMax, dMin, round2, roundEsi, roundPf, roundPt, roundTds, ZERO } from "./rounding.js";

// Pure — no DB, no clock, no config reads. Called from payrollRuns.service.ts
// once per employee inside the process transaction.

export interface PayrollSalaryComponentInput {
  componentId: string;
  code: string;
  name: string;
  componentType: ComponentType;
  monthlyAmount: Decimal;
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
  esiEnabled: boolean;
  ptEnabled: boolean;
  ptState: string | null;
}

export interface EmployeeStatutoryOverrides {
  pfApplicable: boolean | null;
  pfOnActualWages: boolean | null;
  epsEligible: boolean | null;
  esiApplicable: boolean | null;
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

export interface PayrollOutput {
  paidDays: number;
  components: PayrollComponentOutput[];
  grossEarnings: Decimal;
  totalDeductions: Decimal;
  netPay: Decimal;
  employerCost: Decimal;
  computedTds: Decimal;
  warnings: PayrollWarning[];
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
  const { employee, period, paidDays, settings, employeeOverrides, adjustments, statutoryRates, ptSlabs, taxDeclaration, ytdEarnings, ytdTdsDeducted, monthsRemainingInFy: monthsRemaining } = input;
  const warnings: PayrollWarning[] = [];
  const ov = employeeOverrides;
  const adj = adjustments ?? [];

  // Resolve effective flags: employee override (non-null) wins over org default.
  const pfActive = ov?.pfApplicable ?? settings.pfEnabled;
  const esiActive = ov?.esiApplicable ?? settings.esiEnabled;
  const ptActive = ov?.ptApplicable ?? settings.ptEnabled;
  const pfOnActual = ov?.pfOnActualWages ?? false;
  const epsEligible = ov?.epsEligible ?? true;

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
  if (pfActive) {
    const { pf } = statutoryRates;
    const basicComponent = earningComponents.find((c) => c.code.toUpperCase() === "BASIC");
    const proratedBasic = basicComponent ? round2(basicComponent.monthlyAmount.times(prorationFactor)) : ZERO;
    // confirm with CA: PF on arrears — computed on current month's wage base including PF-applicable adjustments
    const pfBasicPlusAdj = proratedBasic.plus(adjPfExtra);
    const useCeiling = settings.pfCeiling && !pfOnActual;
    const pfWageBase = useCeiling ? dMin(pfBasicPlusAdj, pf.wageCeiling) : pfBasicPlusAdj;

    const employeePf = roundPf(pfWageBase.times(pf.employeeRate));

    if (epsEligible) {
      const epsBase = dMin(pfWageBase, pf.epsCeiling);
      const employerEps = roundPf(epsBase.times(pf.epsRate));
      const totalEmployerPf = roundPf(pfWageBase.times(pf.employerRate));
      const employerEpf = totalEmployerPf.minus(employerEps);
      components.push(
        { componentId: null, name: STATUTORY_COMPONENT_NAMES.EMPLOYEE_PF, componentType: "EMPLOYEE_DEDUCTION", amount: employeePf },
        { componentId: null, name: STATUTORY_COMPONENT_NAMES.EMPLOYER_EPF, componentType: "EMPLOYER_CONTRIBUTION", amount: employerEpf },
        { componentId: null, name: STATUTORY_COMPONENT_NAMES.EMPLOYER_EPS, componentType: "EMPLOYER_CONTRIBUTION", amount: employerEps },
      );
    } else {
      // No EPS — full employer PF goes to EPF.
      const totalEmployerPf = roundPf(pfWageBase.times(pf.employerRate));
      components.push(
        { componentId: null, name: STATUTORY_COMPONENT_NAMES.EMPLOYEE_PF, componentType: "EMPLOYEE_DEDUCTION", amount: employeePf },
        { componentId: null, name: STATUTORY_COMPONENT_NAMES.EMPLOYER_EPF, componentType: "EMPLOYER_CONTRIBUTION", amount: totalEmployerPf },
      );
    }

    // EDLI: on min(pfWageBase, edliCeiling).
    if (pf.edliRate.gt(ZERO)) {
      const edliBase = dMin(pfWageBase, pf.edliCeiling);
      const edli = roundPf(edliBase.times(pf.edliRate));
      components.push({ componentId: null, name: STATUTORY_COMPONENT_NAMES.EMPLOYER_EDLI, componentType: "EMPLOYER_CONTRIBUTION", amount: edli });
    }

    // PF admin charges.
    if (pf.adminChargeRate.gt(ZERO)) {
      const adminCharge = roundPf(pfWageBase.times(pf.adminChargeRate));
      components.push({ componentId: null, name: STATUTORY_COMPONENT_NAMES.EMPLOYER_PF_ADMIN, componentType: "EMPLOYER_CONTRIBUTION", amount: adminCharge });
    }

    // VPF — voluntary additional PF by the employee.
    if (ov && ov.vpfType !== "NONE" && ov.vpfValue && ov.vpfValue.gt(ZERO)) {
      const vpfAmount = ov.vpfType === "PERCENT"
        ? roundPf(proratedBasic.times(ov.vpfValue.div(100)))
        : roundPf(ov.vpfValue);
      if (vpfAmount.gt(ZERO)) {
        components.push({ componentId: null, name: STATUTORY_COMPONENT_NAMES.VPF, componentType: "EMPLOYEE_DEDUCTION", amount: vpfAmount });
      }
    }
  }

  // Pass 3 — ESI. grossEarnings already includes earning adjustments.
  if (esiActive && grossEarnings.lte(statutoryRates.esi.grossCeiling)) {
    const { esi } = statutoryRates;
    components.push(
      { componentId: null, name: STATUTORY_COMPONENT_NAMES.EMPLOYEE_ESI, componentType: "EMPLOYEE_DEDUCTION", amount: roundEsi(grossEarnings.times(esi.employeeRate)) },
      { componentId: null, name: STATUTORY_COMPONENT_NAMES.EMPLOYER_ESI, componentType: "EMPLOYER_CONTRIBUTION", amount: roundEsi(grossEarnings.times(esi.employerRate)) },
    );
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
  };
};
