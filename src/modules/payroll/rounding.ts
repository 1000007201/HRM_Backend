import { Decimal } from "decimal.js";

export { Decimal };

// Centralized rounding rules for Indian payroll statutory deductions.

// PF (employee + employer), EPS, EPF: round to nearest rupee (EPFO rejects paisa).
export const roundPf = (value: Decimal): Decimal => value.toDecimalPlaces(0, Decimal.ROUND_HALF_UP);

// ESI: round UP to next rupee (ESIC practice).
export const roundEsi = (value: Decimal): Decimal => value.toDecimalPlaces(0, Decimal.ROUND_UP);

// TDS: round to nearest rupee.
export const roundTds = (value: Decimal): Decimal => value.toDecimalPlaces(0, Decimal.ROUND_HALF_UP);

// PT: nearest rupee.
export const roundPt = (value: Decimal): Decimal => value.toDecimalPlaces(0, Decimal.ROUND_HALF_UP);

// Gross, component lines, net pay: 2 decimal places.
export const round2 = (value: Decimal): Decimal => value.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

// Convenience constructor.
export const D = (value: number | string | Decimal): Decimal => new Decimal(value);

export const ZERO = new Decimal(0);

export const dMin = (...values: Decimal[]): Decimal => Decimal.min(...values);
export const dMax = (...values: Decimal[]): Decimal => Decimal.max(...values);
