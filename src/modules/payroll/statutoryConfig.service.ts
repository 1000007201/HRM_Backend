import type { Prisma, PrismaClient } from "../../generated/prisma/client.js";
import { AppError } from "../../core/errors.js";
import { D } from "./rounding.js";
import type {
  PtSlabEntry,
  StatutoryRates,
  StoredTaxRegimeConfigMap,
  TaxRegimeConfig,
  TaxSlabBand,
  SurchargeSlabBand,
} from "./statutoryConfig.js";

type Db = PrismaClient | Prisma.TransactionClient;

const toDecimalSlab = (s: { upTo: number | null; rate: number }): TaxSlabBand => ({
  upTo: s.upTo !== null ? D(s.upTo) : null,
  rate: D(s.rate),
});

const toDecimalSurcharge = (s: { upTo: number | null; rate: number }): SurchargeSlabBand => ({
  upTo: s.upTo !== null ? D(s.upTo) : null,
  rate: D(s.rate),
});

const convertRegime = (stored: StoredTaxRegimeConfigMap[keyof StoredTaxRegimeConfigMap]): TaxRegimeConfig => ({
  standardDeduction: D(stored.standardDeduction),
  slabs: stored.slabs.map(toDecimalSlab),
  rebate: stored.rebate ? { incomeLimit: D(stored.rebate.incomeLimit), maxRebate: D(stored.rebate.maxRebate) } : null,
  surchargeSlabs: stored.surchargeSlabs.map(toDecimalSurcharge),
});

export const getStatutoryRatesForPeriod = async (
  db: Db,
  periodDate: Date,
): Promise<StatutoryRates> => {
  const row = await db.statutoryConfig.findFirst({
    where: { effectiveFrom: { lte: periodDate } },
    orderBy: { effectiveFrom: "desc" },
  });
  if (!row) {
    throw new AppError(500, "INTERNAL", "No statutory configuration found for this period — seed the StatutoryConfig table");
  }

  const taxConfig = row.taxRegimeConfig as unknown as StoredTaxRegimeConfigMap;

  return {
    pf: {
      employeeRate: row.pfEmployeeRate,
      employerRate: row.pfEmployerRate,
      epsRate: row.epsRate,
      epsCeiling: row.epsCeiling,
      wageCeiling: row.pfWageCeiling,
      edliRate: row.edliRate,
      edliCeiling: row.edliCeiling,
      adminChargeRate: row.pfAdminChargeRate,
    },
    esi: {
      employeeRate: row.esiEmployeeRate,
      employerRate: row.esiEmployerRate,
      grossCeiling: row.esiGrossCeiling,
      disabilityCeiling: row.esiDisabilityCeiling,
    },
    tds: {
      cessRate: row.cessRate,
      section80cCap: row.section80cCap,
      section80dCap: row.section80dCap,
      regimes: {
        NEW: convertRegime(taxConfig.NEW),
        OLD: convertRegime(taxConfig.OLD),
      },
    },
  };
};

export const getPtSlabsForPeriod = async (
  db: Db,
  state: string,
  periodDate: Date,
): Promise<PtSlabEntry[] | null> => {
  const row = await db.ptSlabConfig.findFirst({
    where: { state, effectiveFrom: { lte: periodDate } },
    orderBy: { effectiveFrom: "desc" },
  });
  return row ? (row.slabs as unknown as PtSlabEntry[]) : null;
};
