-- CreateEnum
CREATE TYPE "PfBase" AS ENUM ('STATUTORY_CEILING', 'ACTUAL_WAGES', 'CUSTOM_CAP');

-- CreateEnum
CREATE TYPE "EsiMode" AS ENUM ('AUTO', 'EXEMPT');

-- AlterTable
ALTER TABLE "EmployeeStatutoryInfo" ADD COLUMN     "customCapOverride" DECIMAL(12,2),
ADD COLUMN     "employeePfBaseOverride" "PfBase",
ADD COLUMN     "employerPfBaseOverride" "PfBase",
ADD COLUMN     "esiExemptReason" TEXT,
ADD COLUMN     "esiMode" "EsiMode" NOT NULL DEFAULT 'AUTO',
ADD COLUMN     "isPersonWithDisability" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "pfExcludedDeclared" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "pfExcludedDeclaredDate" DATE,
ADD COLUMN     "pfOptOutReason" TEXT;

-- AlterTable
ALTER TABLE "PayrollSettings" ADD COLUMN     "customCapAmount" DECIMAL(12,2),
ADD COLUMN     "employeePfBase" "PfBase" NOT NULL DEFAULT 'STATUTORY_CEILING',
ADD COLUMN     "employerPfBase" "PfBase" NOT NULL DEFAULT 'STATUTORY_CEILING';

-- AlterTable
ALTER TABLE "SalaryComponent" ADD COLUMN     "isPfApplicable" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "StatutoryConfig" ADD COLUMN     "esiDisabilityCeiling" DECIMAL(10,2) NOT NULL DEFAULT 25000;

-- CreateTable
CREATE TABLE "EsiCoveragePeriod" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "periodKey" TEXT NOT NULL,
    "covered" BOOLEAN NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EsiCoveragePeriod_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EsiCoveragePeriod_organizationId_idx" ON "EsiCoveragePeriod"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "EsiCoveragePeriod_employeeId_periodKey_key" ON "EsiCoveragePeriod"("employeeId", "periodKey");

-- AddForeignKey
ALTER TABLE "EsiCoveragePeriod" ADD CONSTRAINT "EsiCoveragePeriod_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EsiCoveragePeriod" ADD CONSTRAINT "EsiCoveragePeriod_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Data migration: sync legacy pfCeiling boolean to new PfBase enum fields.
-- pfCeiling=true (default) → STATUTORY_CEILING (already the default, no-op).
-- pfCeiling=false → ACTUAL_WAGES for both employee and employer.
UPDATE "PayrollSettings"
SET "employeePfBase" = 'ACTUAL_WAGES'::"PfBase",
    "employerPfBase" = 'ACTUAL_WAGES'::"PfBase"
WHERE "pfCeiling" = false;

-- Data migration: existing pfOnActualWages per-employee overrides → employeePfBaseOverride.
-- pfOnActualWages=true means the employee was set to uncapped wages.
UPDATE "EmployeeStatutoryInfo"
SET "employeePfBaseOverride" = 'ACTUAL_WAGES'::"PfBase",
    "employerPfBaseOverride" = 'ACTUAL_WAGES'::"PfBase"
WHERE "pfOnActualWages" = true;

-- Set isPfApplicable=true for Basic and DA salary components.
UPDATE "SalaryComponent"
SET "isPfApplicable" = true
WHERE UPPER("code") IN ('BASIC', 'DA');
