-- CreateEnum
CREATE TYPE "SkillCategory" AS ENUM ('UNSKILLED', 'SEMI_SKILLED', 'SKILLED', 'HIGHLY_SKILLED');

-- CreateEnum
CREATE TYPE "StatutoryRuleScope" AS ENUM ('NATIONAL', 'STATE');

-- AlterTable
ALTER TABLE "Employee" ADD COLUMN     "skillCategory" "SkillCategory";

-- AlterTable
ALTER TABLE "PayrollRun" ADD COLUMN     "settingsSnapshot" JSONB,
ADD COLUMN     "statutorySnapshot" JSONB;

-- AlterTable
ALTER TABLE "PayrollSettings" ADD COLUMN     "minimumBasicPercentOfCtc" DECIMAL(5,2);

-- CreateTable
CREATE TABLE "StatutoryRule" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "scope" "StatutoryRuleScope" NOT NULL DEFAULT 'NATIONAL',
    "stateCode" TEXT,
    "value" JSONB NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "source" TEXT,
    "createdByEmail" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StatutoryRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MinimumWage" (
    "id" TEXT NOT NULL,
    "stateCode" TEXT NOT NULL,
    "skillCategory" "SkillCategory" NOT NULL,
    "zone" TEXT,
    "monthlyAmount" DECIMAL(12,2) NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "source" TEXT,
    "createdByEmail" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MinimumWage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StatutoryRule_key_scope_effectiveFrom_idx" ON "StatutoryRule"("key", "scope", "effectiveFrom");

-- CreateIndex
CREATE INDEX "StatutoryRule_key_scope_stateCode_effectiveFrom_idx" ON "StatutoryRule"("key", "scope", "stateCode", "effectiveFrom");

-- CreateIndex
CREATE UNIQUE INDEX "StatutoryRule_key_scope_stateCode_effectiveFrom_key" ON "StatutoryRule"("key", "scope", "stateCode", "effectiveFrom");

-- CreateIndex
CREATE INDEX "MinimumWage_stateCode_effectiveFrom_idx" ON "MinimumWage"("stateCode", "effectiveFrom");

-- CreateIndex
CREATE UNIQUE INDEX "MinimumWage_stateCode_skillCategory_zone_effectiveFrom_key" ON "MinimumWage"("stateCode", "skillCategory", "zone", "effectiveFrom");

-- Data migration: seed StatutoryRule rows from existing StatutoryConfig rows.
-- Each column becomes a separate NATIONAL-scoped rule keyed by its canonical name.
INSERT INTO "StatutoryRule" ("id", "key", "scope", "value", "effectiveFrom", "source", "createdAt")
SELECT
  gen_random_uuid()::text,
  k.key,
  'NATIONAL',
  to_jsonb(CASE k.key
    WHEN 'PF_EMPLOYEE_RATE'    THEN sc."pfEmployeeRate"
    WHEN 'PF_EMPLOYER_RATE'    THEN sc."pfEmployerRate"
    WHEN 'EPS_RATE'            THEN sc."epsRate"
    WHEN 'EPS_CEILING'         THEN sc."epsCeiling"
    WHEN 'PF_WAGE_CEILING'     THEN sc."pfWageCeiling"
    WHEN 'EDLI_RATE'           THEN sc."edliRate"
    WHEN 'EDLI_CEILING'        THEN sc."edliCeiling"
    WHEN 'PF_ADMIN_CHARGE_RATE' THEN sc."pfAdminChargeRate"
    WHEN 'ESI_EMPLOYEE_RATE'   THEN sc."esiEmployeeRate"
    WHEN 'ESI_EMPLOYER_RATE'   THEN sc."esiEmployerRate"
    WHEN 'ESI_GROSS_CEILING'   THEN sc."esiGrossCeiling"
    WHEN 'ESI_DISABILITY_CEILING' THEN sc."esiDisabilityCeiling"
    WHEN 'CESS_RATE'           THEN sc."cessRate"
    WHEN 'SECTION_80C_CAP'     THEN sc."section80cCap"
    WHEN 'SECTION_80D_CAP'     THEN sc."section80dCap"
    WHEN 'SECTION_80D_SENIOR_CAP' THEN sc."section80dSeniorCap"
  END),
  sc."effectiveFrom",
  COALESCE(sc."verifyNote", 'Migrated from StatutoryConfig'),
  sc."createdAt"
FROM "StatutoryConfig" sc
CROSS JOIN (VALUES
  ('PF_EMPLOYEE_RATE'), ('PF_EMPLOYER_RATE'), ('EPS_RATE'), ('EPS_CEILING'),
  ('PF_WAGE_CEILING'), ('EDLI_RATE'), ('EDLI_CEILING'), ('PF_ADMIN_CHARGE_RATE'),
  ('ESI_EMPLOYEE_RATE'), ('ESI_EMPLOYER_RATE'), ('ESI_GROSS_CEILING'), ('ESI_DISABILITY_CEILING'),
  ('CESS_RATE'), ('SECTION_80C_CAP'), ('SECTION_80D_CAP'), ('SECTION_80D_SENIOR_CAP')
) AS k(key);

-- Migrate taxRegimeConfig JSON as a single TAX_REGIME_CONFIG rule per StatutoryConfig row.
INSERT INTO "StatutoryRule" ("id", "key", "scope", "value", "effectiveFrom", "source", "createdAt")
SELECT
  gen_random_uuid()::text,
  'TAX_REGIME_CONFIG',
  'NATIONAL',
  sc."taxRegimeConfig",
  sc."effectiveFrom",
  COALESCE(sc."verifyNote", 'Migrated from StatutoryConfig'),
  sc."createdAt"
FROM "StatutoryConfig" sc;

-- Migrate PtSlabConfig rows into STATE-scoped PT_SLABS rules.
INSERT INTO "StatutoryRule" ("id", "key", "scope", "stateCode", "value", "effectiveFrom", "source", "createdAt")
SELECT
  gen_random_uuid()::text,
  'PT_SLABS',
  'STATE',
  pt."state",
  pt."slabs",
  pt."effectiveFrom",
  COALESCE(pt."verifyNote", 'Migrated from PtSlabConfig'),
  pt."createdAt"
FROM "PtSlabConfig" pt;
