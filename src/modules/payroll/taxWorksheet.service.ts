import type { PrismaClient } from "../../generated/prisma/client.js";
import { AppError } from "../../core/errors.js";
import { STATUTORY_COMPONENT_NAMES } from "./engine.js";
import { financialYearFor, monthsRemainingInFy, computeAnnualTax } from "./taxSlabs.js";
import { getStatutoryRatesForPeriod } from "./statutoryConfig.service.js";
import { getYtdFigures } from "./ytd.js";
import { D, ZERO, round2, roundTds } from "./rounding.js";

export interface TaxWorksheetOutput {
  financialYear: string;
  assessmentYear: string;
  taxRegime: string;

  projectedAnnualGrossSalary: number;
  exemptions: { label: string; amount: number }[];
  totalExemptions: number;
  incomeChargeableUnderSalaries: number;

  deductions: { label: string; amount: number }[];
  totalDeductions: number;
  taxableIncome: number;

  taxOnTotalIncome: number;
  rebate: number;
  taxAfterRebate: number;
  surcharge: number;
  cess: number;
  totalTaxPayable: number;

  tdsSoFar: number;
  remainingTax: number;
  monthsRemaining: number;
  expectedMonthlyTds: number;
}

export const getTaxWorksheet = async (
  prisma: PrismaClient,
  params: { organizationId: string; employeeId: string; requestingEmployeeId: string; requestingRole: string },
): Promise<TaxWorksheetOutput> => {
  const { organizationId, employeeId, requestingEmployeeId, requestingRole } = params;

  if (requestingRole !== "ADMIN" && requestingEmployeeId !== employeeId) {
    throw new AppError(403, "FORBIDDEN", "You may only view your own tax worksheet");
  }

  const employee = await prisma.employee.findFirst({ where: { id: employeeId, organizationId } });
  if (!employee) throw new AppError(404, "NOT_FOUND", "Employee not found");

  const now = new Date();
  const currentMonth = now.getMonth() + 1;
  const currentYear = now.getFullYear();
  const fy = financialYearFor(currentMonth, currentYear);
  const startYear = Number(fy.split("-")[0]);
  const assessmentYear = `${startYear + 1}-${startYear + 2}`;
  const monthsLeft = monthsRemainingInFy(currentMonth);

  // Get current salary structure
  const structure = await prisma.salaryStructure.findFirst({
    where: { employeeId, effectiveTo: null },
    include: { components: { include: { component: true } } },
  });
  if (!structure) throw new AppError(400, "VALIDATION", "No active salary structure found");

  const monthlyGross = structure.components
    .filter((c) => c.component.componentType === "EARNING")
    .reduce((sum, c) => sum + c.monthlyAmount.toNumber(), 0);

  // Get YTD figures
  const ytd = await getYtdFigures(prisma, { organizationId, employeeId, month: currentMonth, year: currentYear });
  const ytdEarnings = Number(ytd.ytdEarnings.toString());
  const ytdTds = Number(ytd.ytdTdsDeducted.toString());

  // Project annual gross
  const projectedAnnualGross = ytdEarnings + monthlyGross * monthsLeft;

  // Get tax declaration
  const taxDecl = await prisma.employeeTaxDeclaration.findUnique({
    where: { employeeId_financialYear: { employeeId, financialYear: fy } },
  });
  const regime = taxDecl?.regime ?? "NEW";

  const exemptions: { label: string; amount: number }[] = [];
  const deductions: { label: string; amount: number }[] = [];

  if (regime === "OLD") {
    if (taxDecl?.hraExemption && taxDecl.hraExemption.toNumber() > 0) {
      exemptions.push({ label: "HRA Exemption", amount: taxDecl.hraExemption.toNumber() });
    }
    if (taxDecl?.section80C && taxDecl.section80C.toNumber() > 0) {
      deductions.push({ label: "Section 80C", amount: taxDecl.section80C.toNumber() });
    }
    if (taxDecl?.section80D && taxDecl.section80D.toNumber() > 0) {
      deductions.push({ label: "Section 80D", amount: taxDecl.section80D.toNumber() });
    }
    if (taxDecl?.otherDeductions && taxDecl.otherDeductions.toNumber() > 0) {
      deductions.push({ label: "Other Deductions", amount: taxDecl.otherDeductions.toNumber() });
    }
  }

  const totalExemptions = exemptions.reduce((s, e) => s + e.amount, 0);
  const totalDeductions = deductions.reduce((s, d) => s + d.amount, 0);
  const incomeChargeableUnderSalaries = projectedAnnualGross - totalExemptions;
  const taxableIncome = Math.max(0, incomeChargeableUnderSalaries - totalDeductions);

  // Compute tax using the engine's tax computation
  const periodDate = new Date(Date.UTC(currentYear, currentMonth - 1, 1));
  const statutoryRates = await getStatutoryRatesForPeriod(prisma, periodDate);
  const regimeConfig = statutoryRates.tds.regimes[regime as "OLD" | "NEW"];
  const cessRate = D(statutoryRates.tds.cessRate.toString());
  const annualTax = computeAnnualTax(D(taxableIncome), regimeConfig, cessRate);
  const totalTaxPayable = roundTds(annualTax).toNumber();

  const remainingTax = Math.max(0, totalTaxPayable - ytdTds);
  const expectedMonthlyTds = monthsLeft > 0 ? Math.round(remainingTax / monthsLeft) : 0;

  return {
    financialYear: fy,
    assessmentYear,
    taxRegime: regime,
    projectedAnnualGrossSalary: Math.round(projectedAnnualGross),
    exemptions,
    totalExemptions,
    incomeChargeableUnderSalaries: Math.round(incomeChargeableUnderSalaries),
    deductions,
    totalDeductions,
    taxableIncome: Math.round(taxableIncome),
    taxOnTotalIncome: totalTaxPayable,
    rebate: 0, // simplified — full breakdown requires passing through applyRebate/applySurcharge
    taxAfterRebate: totalTaxPayable,
    surcharge: 0,
    cess: 0,
    totalTaxPayable,
    tdsSoFar: Math.round(ytdTds),
    remainingTax: Math.round(remainingTax),
    monthsRemaining: monthsLeft,
    expectedMonthlyTds,
  };
};
