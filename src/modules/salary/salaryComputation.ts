import type { CalcType, ComponentType, PfBase } from "../../generated/prisma/client.js";
import { Decimal } from "../payroll/rounding.js";

// Pure — no DB, no clock, no config reads.

export interface SalaryComputationComponentInput {
  id: string;
  sequence: number;
  calcType: CalcType;
  fixedAmount?: number | null;
  percentage?: number | null;
  baseComponentId?: string | null;
}

export interface ResolvedSalaryComponent {
  componentId: string;
  monthlyAmount: number;
  annualAmount: number;
}

const roundToRupees = (value: number): number => Math.round(value * 100) / 100;

// Legacy: resolves components treating CTC = sum(all components).
export const computeSalaryStructure = (
  annualCtc: number,
  components: SalaryComputationComponentInput[],
): ResolvedSalaryComponent[] => {
  const sortedBySequence = [...components].sort((a, b) => a.sequence - b.sequence);
  const resolvedAnnualById = new Map<string, number>();

  for (const component of sortedBySequence) {
    if (component.calcType === "FIXED") {
      resolvedAnnualById.set(component.id, component.fixedAmount ?? 0);
    }
  }

  for (const component of sortedBySequence) {
    if (component.calcType === "PERCENTAGE") {
      const baseAnnual = component.baseComponentId
        ? (resolvedAnnualById.get(component.baseComponentId) ?? 0)
        : annualCtc;
      resolvedAnnualById.set(component.id, (baseAnnual * (component.percentage ?? 0)) / 100);
    }
  }

  const balanceComponent = sortedBySequence.find((component) => component.calcType === "BALANCE");
  if (balanceComponent) {
    const othersAnnualTotal = sortedBySequence
      .filter((component) => component.id !== balanceComponent.id)
      .reduce((sum, component) => sum + (resolvedAnnualById.get(component.id) ?? 0), 0);
    resolvedAnnualById.set(balanceComponent.id, annualCtc - othersAnnualTotal);
  }

  return sortedBySequence.map((component) => {
    const annualAmount = roundToRupees(resolvedAnnualById.get(component.id) ?? 0);
    return { componentId: component.id, annualAmount, monthlyAmount: roundToRupees(annualAmount / 12) };
  });
};

// ── CTC breakdown: CTC = gross earnings + employer contributions ──

export interface CtcComponentInput extends SalaryComputationComponentInput {
  componentType: ComponentType;
  isPfApplicable: boolean;
  name: string;
  code: string;
}

export interface StatutoryRatesForCtc {
  pfEmployerRate: number;
  pfWageCeiling: number;
  edliRate: number;
  edliCeiling: number;
  adminChargeRate: number;
  esiEmployerRate: number;
  esiGrossCeiling: number;
}

export interface CtcInclusions {
  employerPf: boolean;
  employerEsi: boolean;
  gratuity: boolean;
  edli: boolean;
  adminCharge: boolean;
}

export interface CtcBreakdownInput {
  annualCtc: number;
  components: CtcComponentInput[];
  statutory: StatutoryRatesForCtc;
  ctcInclusions: CtcInclusions;
  pfBase: PfBase;
  customCapAmount?: number;
  pfApplicable: boolean;
  esiApplicable: boolean;
  minimumBasicPercent?: number;
}

export interface CtcResolvedComponent {
  componentId: string;
  name: string;
  code: string;
  calcType: CalcType;
  componentType: ComponentType;
  annualAmount: number;
  monthlyAmount: number;
}

export interface CtcEmployerContribution {
  componentId?: string;
  name: string;
  annualAmount: number;
  monthlyAmount: number;
  source: "component" | "statutory";
}

export interface CtcBreakdownResult {
  earnings: CtcResolvedComponent[];
  employerContributions: CtcEmployerContribution[];
  grossAnnual: number;
  grossMonthly: number;
  employerTotal: number;
  ctc: number;
  warnings: string[];
}

const D = (v: number | string | Decimal): Decimal => new Decimal(v);
const ZERO = D(0);
const TWELVE = D(12);
const dMin = (a: Decimal, b: Decimal) => (a.lte(b) ? a : b);
const r2 = (v: Decimal) => v.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber();
const rPf = (v: Decimal) => v.toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();

const MAX_ITERATIONS = 20;
const CONVERGENCE_THRESHOLD = 0.01;

export const computeCtcBreakdown = (input: CtcBreakdownInput): CtcBreakdownResult => {
  const { annualCtc, components, statutory, ctcInclusions, pfBase, customCapAmount, pfApplicable, esiApplicable, minimumBasicPercent } = input;
  const ctc = D(annualCtc);
  const sorted = [...components].sort((a, b) => a.sequence - b.sequence);

  // Separate earnings from user-defined employer contributions (e.g., Gratuity).
  const earningInputs = sorted.filter((c) => c.componentType === "EARNING");
  const employerComponentInputs = sorted.filter((c) => c.componentType === "EMPLOYER_CONTRIBUTION");

  // ── Pass 1+2: resolve FIXED and PERCENTAGE amounts for all components ──
  const resolvedAnnual = new Map<string, Decimal>();

  for (const c of sorted) {
    if (c.calcType === "FIXED") resolvedAnnual.set(c.id, D(c.fixedAmount ?? 0));
  }
  for (const c of sorted) {
    if (c.calcType === "PERCENTAGE") {
      const base = c.baseComponentId ? (resolvedAnnual.get(c.baseComponentId) ?? ZERO) : ctc;
      resolvedAnnual.set(c.id, base.times(c.percentage ?? 0).div(100));
    }
  }

  const balanceComp = earningInputs.find((c) => c.calcType === "BALANCE");

  // Sum of non-balance earnings.
  const fixedEarningsTotal = earningInputs
    .filter((c) => c.calcType !== "BALANCE")
    .reduce((s, c) => s.plus(resolvedAnnual.get(c.id) ?? ZERO), ZERO);

  // Sum of user-defined employer contributions (Gratuity etc.).
  const userEmployerTotal = employerComponentInputs
    .reduce((s, c) => s.plus(resolvedAnnual.get(c.id) ?? ZERO), ZERO);

  // ── Pass 3: iterative balance + statutory employer contribution resolution ──

  const computeStatutory = (balanceAmount: Decimal): { pfAnnual: number; edliAnnual: number; adminAnnual: number; esiAnnual: number } => {
    if (!pfApplicable) {
      const monthlyGross = fixedEarningsTotal.plus(balanceAmount).div(TWELVE);
      const esiMonthly = esiApplicable && ctcInclusions.employerEsi && monthlyGross.lte(D(statutory.esiGrossCeiling))
        ? monthlyGross.times(D(statutory.esiEmployerRate)).toDecimalPlaces(0, Decimal.ROUND_UP).toNumber()
        : 0;
      return { pfAnnual: 0, edliAnnual: 0, adminAnnual: 0, esiAnnual: esiMonthly * 12 };
    }

    // PF wages = PF-applicable earnings (including balance if applicable).
    let pfWagesMonthly = earningInputs
      .filter((c) => c.isPfApplicable && c.calcType !== "BALANCE")
      .reduce((s, c) => s.plus(resolvedAnnual.get(c.id) ?? ZERO), ZERO)
      .div(TWELVE);

    if (balanceComp?.isPfApplicable) pfWagesMonthly = pfWagesMonthly.plus(balanceAmount.div(TWELVE));

    // Apply PF base mode.
    const ceiling = D(statutory.pfWageCeiling);
    let pfBase_: Decimal;
    switch (pfBase) {
      case "STATUTORY_CEILING": pfBase_ = dMin(pfWagesMonthly, ceiling); break;
      case "ACTUAL_WAGES": pfBase_ = pfWagesMonthly; break;
      case "CUSTOM_CAP": pfBase_ = customCapAmount ? dMin(pfWagesMonthly, D(customCapAmount)) : pfWagesMonthly; break;
    }

    const pfMonthly = rPf(pfBase_.times(D(statutory.pfEmployerRate)));
    const edliBase = dMin(pfWagesMonthly, D(statutory.edliCeiling));
    const edliMonthly = statutory.edliRate > 0 ? rPf(edliBase.times(D(statutory.edliRate))) : 0;
    const adminMonthly = statutory.adminChargeRate > 0 ? rPf(pfBase_.times(D(statutory.adminChargeRate))) : 0;

    const monthlyGross = fixedEarningsTotal.plus(balanceAmount).div(TWELVE);
    const esiMonthly = esiApplicable && ctcInclusions.employerEsi && monthlyGross.lte(D(statutory.esiGrossCeiling))
      ? monthlyGross.times(D(statutory.esiEmployerRate)).toDecimalPlaces(0, Decimal.ROUND_UP).toNumber()
      : 0;

    return {
      pfAnnual: pfMonthly * 12,
      edliAnnual: edliMonthly * 12,
      adminAnnual: adminMonthly * 12,
      esiAnnual: esiMonthly * 12,
    };
  };

  const statutoryTotal = (s: ReturnType<typeof computeStatutory>) => {
    let total = 0;
    if (ctcInclusions.employerPf) total += s.pfAnnual;
    if (ctcInclusions.edli) total += s.edliAnnual;
    if (ctcInclusions.adminCharge) total += s.adminAnnual;
    if (ctcInclusions.employerEsi) total += s.esiAnnual;
    return D(total);
  };

  // Employer contribution components (Gratuity) included in CTC only if flag is on.
  // For now, all user-defined EMPLOYER_CONTRIBUTION components count toward CTC
  // (the ctcInclusions.gratuity flag controls this at the settings level).
  const userEmployerInCtc = ctcInclusions.gratuity ? userEmployerTotal : ZERO;

  // Initial balance = CTC - non-balance earnings - user employer contributions.
  let balance = ctc.minus(fixedEarningsTotal).minus(userEmployerInCtc);
  let converged = false;

  for (let i = 0; i < MAX_ITERATIONS; i++) {
    const stat = computeStatutory(balance);
    const statTotal = statutoryTotal(stat);
    const newBalance = ctc.minus(fixedEarningsTotal).minus(userEmployerInCtc).minus(statTotal);

    if (newBalance.minus(balance).abs().lte(D(CONVERGENCE_THRESHOLD))) {
      balance = newBalance;
      converged = true;
      break;
    }
    balance = newBalance;
  }

  if (!converged) {
    // Final attempt: use the last balance.
    const stat = computeStatutory(balance);
    const statTotal = statutoryTotal(stat);
    balance = ctc.minus(fixedEarningsTotal).minus(userEmployerInCtc).minus(statTotal);
  }

  // Set the balance on the resolvedAnnual map.
  if (balanceComp) resolvedAnnual.set(balanceComp.id, balance);

  // Check for negative balance.
  if (balance.lt(ZERO)) {
    const excess = balance.abs();
    return {
      earnings: [],
      employerContributions: [],
      grossAnnual: 0,
      grossMonthly: 0,
      employerTotal: 0,
      ctc: annualCtc,
      warnings: [`Components exceed CTC by ₹${r2(excess)}`],
    };
  }

  // ── Build result ──

  const earnings: CtcResolvedComponent[] = earningInputs.map((c) => {
    const annual = resolvedAnnual.get(c.id) ?? ZERO;
    return {
      componentId: c.id, name: c.name, code: c.code,
      calcType: c.calcType, componentType: c.componentType,
      annualAmount: r2(annual), monthlyAmount: r2(annual.div(TWELVE)),
    };
  });

  const grossAnnual = D(earnings.reduce((s, e) => s + e.annualAmount, 0));
  const grossMonthly = r2(grossAnnual.div(TWELVE));

  // Employer contributions: user-defined components + statutory.
  const employerContributions: CtcEmployerContribution[] = [];

  for (const c of employerComponentInputs) {
    const annual = resolvedAnnual.get(c.id) ?? ZERO;
    employerContributions.push({
      componentId: c.id, name: c.name, annualAmount: r2(annual), monthlyAmount: r2(annual.div(TWELVE)), source: "component",
    });
  }

  const finalStat = computeStatutory(balance);
  if (ctcInclusions.employerPf && finalStat.pfAnnual > 0) {
    employerContributions.push({ name: "Employer PF", annualAmount: finalStat.pfAnnual, monthlyAmount: r2(D(finalStat.pfAnnual).div(TWELVE)), source: "statutory" });
  }
  if (ctcInclusions.edli && finalStat.edliAnnual > 0) {
    employerContributions.push({ name: "EDLI", annualAmount: finalStat.edliAnnual, monthlyAmount: r2(D(finalStat.edliAnnual).div(TWELVE)), source: "statutory" });
  }
  if (ctcInclusions.adminCharge && finalStat.adminAnnual > 0) {
    employerContributions.push({ name: "PF Admin Charges", annualAmount: finalStat.adminAnnual, monthlyAmount: r2(D(finalStat.adminAnnual).div(TWELVE)), source: "statutory" });
  }
  if (ctcInclusions.employerEsi && finalStat.esiAnnual > 0) {
    employerContributions.push({ name: "Employer ESI", annualAmount: finalStat.esiAnnual, monthlyAmount: r2(D(finalStat.esiAnnual).div(TWELVE)), source: "statutory" });
  }

  const employerTotal = r2(D(employerContributions.reduce((s, c) => s + c.annualAmount, 0)));

  // Rounding reconciliation: push any residual paise into the balance component.
  const computedCtc = r2(grossAnnual.plus(D(employerTotal)));
  if (computedCtc !== annualCtc && balanceComp) {
    const diff = annualCtc - computedCtc;
    const balanceEarning = earnings.find((e) => e.componentId === balanceComp.id);
    if (balanceEarning) {
      balanceEarning.annualAmount = r2(D(balanceEarning.annualAmount).plus(D(diff)));
      balanceEarning.monthlyAmount = r2(D(balanceEarning.annualAmount).div(TWELVE));
    }
  }

  const finalGross = r2(D(earnings.reduce((s, e) => s + e.annualAmount, 0)));

  // Warnings.
  const warnings: string[] = [];
  if (minimumBasicPercent) {
    const basicComp = earnings.find((e) => e.code.toUpperCase() === "BASIC" || e.code.toUpperCase() === "BASIC_PAY");
    if (basicComp) {
      const basicPercent = D(basicComp.annualAmount).div(ctc).times(100);
      if (basicPercent.lt(D(minimumBasicPercent))) {
        warnings.push(`Basic is ${basicPercent.toFixed(1)}% of CTC, below the company minimum of ${minimumBasicPercent}%`);
      }
    }
  }
  // 50% rule (new labour codes).
  const basicForRule = earnings.find((e) => e.code.toUpperCase() === "BASIC" || e.code.toUpperCase() === "BASIC_PAY");
  if (basicForRule) {
    const ratio = D(basicForRule.annualAmount).div(D(finalGross)).times(100);
    if (ratio.lt(D(50))) {
      warnings.push(`Basic is ${ratio.toFixed(1)}% of gross earnings, below the 50% labour code recommendation`);
    }
  }

  return {
    earnings,
    employerContributions,
    grossAnnual: finalGross,
    grossMonthly,
    employerTotal,
    ctc: annualCtc,
    warnings,
  };
};
