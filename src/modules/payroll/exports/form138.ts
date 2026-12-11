// Form 138 (24Q) quarterly salary TDS data exporter.
// Tax year 2026-27 onwards: Form 138 / Section 392(1).
// Earlier years: 24Q / Section 192.
// Version: 1.0.0
// verify: column layout against the official return preparation utility's import format.

import ExcelJS from "exceljs";

export const FORM138_VERSION = "1.0.0";

export interface Form138Deductee {
  pan: string | null; // full PAN — Form 138 requires it
  fullName: string;
  employeeCode: string | null;
  amountPaid: number; // salary paid in the quarter
  tdsDeducted: number;
  surchargeDeducted: number;
  cessDeducted: number;
  dateOfPayment: string; // ISO date of last payment in the quarter
  dateOfDeduction: string;
  challanBsrCode: string | null;
  challanSerialNo: string | null;
  challanDepositDate: string | null;
}

export interface Form138Input {
  organizationName: string;
  tanNumber: string | null;
  financialYear: string;
  quarter: 1 | 2 | 3 | 4;
  deductees: Form138Deductee[];
  includeAnnualAnnexure: boolean;
  annualSalaryDetails?: Form138AnnualDetail[];
}

export interface Form138AnnualDetail {
  pan: string | null;
  fullName: string;
  grossSalary: number;
  exemptions: number;
  deductionsUnderChapterVIA: number;
  taxableIncome: number;
  taxComputed: number;
  rebate: number;
  surcharge: number;
  cess: number;
  totalTax: number;
  tdsDeducted: number;
  taxRegime: string;
}

export interface Form138Validation {
  missingPan: Array<{ fullName: string; employeeCode: string | null }>;
  unmappedChallan: Array<{ fullName: string; tdsDeducted: number }>;
  challanMismatch: Array<{ challanKey: string; challanAmount: number; deductedAmount: number }>;
}

export const formNameForYear = (financialYear: string): { formName: string; sectionName: string; certFormName: string } => {
  const startYear = Number(financialYear.split("-")[0]);
  if (startYear >= 2026) {
    return { formName: "Form 138", sectionName: "Section 392(1)", certFormName: "Form 130" };
  }
  return { formName: "Form 24Q", sectionName: "Section 192", certFormName: "Form 16" };
};

export const validateForm138 = (input: Form138Input): Form138Validation => {
  const missingPan: Form138Validation["missingPan"] = [];
  const unmappedChallan: Form138Validation["unmappedChallan"] = [];

  for (const d of input.deductees) {
    if (!d.pan) missingPan.push({ fullName: d.fullName, employeeCode: d.employeeCode });
    if (d.tdsDeducted > 0 && !d.challanBsrCode) unmappedChallan.push({ fullName: d.fullName, tdsDeducted: d.tdsDeducted });
  }

  // Check challan amount vs TDS deducted totals per challan
  const challanTotals = new Map<string, { challanAmount: number; deductedTotal: number }>();
  for (const d of input.deductees) {
    if (d.challanBsrCode && d.challanSerialNo) {
      const key = `${d.challanBsrCode}-${d.challanSerialNo}`;
      const existing = challanTotals.get(key) ?? { challanAmount: 0, deductedTotal: 0 };
      existing.deductedTotal += d.tdsDeducted + d.surchargeDeducted + d.cessDeducted;
      challanTotals.set(key, existing);
    }
  }

  const challanMismatch: Form138Validation["challanMismatch"] = [];
  // challan amounts would be populated from TdsChallan records if available

  return { missingPan, unmappedChallan, challanMismatch };
};

export const generateForm138Xlsx = async (input: Form138Input): Promise<Buffer> => {
  const { formName, sectionName } = formNameForYear(input.financialYear);
  const wb = new ExcelJS.Workbook();

  // Deductee sheet
  const ws = wb.addWorksheet(`${formName} Q${input.quarter}`);
  const headers = [
    "S.No", "PAN of Deductee", "Name of Deductee", "Employee Code",
    `Amount Paid (${sectionName})`, "TDS Deducted", "Surcharge", "Education Cess",
    "Date of Payment", "Date of Deduction",
    "BSR Code of Challan", "Challan Serial No", "Date of Challan Deposit",
  ];
  const headerRow = ws.addRow(headers);
  headerRow.font = { bold: true };

  for (let i = 0; i < input.deductees.length; i++) {
    const d = input.deductees[i]!;
    ws.addRow([
      i + 1, d.pan ?? "PANNOTAVBL", d.fullName, d.employeeCode ?? "",
      d.amountPaid, d.tdsDeducted, d.surchargeDeducted, d.cessDeducted,
      d.dateOfPayment, d.dateOfDeduction,
      d.challanBsrCode ?? "", d.challanSerialNo ?? "", d.challanDepositDate ?? "",
    ]);
  }
  ws.columns.forEach((col) => { col.width = 16; });
  ws.getColumn(3).width = 24;

  // Q4 annual salary details annexure
  if (input.includeAnnualAnnexure && input.annualSalaryDetails) {
    const annWs = wb.addWorksheet("Annual Salary Details");
    const annHeaders = [
      "S.No", "PAN", "Name", "Gross Salary", "Exemptions",
      "Deductions (Ch VI-A)", "Taxable Income", "Tax Computed",
      "Rebate u/s 87A", "Surcharge", "Cess", "Total Tax",
      "TDS Deducted", "Tax Regime",
    ];
    const annHeaderRow = annWs.addRow(annHeaders);
    annHeaderRow.font = { bold: true };
    for (let i = 0; i < input.annualSalaryDetails.length; i++) {
      const d = input.annualSalaryDetails[i]!;
      annWs.addRow([
        i + 1, d.pan ?? "PANNOTAVBL", d.fullName, d.grossSalary, d.exemptions,
        d.deductionsUnderChapterVIA, d.taxableIncome, d.taxComputed,
        d.rebate, d.surcharge, d.cess, d.totalTax,
        d.tdsDeducted, d.taxRegime,
      ]);
    }
    annWs.columns.forEach((col) => { col.width = 16; });
    annWs.getColumn(3).width = 24;
  }

  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf);
};
