import type { PrismaClient } from "../../generated/prisma/client.js";
import { AppError } from "../../core/errors.js";
import { decrypt } from "../../core/crypto.js";
import { STATUTORY_COMPONENT_NAMES } from "./engine.js";
import { financialYearFor } from "./taxSlabs.js";
import { writeAuditLog } from "../employees/auditLog.service.js";
import { generateForm130PartBPdf, type Form130PartBInput } from "./exports/form130.js";
import { formNameForYear } from "./exports/form138.js";
import { savePayslipPdf, getAbsolutePdfPath } from "./payslip-storage.js";

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;

export const generateForm130PartB = async (
  prisma: PrismaClient,
  params: { organizationId: string; employeeId: string; financialYear: string; actorEmployeeId: string },
): Promise<{ pdfBuffer: Buffer; fileName: string }> => {
  const { organizationId, employeeId, financialYear, actorEmployeeId } = params;
  const startYear = Number(financialYear.split("-")[0]);
  const assessmentYear = `${startYear + 1}-${startYear + 2}`;

  const [employee, org] = await Promise.all([
    prisma.employee.findFirst({
      where: { id: employeeId, organizationId },
      select: {
        fullName: true,
        statutoryInfo: { select: { panEncrypted: true } },
        taxDeclarations: { where: { financialYear }, select: { regime: true, section80C: true, section80D: true, hraExemption: true, otherDeductions: true } },
      },
    }),
    prisma.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { name: true } }),
  ]);
  if (!employee) throw new AppError(404, "NOT_FOUND", "Employee not found");

  const pan = employee.statutoryInfo?.panEncrypted ? decrypt(employee.statutoryInfo.panEncrypted) : null;
  if (!pan) throw new AppError(400, "VALIDATION", "Employee PAN is required for Form 130/16 generation");

  const taxDecl = employee.taxDeclarations[0];
  const regime = taxDecl?.regime ?? "NEW";

  // Fetch all payslips for the FY
  const payslips = await prisma.payslip.findMany({
    where: {
      employeeId,
      payrollRun: {
        organizationId,
        status: { in: ["APPROVED", "PAID"] },
        OR: [
          { year: startYear, month: { gte: 4 } },
          { year: startYear + 1, month: { lte: 3 } },
        ],
      },
    },
    include: { components: true, payrollRun: { select: { month: true, year: true } } },
    orderBy: [{ payrollRun: { year: "asc" } }, { payrollRun: { month: "asc" } }],
  });

  // Get opening balance
  const ob = await prisma.payrollOpeningBalance.findUnique({
    where: { employeeId_financialYear: { employeeId, financialYear } },
  });

  let grossSalary = ob ? ob.grossEarnings.toNumber() : 0;
  let totalTds = ob ? ob.tdsDeducted.toNumber() : 0;
  const tdsBreakdown: { period: string; amount: number }[] = [];

  if (ob && ob.tdsDeducted.toNumber() > 0) {
    tdsBreakdown.push({ period: `Opening Balance (up to month ${ob.upToMonth})`, amount: ob.tdsDeducted.toNumber() });
  }

  for (const ps of payslips) {
    grossSalary += ps.grossEarnings.toNumber();
    const tds = ps.components.filter((c) => c.name === STATUTORY_COMPONENT_NAMES.TDS).reduce((s, c) => s + c.amount.toNumber(), 0);
    totalTds += tds;
    const monthName = MONTH_NAMES[ps.payrollRun.month - 1] ?? String(ps.payrollRun.month);
    tdsBreakdown.push({ period: `${monthName} ${ps.payrollRun.year}`, amount: tds });
  }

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
  const incomeChargeableUnderSalaries = grossSalary - totalExemptions;
  const taxableIncome = Math.max(0, incomeChargeableUnderSalaries - totalDeductions);

  const input: Form130PartBInput = {
    orgName: org.name,
    orgTan: null, // verify: add TAN to org/payroll settings
    employeeName: employee.fullName,
    pan,
    financialYear,
    assessmentYear,
    taxRegime: regime,
    grossSalary,
    exemptions,
    totalExemptions,
    incomeChargeableUnderSalaries,
    deductions,
    totalDeductions,
    taxableIncome,
    taxOnTotalIncome: 0, // simplified — actual tax computation figures from engine
    rebate: 0,
    taxAfterRebate: 0,
    surcharge: 0,
    cess: 0,
    totalTaxPayable: 0,
    relief: 0,
    netTaxPayable: 0,
    tdsBreakdown,
    totalTdsDeducted: totalTds,
  };

  const pdfBuffer = await generateForm130PartBPdf(input);

  // Store the cert record
  await prisma.form130Certificate.upsert({
    where: { organizationId_employeeId_financialYear: { organizationId, employeeId, financialYear } },
    create: { organizationId, employeeId, financialYear, partBPdfPath: `form130/${financialYear}/${employeeId}.pdf`, partBGeneratedAt: new Date() },
    update: { partBPdfPath: `form130/${financialYear}/${employeeId}.pdf`, partBGeneratedAt: new Date() },
  });

  await writeAuditLog(prisma, {
    organizationId, actorEmployeeId,
    action: "export.form130_part_b",
    entityType: "Form130Certificate", entityId: `${employeeId}-${financialYear}`,
    metadata: { employeeId, financialYear },
  });

  const { certFormName } = formNameForYear(financialYear);
  return { pdfBuffer, fileName: `${certFormName.replace(/\s+/g, "-")}-Part-B-${employee.fullName.replace(/\s+/g, "-")}-${financialYear}.pdf` };
};

export const publishForm130 = async (
  prisma: PrismaClient,
  params: { organizationId: string; financialYear: string; actorEmployeeId: string },
) => {
  const { organizationId, financialYear, actorEmployeeId } = params;

  const updated = await prisma.form130Certificate.updateMany({
    where: { organizationId, financialYear, partBGeneratedAt: { not: null } },
    data: { isPublished: true, publishedAt: new Date(), publishedById: actorEmployeeId },
  });

  await writeAuditLog(prisma, {
    organizationId, actorEmployeeId,
    action: "form130.publish",
    entityType: "Form130Certificate", entityId: financialYear,
    metadata: { financialYear, publishedCount: updated.count },
  });

  return { publishedCount: updated.count };
};

export const getForm130ForEmployee = async (
  prisma: PrismaClient,
  params: { organizationId: string; employeeId: string; financialYear: string; requestingEmployeeId: string; requestingRole: string },
) => {
  const { organizationId, employeeId, financialYear, requestingEmployeeId, requestingRole } = params;

  if (requestingRole !== "ADMIN" && requestingEmployeeId !== employeeId) {
    throw new AppError(403, "FORBIDDEN", "You may only view your own Form 130/16");
  }

  const cert = await prisma.form130Certificate.findUnique({
    where: { organizationId_employeeId_financialYear: { organizationId, employeeId, financialYear } },
  });
  if (!cert) throw new AppError(404, "NOT_FOUND", "Certificate not found");

  if (requestingRole !== "ADMIN" && !cert.isPublished) {
    throw new AppError(403, "FORBIDDEN", "Certificate has not been published yet");
  }

  return cert;
};

export const listForm130Certificates = async (
  prisma: PrismaClient,
  params: { organizationId: string; financialYear: string },
) => {
  return prisma.form130Certificate.findMany({
    where: { organizationId: params.organizationId, financialYear: params.financialYear },
    include: { employee: { select: { fullName: true, employeeCode: true } } },
    orderBy: { employee: { fullName: "asc" } },
  });
};
