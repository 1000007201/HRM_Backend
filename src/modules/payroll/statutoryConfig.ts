import type { Decimal } from "./rounding.js";
import type { TaxRegime } from "../../generated/prisma/client.js";

// Types for the statutory configuration the payroll engine receives. These are
// the RESOLVED values for a payroll period — the service layer loads them from
// the DB (StatutoryConfig + PtSlabConfig models) and converts to these types
// before passing to the pure engine.

// ── Tax ──

export interface TaxSlabBand {
  upTo: Decimal | null;
  rate: Decimal;
}

export interface TaxRebateConfig {
  incomeLimit: Decimal;
  maxRebate: Decimal;
}

export interface SurchargeSlabBand {
  upTo: Decimal | null;
  rate: Decimal;
}

export interface TaxRegimeConfig {
  standardDeduction: Decimal;
  slabs: TaxSlabBand[];
  rebate: TaxRebateConfig | null;
  surchargeSlabs: SurchargeSlabBand[];
}

// ── Professional Tax ──

export interface PtSlabEntry {
  minSalary: number;
  maxSalary: number | null;
  amount: number;
  gender?: string | null;
  specialMonths?: { month: number; amount: number }[];
}

// ── Full config passed to engine ──

export interface StatutoryRates {
  pf: {
    employeeRate: Decimal;
    employerRate: Decimal;
    epsRate: Decimal;
    epsCeiling: Decimal;
    wageCeiling: Decimal;
    edliRate: Decimal;
    edliCeiling: Decimal;
    adminChargeRate: Decimal;
  };
  esi: {
    employeeRate: Decimal;
    employerRate: Decimal;
    grossCeiling: Decimal;
    disabilityCeiling: Decimal;
  };
  tds: {
    cessRate: Decimal;
    section80cCap: Decimal;
    section80dCap: Decimal;
    regimes: Record<TaxRegime, TaxRegimeConfig>;
  };
}

// ── JSON shape stored in StatutoryConfig.taxRegimeConfig ──
// (plain JSON-safe — Decimal values are stored as numbers/strings)

export interface StoredTaxSlabBand {
  upTo: number | null;
  rate: number;
}

export interface StoredTaxRebateConfig {
  incomeLimit: number;
  maxRebate: number;
}

export interface StoredSurchargeSlabBand {
  upTo: number | null;
  rate: number;
}

export interface StoredTaxRegimeConfig {
  standardDeduction: number;
  slabs: StoredTaxSlabBand[];
  rebate: StoredTaxRebateConfig | null;
  surchargeSlabs: StoredSurchargeSlabBand[];
}

export type StoredTaxRegimeConfigMap = Record<TaxRegime, StoredTaxRegimeConfig>;
