-- CreateEnum
CREATE TYPE "LopSource" AS ENUM ('ATTENDANCE', 'LEAVE_ONLY');

-- AlterTable
ALTER TABLE "Employee" ADD COLUMN     "workState" TEXT;

-- AlterTable
ALTER TABLE "PayrollSettings" ADD COLUMN     "lopSource" "LopSource" NOT NULL DEFAULT 'LEAVE_ONLY';

-- CreateTable
CREATE TABLE "StatutoryConfig" (
    "id" TEXT NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "pfEmployeeRate" DECIMAL(6,4) NOT NULL,
    "pfEmployerRate" DECIMAL(6,4) NOT NULL,
    "epsRate" DECIMAL(6,4) NOT NULL,
    "epsCeiling" DECIMAL(10,2) NOT NULL,
    "pfWageCeiling" DECIMAL(10,2) NOT NULL,
    "edliRate" DECIMAL(6,4) NOT NULL,
    "edliCeiling" DECIMAL(10,2) NOT NULL,
    "pfAdminChargeRate" DECIMAL(6,4) NOT NULL,
    "esiEmployeeRate" DECIMAL(6,4) NOT NULL,
    "esiEmployerRate" DECIMAL(6,4) NOT NULL,
    "esiGrossCeiling" DECIMAL(10,2) NOT NULL,
    "cessRate" DECIMAL(6,4) NOT NULL,
    "section80cCap" DECIMAL(12,2) NOT NULL,
    "section80dCap" DECIMAL(12,2) NOT NULL,
    "section80dSeniorCap" DECIMAL(12,2) NOT NULL,
    "taxRegimeConfig" JSONB NOT NULL,
    "verifyNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StatutoryConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PtSlabConfig" (
    "id" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "slabs" JSONB NOT NULL,
    "verifyNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PtSlabConfig_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "StatutoryConfig_effectiveFrom_key" ON "StatutoryConfig"("effectiveFrom");

-- CreateIndex
CREATE INDEX "PtSlabConfig_state_idx" ON "PtSlabConfig"("state");

-- CreateIndex
CREATE UNIQUE INDEX "PtSlabConfig_state_effectiveFrom_key" ON "PtSlabConfig"("state", "effectiveFrom");

-- Seed: statutory config effective from 1 Sep 2019 (last ESI rate change).
-- All values flagged "confirm with CA" in verifyNote.
INSERT INTO "StatutoryConfig" (
  "id", "effectiveFrom",
  "pfEmployeeRate", "pfEmployerRate", "epsRate", "epsCeiling", "pfWageCeiling",
  "edliRate", "edliCeiling", "pfAdminChargeRate",
  "esiEmployeeRate", "esiEmployerRate", "esiGrossCeiling",
  "cessRate", "section80cCap", "section80dCap", "section80dSeniorCap",
  "taxRegimeConfig", "verifyNote", "createdAt"
) VALUES (
  'stat_seed_2019', '2019-09-01',
  0.1200, 0.1200, 0.0833, 15000.00, 15000.00,
  0.0050, 15000.00, 0.0000,
  0.0075, 0.0325, 21000.00,
  0.0400, 150000.00, 25000.00, 50000.00,
  '{
    "NEW": {
      "standardDeduction": 75000,
      "slabs": [
        {"upTo": 400000, "rate": 0},
        {"upTo": 800000, "rate": 0.05},
        {"upTo": 1200000, "rate": 0.10},
        {"upTo": 1600000, "rate": 0.15},
        {"upTo": 2000000, "rate": 0.20},
        {"upTo": 2400000, "rate": 0.25},
        {"upTo": null, "rate": 0.30}
      ],
      "rebate": {"incomeLimit": 1200000, "maxRebate": 60000},
      "surchargeSlabs": [
        {"upTo": 5000000, "rate": 0},
        {"upTo": 10000000, "rate": 0.10},
        {"upTo": 20000000, "rate": 0.15},
        {"upTo": 50000000, "rate": 0.25},
        {"upTo": null, "rate": 0.25}
      ]
    },
    "OLD": {
      "standardDeduction": 50000,
      "slabs": [
        {"upTo": 250000, "rate": 0},
        {"upTo": 500000, "rate": 0.05},
        {"upTo": 1000000, "rate": 0.20},
        {"upTo": null, "rate": 0.30}
      ],
      "rebate": {"incomeLimit": 500000, "maxRebate": 12500},
      "surchargeSlabs": [
        {"upTo": 5000000, "rate": 0},
        {"upTo": 10000000, "rate": 0.10},
        {"upTo": 20000000, "rate": 0.15},
        {"upTo": 50000000, "rate": 0.25},
        {"upTo": null, "rate": 0.37}
      ]
    }
  }'::jsonb,
  'Seed values — confirm all rates/slabs/ceilings with CA before pilot. PF/ESI rates as of Sep 2019. Tax slabs FY 2025-26 (Budget 2025). New regime surcharge capped at 25%. EDLI rate approximate. PF admin charge rate set to 0 (verify current EPFO notification).',
  NOW()
);

-- Seed: PT slabs — Maharashtra (verify against latest state notification)
INSERT INTO "PtSlabConfig" ("id", "state", "effectiveFrom", "slabs", "verifyNote", "createdAt")
VALUES (
  'pt_mh_seed', 'MAHARASHTRA', '2023-04-01',
  '[
    {"minSalary": 0, "maxSalary": 7500, "amount": 0},
    {"minSalary": 7501, "maxSalary": 10000, "amount": 175, "gender": "M"},
    {"minSalary": 7501, "maxSalary": 10000, "amount": 0, "gender": "F"},
    {"minSalary": 10001, "maxSalary": 25000, "amount": 200, "gender": "M",
     "specialMonths": [{"month": 2, "amount": 300}]},
    {"minSalary": 10001, "maxSalary": 25000, "amount": 0, "gender": "F"},
    {"minSalary": 25001, "maxSalary": null, "amount": 200, "gender": "M",
     "specialMonths": [{"month": 2, "amount": 300}]},
    {"minSalary": 25001, "maxSalary": null, "amount": 200, "gender": "F",
     "specialMonths": [{"month": 2, "amount": 300}]}
  ]'::jsonb,
  'Confirm: Maharashtra PT women nil up to ₹25,000 (per latest notification). Men ₹175 for ₹7,501-10,000, ₹200 above (₹300 in Feb). Effective date approximate.',
  NOW()
);

-- Seed: PT slabs — Karnataka (verify against latest state notification)
INSERT INTO "PtSlabConfig" ("id", "state", "effectiveFrom", "slabs", "verifyNote", "createdAt")
VALUES (
  'pt_ka_seed', 'KARNATAKA', '2023-04-01',
  '[
    {"minSalary": 0, "maxSalary": 24999, "amount": 0},
    {"minSalary": 25000, "maxSalary": null, "amount": 200,
     "specialMonths": [{"month": 2, "amount": 300}]}
  ]'::jsonb,
  'Confirm: Karnataka PT nil below ₹25,000, ₹200/month at ₹25,000+, ₹300 in February (₹2,500/yr). Effective date approximate.',
  NOW()
);
