-- CreateEnum
CREATE TYPE "AdjustmentType" AS ENUM ('ONE_TIME_EARNING', 'ONE_TIME_DEDUCTION', 'ARREAR', 'TDS_OVERRIDE');

-- CreateEnum
CREATE TYPE "AdjustmentSource" AS ENUM ('MANUAL', 'SYSTEM');

-- CreateTable
CREATE TABLE "PayrollOpeningBalance" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "financialYear" TEXT NOT NULL,
    "upToMonth" INTEGER NOT NULL,
    "grossEarnings" DECIMAL(14,2) NOT NULL,
    "taxableIncome" DECIMAL(14,2) NOT NULL,
    "tdsDeducted" DECIMAL(14,2) NOT NULL,
    "pfEmployee" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "vpf" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "esiEmployee" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "ptPaid" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "componentBreakup" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PayrollOpeningBalance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayrollAdjustment" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "payrollRunId" TEXT NOT NULL,
    "type" "AdjustmentType" NOT NULL,
    "componentCode" TEXT,
    "label" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "isTaxable" BOOLEAN NOT NULL DEFAULT true,
    "isPfApplicable" BOOLEAN NOT NULL DEFAULT false,
    "isEsiApplicable" BOOLEAN NOT NULL DEFAULT false,
    "reason" TEXT NOT NULL,
    "source" "AdjustmentSource" NOT NULL DEFAULT 'MANUAL',
    "arrearPeriodFrom" DATE,
    "arrearPeriodTo" DATE,
    "metadata" JSONB,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PayrollAdjustment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PayrollOpeningBalance_organizationId_idx" ON "PayrollOpeningBalance"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "PayrollOpeningBalance_employeeId_financialYear_key" ON "PayrollOpeningBalance"("employeeId", "financialYear");

-- CreateIndex
CREATE INDEX "PayrollAdjustment_payrollRunId_employeeId_idx" ON "PayrollAdjustment"("payrollRunId", "employeeId");

-- CreateIndex
CREATE INDEX "PayrollAdjustment_organizationId_idx" ON "PayrollAdjustment"("organizationId");

-- AddForeignKey
ALTER TABLE "PayrollOpeningBalance" ADD CONSTRAINT "PayrollOpeningBalance_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollOpeningBalance" ADD CONSTRAINT "PayrollOpeningBalance_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollAdjustment" ADD CONSTRAINT "PayrollAdjustment_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollAdjustment" ADD CONSTRAINT "PayrollAdjustment_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollAdjustment" ADD CONSTRAINT "PayrollAdjustment_payrollRunId_fkey" FOREIGN KEY ("payrollRunId") REFERENCES "PayrollRun"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollAdjustment" ADD CONSTRAINT "PayrollAdjustment_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "Employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;
