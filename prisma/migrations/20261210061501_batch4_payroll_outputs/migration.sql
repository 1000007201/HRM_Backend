-- CreateEnum
CREATE TYPE "PayslipPaymentStatus" AS ENUM ('PENDING', 'PAID', 'FAILED');

-- AlterTable
ALTER TABLE "Payslip" ADD COLUMN     "paymentStatus" "PayslipPaymentStatus" NOT NULL DEFAULT 'PENDING';

-- CreateTable
CREATE TABLE "TdsChallan" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "financialYear" TEXT NOT NULL,
    "month" INTEGER NOT NULL,
    "bsrCode" TEXT NOT NULL,
    "challanSerialNo" TEXT NOT NULL,
    "depositDate" DATE NOT NULL,
    "taxAmount" DECIMAL(14,2) NOT NULL,
    "surchargeAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "cessAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "interestAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "feeAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "totalAmount" DECIMAL(14,2) NOT NULL,
    "linkedRunIds" TEXT[],
    "notes" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TdsChallan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Form130Certificate" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "financialYear" TEXT NOT NULL,
    "partBPdfPath" TEXT,
    "partBGeneratedAt" TIMESTAMP(3),
    "partAPdfPath" TEXT,
    "partAUploadedAt" TIMESTAMP(3),
    "isPublished" BOOLEAN NOT NULL DEFAULT false,
    "publishedAt" TIMESTAMP(3),
    "publishedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Form130Certificate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TdsChallan_organizationId_financialYear_idx" ON "TdsChallan"("organizationId", "financialYear");

-- CreateIndex
CREATE UNIQUE INDEX "TdsChallan_organizationId_bsrCode_challanSerialNo_key" ON "TdsChallan"("organizationId", "bsrCode", "challanSerialNo");

-- CreateIndex
CREATE INDEX "Form130Certificate_organizationId_financialYear_idx" ON "Form130Certificate"("organizationId", "financialYear");

-- CreateIndex
CREATE UNIQUE INDEX "Form130Certificate_organizationId_employeeId_financialYear_key" ON "Form130Certificate"("organizationId", "employeeId", "financialYear");

-- AddForeignKey
ALTER TABLE "TdsChallan" ADD CONSTRAINT "TdsChallan_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Form130Certificate" ADD CONSTRAINT "Form130Certificate_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Form130Certificate" ADD CONSTRAINT "Form130Certificate_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
