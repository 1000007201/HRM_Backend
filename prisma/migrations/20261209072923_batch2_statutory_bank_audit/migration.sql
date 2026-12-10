-- CreateEnum
CREATE TYPE "PaymentMode" AS ENUM ('BANK_TRANSFER', 'CHEQUE', 'CASH');

-- CreateEnum
CREATE TYPE "VpfType" AS ENUM ('NONE', 'PERCENT', 'AMOUNT');

-- CreateEnum
CREATE TYPE "ChangeRequestStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateTable
CREATE TABLE "EmployeeStatutoryInfo" (
    "id" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "panEncrypted" TEXT,
    "uanEncrypted" TEXT,
    "esicNumberEncrypted" TEXT,
    "bankAccountEncrypted" TEXT,
    "panLast4" TEXT,
    "uanLast4" TEXT,
    "esicNumberLast4" TEXT,
    "bankAccountLast4" TEXT,
    "panBlindIndex" TEXT,
    "bankIfsc" TEXT,
    "bankName" TEXT,
    "accountHolderName" TEXT,
    "paymentMode" "PaymentMode" NOT NULL DEFAULT 'BANK_TRANSFER',
    "fatherOrSpouseName" TEXT,
    "pfApplicable" BOOLEAN,
    "pfOnActualWages" BOOLEAN,
    "epsEligible" BOOLEAN,
    "esiApplicable" BOOLEAN,
    "ptApplicable" BOOLEAN,
    "vpfType" "VpfType" NOT NULL DEFAULT 'NONE',
    "vpfValue" DECIMAL(12,2),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmployeeStatutoryInfo_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "actorEmployeeId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BankChangeRequest" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "status" "ChangeRequestStatus" NOT NULL DEFAULT 'PENDING',
    "bankAccountEncrypted" TEXT,
    "bankAccountLast4" TEXT,
    "bankIfsc" TEXT,
    "bankName" TEXT,
    "accountHolderName" TEXT,
    "panEncrypted" TEXT,
    "panLast4" TEXT,
    "uanEncrypted" TEXT,
    "uanLast4" TEXT,
    "employeeNote" TEXT,
    "adminNote" TEXT,
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BankChangeRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "EmployeeStatutoryInfo_employeeId_key" ON "EmployeeStatutoryInfo"("employeeId");

-- CreateIndex
CREATE INDEX "EmployeeStatutoryInfo_organizationId_idx" ON "EmployeeStatutoryInfo"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "EmployeeStatutoryInfo_organizationId_panBlindIndex_key" ON "EmployeeStatutoryInfo"("organizationId", "panBlindIndex");

-- CreateIndex
CREATE INDEX "AuditLog_organizationId_idx" ON "AuditLog"("organizationId");

-- CreateIndex
CREATE INDEX "AuditLog_entityType_entityId_idx" ON "AuditLog"("entityType", "entityId");

-- CreateIndex
CREATE INDEX "AuditLog_actorEmployeeId_idx" ON "AuditLog"("actorEmployeeId");

-- CreateIndex
CREATE INDEX "BankChangeRequest_organizationId_idx" ON "BankChangeRequest"("organizationId");

-- CreateIndex
CREATE INDEX "BankChangeRequest_employeeId_idx" ON "BankChangeRequest"("employeeId");

-- CreateIndex
CREATE INDEX "BankChangeRequest_status_idx" ON "BankChangeRequest"("status");

-- AddForeignKey
ALTER TABLE "EmployeeStatutoryInfo" ADD CONSTRAINT "EmployeeStatutoryInfo_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeStatutoryInfo" ADD CONSTRAINT "EmployeeStatutoryInfo_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BankChangeRequest" ADD CONSTRAINT "BankChangeRequest_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BankChangeRequest" ADD CONSTRAINT "BankChangeRequest_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BankChangeRequest" ADD CONSTRAINT "BankChangeRequest_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "Employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;
