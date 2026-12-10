import type { PtSlabEntry } from "./statutoryConfig.js";
import { type Decimal, D, ZERO } from "./rounding.js";

// Data-driven Professional Tax lookup. Slabs come from the PtSlabConfig DB
// table (loaded by the service layer, passed in as resolved entries).
// Returns the PT amount for the month, or null if the state has no config
// (callers should treat null as "unknown state — warn, don't silently zero").

export const computeProfessionalTax = (
  slabs: PtSlabEntry[] | null,
  monthlyGross: Decimal,
  month: number,
  gender: string | null,
): Decimal | null => {
  if (!slabs) return null;

  const grossNum = monthlyGross.toNumber();
  const normalizedGender = gender?.toUpperCase().charAt(0) ?? null;

  for (const slab of slabs) {
    const matchesSalary = grossNum >= slab.minSalary && (slab.maxSalary === null || grossNum <= slab.maxSalary);
    if (!matchesSalary) continue;

    // Gender filter: null slab.gender matches everyone; non-null must match.
    if (slab.gender) {
      const slabGender = slab.gender.toUpperCase().charAt(0);
      if (normalizedGender !== null && normalizedGender !== slabGender) continue;
    }

    // Check for special month override (e.g. February adjustment).
    if (slab.specialMonths) {
      const special = slab.specialMonths.find((s) => s.month === month);
      if (special) return D(special.amount);
    }

    return D(slab.amount);
  }

  // No matching slab found — default to zero (all slabs checked, none matched).
  return ZERO;
};
