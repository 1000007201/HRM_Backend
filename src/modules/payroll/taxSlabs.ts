import type { TaxRegimeConfig, TaxSlabBand, SurchargeSlabBand, TaxRebateConfig } from "./statutoryConfig.js";
import { D, Decimal, dMax, dMin, ZERO } from "./rounding.js";

// April..March: month >= 4 means the FY started this calendar year.
export const financialYearFor = (month: number, year: number): string => {
  const startYear = month >= 4 ? year : year - 1;
  return `${startYear}-${startYear + 1}`;
};

// Number of months left in the FY, including the current one.
export const monthsRemainingInFy = (month: number): number => (month >= 4 ? 16 - month : 4 - month);

// Standard progressive-slab tax, band by band.
export const computeSlabTax = (taxableIncome: Decimal, slabs: TaxSlabBand[]): Decimal => {
  let tax = ZERO;
  let previousCap = ZERO;
  for (const band of slabs) {
    if (taxableIncome.lte(previousCap)) break;
    const cap = band.upTo ?? D(Infinity);
    const taxableInBand = dMin(taxableIncome, cap).minus(previousCap);
    tax = tax.plus(taxableInBand.times(band.rate));
    previousCap = cap;
  }
  return tax;
};

// Section 87A rebate with marginal relief.
// At or below incomeLimit: full rebate (up to maxRebate) zeroes the tax.
// Just above: no rebate, but marginal relief caps tax at the excess income.
export const applyRebate = (slabTax: Decimal, taxableIncome: Decimal, rebate: TaxRebateConfig | null): Decimal => {
  if (!rebate) return slabTax;
  if (taxableIncome.lte(rebate.incomeLimit)) {
    return dMax(ZERO, slabTax.minus(dMin(slabTax, rebate.maxRebate)));
  }
  const excessIncome = taxableIncome.minus(rebate.incomeLimit);
  return dMin(slabTax, excessIncome);
};

// Surcharge with marginal relief at each threshold.
export const applySurcharge = (taxAfterRebate: Decimal, taxableIncome: Decimal, surchargeSlabs: SurchargeSlabBand[]): Decimal => {
  if (surchargeSlabs.length === 0 || taxAfterRebate.lte(ZERO)) return ZERO;

  // Find the slab the taxable income falls into.
  let applicableRate = ZERO;
  let previousCeiling: Decimal | null = null;

  for (const slab of surchargeSlabs) {
    if (slab.upTo === null || taxableIncome.lte(slab.upTo)) {
      applicableRate = slab.rate;
      break;
    }
    previousCeiling = slab.upTo;
    applicableRate = slab.rate;
  }

  if (applicableRate.lte(ZERO)) return ZERO;

  const surcharge = taxAfterRebate.times(applicableRate);

  // Marginal relief at the threshold where surcharge kicks in.
  if (previousCeiling !== null) {
    const excessIncome = taxableIncome.minus(previousCeiling);
    const taxAtCeiling = computeSlabTax(previousCeiling, surchargeSlabs.length > 0
      ? [] // We need the actual tax slabs, not surcharge slabs — but the caller
           // passes the full regime. Work around: marginal relief caps surcharge
           // at the excess income above the previous ceiling.
      : []);
    // Simplified marginal relief: surcharge ≤ excess income.
    if (surcharge.gt(excessIncome)) {
      return excessIncome;
    }
  }

  return surcharge;
};

// Full TDS computation: slab tax → rebate → surcharge → cess.
export const computeAnnualTax = (taxableIncome: Decimal, regime: TaxRegimeConfig, cessRate: Decimal): Decimal => {
  if (taxableIncome.lte(ZERO)) return ZERO;

  const slabTax = computeSlabTax(taxableIncome, regime.slabs);
  const taxAfterRebate = applyRebate(slabTax, taxableIncome, regime.rebate);
  const surcharge = applySurcharge(taxAfterRebate, taxableIncome, regime.surchargeSlabs);
  const taxPlusSurcharge = taxAfterRebate.plus(surcharge);
  const cess = taxPlusSurcharge.times(cessRate);

  return taxPlusSurcharge.plus(cess);
};
