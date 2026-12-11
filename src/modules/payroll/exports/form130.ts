// Form 130 (Form 16) Part B — salary TDS certificate PDF.
// Tax year 2026-27 onwards: Form 130. Earlier: Form 16.
// Version: 1.0.0
// verify: layout and field names against the Income Tax Act 2025 / Rules 2026
// for Form 130, or the pre-2026 Form 16 format for earlier years.

import path from "node:path";
import pdfMake from "pdfmake";
import type { Content, TableCell } from "pdfmake/interfaces.js";
import { formatIndianCurrency } from "../payslip-pdf.js";
import { formNameForYear } from "./form138.js";

export const FORM130_VERSION = "1.0.0";

const ROBOTO_DIR = path.join(process.cwd(), "node_modules", "pdfmake", "build", "fonts", "Roboto");
pdfMake.setFonts({
  Roboto: {
    normal: path.join(ROBOTO_DIR, "Roboto-Regular.ttf"),
    bold: path.join(ROBOTO_DIR, "Roboto-Medium.ttf"),
    italics: path.join(ROBOTO_DIR, "Roboto-Italic.ttf"),
    bolditalics: path.join(ROBOTO_DIR, "Roboto-MediumItalic.ttf"),
  },
});
pdfMake.setUrlAccessPolicy(() => false);
pdfMake.setLocalAccessPolicy((filePath) => filePath.startsWith(ROBOTO_DIR));

export interface Form130PartBInput {
  orgName: string;
  orgTan: string | null;
  employeeName: string;
  pan: string; // full PAN — required on the statutory certificate
  financialYear: string;
  assessmentYear: string;
  taxRegime: string;

  // Salary breakup
  grossSalary: number;
  exemptions: { label: string; amount: number }[];
  totalExemptions: number;
  incomeChargeableUnderSalaries: number;

  // Deductions (old regime Chapter VI-A)
  deductions: { label: string; amount: number }[];
  totalDeductions: number;

  taxableIncome: number;
  taxOnTotalIncome: number;
  rebate: number;
  taxAfterRebate: number;
  surcharge: number;
  cess: number;
  totalTaxPayable: number;
  relief: number;
  netTaxPayable: number;

  // Quarter-wise or month-wise TDS
  tdsBreakdown: { period: string; amount: number }[];
  totalTdsDeducted: number;
}

export const generateForm130PartBPdf = async (input: Form130PartBInput): Promise<Buffer> => {
  const { certFormName } = formNameForYear(input.financialYear);
  const title = `${certFormName} — Part B`;

  const content: Content[] = [
    { text: title, style: "title" },
    { text: `[Certificate under ${formNameForYear(input.financialYear).sectionName} of the Income-tax Act]`, style: "subtitle" },
    { text: `Financial Year: ${input.financialYear}   Assessment Year: ${input.assessmentYear}`, margin: [0, 8, 0, 4] },
    { canvas: [{ type: "line", x1: 0, y1: 0, x2: 515, y2: 0, lineWidth: 1, lineColor: "#cccccc" }], margin: [0, 4, 0, 10] },

    {
      table: {
        widths: ["*", "*"],
        body: [
          [{ text: "Name of Employer", bold: true }, input.orgName],
          [{ text: "TAN of Employer", bold: true }, input.orgTan ?? "—"],
          [{ text: "Name of Employee", bold: true }, input.employeeName],
          [{ text: "PAN of Employee", bold: true }, input.pan],
          [{ text: "Tax Regime", bold: true }, input.taxRegime === "OLD" ? "Old Regime" : "New Regime"],
        ],
      },
      layout: "lightHorizontalLines",
      margin: [0, 0, 0, 14],
    },

    { text: "Details of Salary Paid and Tax Deducted", style: "sectionHeading" },
    salaryTable(input),

    { text: "Tax Computation", style: "sectionHeading" },
    taxTable(input),

    { text: "TDS Deducted — Period-wise Breakup", style: "sectionHeading" },
    tdsTable(input),

    {
      text: "This certificate is issued based on the salary paid and tax deducted as per the records of the employer.",
      italics: true, fontSize: 7, color: "#666666", margin: [0, 20, 0, 0],
    },
  ];

  const pdfDoc = pdfMake.createPdf({
    pageSize: "A4",
    pageMargins: [40, 40, 40, 60],
    defaultStyle: { font: "Roboto", fontSize: 9 },
    styles: {
      title: { fontSize: 14, bold: true, alignment: "center" },
      subtitle: { fontSize: 9, alignment: "center", margin: [0, 2, 0, 0] },
      sectionHeading: { fontSize: 10, bold: true, margin: [0, 14, 0, 4] },
    },
    footer: {
      text: `${certFormName} — Part B — Computer generated. Verification required.`,
      fontSize: 7, color: "#666666", alignment: "center", margin: [0, 10, 0, 0],
    },
    content,
  });

  return pdfDoc.getBuffer();
};

const row = (label: string, amount: number, bold = false): TableCell[] => [
  { text: label, bold },
  { text: formatIndianCurrency(amount), alignment: "right", bold },
];

const salaryTable = (input: Form130PartBInput): Content => ({
  table: {
    widths: ["*", "auto"],
    body: [
      row("Gross Salary", input.grossSalary, true),
      ...input.exemptions.map((e) => row(`  Less: ${e.label}`, e.amount)),
      row("Total Exemptions", input.totalExemptions, true),
      row("Income Chargeable Under the Head \"Salaries\"", input.incomeChargeableUnderSalaries, true),
    ],
  },
  layout: "lightHorizontalLines",
});

const taxTable = (input: Form130PartBInput): Content => ({
  table: {
    widths: ["*", "auto"],
    body: [
      row("Taxable Income", input.taxableIncome, true),
      row("Tax on Total Income", input.taxOnTotalIncome),
      row("Less: Rebate u/s 87A", input.rebate),
      row("Tax After Rebate", input.taxAfterRebate),
      row("Add: Surcharge", input.surcharge),
      row("Add: Health & Education Cess", input.cess),
      row("Total Tax Payable", input.totalTaxPayable, true),
      row("Less: Relief u/s 89", input.relief),
      row("Net Tax Payable", input.netTaxPayable, true),
      row("Total TDS Deducted", input.totalTdsDeducted, true),
    ],
  },
  layout: "lightHorizontalLines",
});

const tdsTable = (input: Form130PartBInput): Content => ({
  table: {
    widths: ["*", "auto"],
    body: [
      [{ text: "Period", bold: true }, { text: "TDS Amount", bold: true, alignment: "right" }],
      ...input.tdsBreakdown.map((t): TableCell[] => [t.period, { text: formatIndianCurrency(t.amount), alignment: "right" }]),
      row("Total", input.totalTdsDeducted, true),
    ],
  },
  layout: "lightHorizontalLines",
});
