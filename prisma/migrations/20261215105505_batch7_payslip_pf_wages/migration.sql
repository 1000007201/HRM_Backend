-- AlterTable
ALTER TABLE "Payslip" ADD COLUMN     "edliWages" DECIMAL(12,2),
ADD COLUMN     "epfWages" DECIMAL(12,2),
ADD COLUMN     "epsRate" DECIMAL(7,4),
ADD COLUMN     "epsWages" DECIMAL(12,2),
ADD COLUMN     "ncpDays" INTEGER,
ADD COLUMN     "pfRateEmployee" DECIMAL(7,4),
ADD COLUMN     "pfRateEmployer" DECIMAL(7,4);
