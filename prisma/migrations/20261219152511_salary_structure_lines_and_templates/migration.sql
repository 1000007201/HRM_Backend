-- AlterTable
ALTER TABLE "SalaryStructureComponent" ADD COLUMN     "lineBaseComponentId" TEXT,
ADD COLUMN     "lineCalcType" "CalcType",
ADD COLUMN     "lineValue" DECIMAL(12,2);

-- CreateTable
CREATE TABLE "SalaryTemplate" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SalaryTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SalaryTemplateLine" (
    "id" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "componentId" TEXT NOT NULL,
    "calcType" "CalcType" NOT NULL,
    "value" DECIMAL(12,2),
    "baseComponentId" TEXT,

    CONSTRAINT "SalaryTemplateLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SalaryTemplate_organizationId_name_key" ON "SalaryTemplate"("organizationId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "SalaryTemplateLine_templateId_componentId_key" ON "SalaryTemplateLine"("templateId", "componentId");

-- AddForeignKey
ALTER TABLE "SalaryTemplate" ADD CONSTRAINT "SalaryTemplate_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalaryTemplateLine" ADD CONSTRAINT "SalaryTemplateLine_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "SalaryTemplate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalaryTemplateLine" ADD CONSTRAINT "SalaryTemplateLine_componentId_fkey" FOREIGN KEY ("componentId") REFERENCES "SalaryComponent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
