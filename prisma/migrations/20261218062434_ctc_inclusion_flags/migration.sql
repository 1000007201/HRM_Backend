-- AlterTable
ALTER TABLE "PayrollSettings" ADD COLUMN     "ctcIncludesAdminCharge" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "ctcIncludesEdli" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "ctcIncludesEmployerEsi" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "ctcIncludesEmployerPf" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "ctcIncludesGratuity" BOOLEAN NOT NULL DEFAULT true;
