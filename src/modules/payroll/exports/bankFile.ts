// Bank transfer file exporter — streamed CSV, never stored to disk.
// Version: 1.0.0
// verify: column layout against your bank's specific bulk upload format.
// The default is a generic CSV; bank-specific templates can be added later.

import type { Prisma } from "../../../generated/prisma/client.js";

type PrismaDecimal = Prisma.Decimal;

export const BANK_FILE_VERSION = "1.0.0";

export interface BankFileEmployee {
  employeeCode: string | null;
  fullName: string;
  bankAccountNumber: string; // decrypted, in memory only
  bankIfsc: string | null;
  bankName: string | null;
  netPay: PrismaDecimal;
  paymentMode: string | null;
}

export interface BankFileInput {
  month: number;
  year: number;
  employees: BankFileEmployee[];
}

export interface BankFileValidation {
  included: BankFileEmployee[];
  excludedCash: BankFileEmployee[];
  excludedZeroNet: BankFileEmployee[];
  missingBankDetails: Array<{ employeeCode: string | null; fullName: string; reason: string }>;
}

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

export const validateBankFile = (input: BankFileInput): BankFileValidation => {
  const included: BankFileEmployee[] = [];
  const excludedCash: BankFileEmployee[] = [];
  const excludedZeroNet: BankFileEmployee[] = [];
  const missingBankDetails: BankFileValidation["missingBankDetails"] = [];

  for (const emp of input.employees) {
    const net = Number(emp.netPay.toString());

    if (emp.paymentMode === "CASH" || emp.paymentMode === "CHEQUE") {
      excludedCash.push(emp);
      continue;
    }
    if (net <= 0) {
      excludedZeroNet.push(emp);
      continue;
    }
    if (!emp.bankAccountNumber) {
      missingBankDetails.push({ employeeCode: emp.employeeCode, fullName: emp.fullName, reason: "No bank account on file" });
      continue;
    }
    if (!emp.bankIfsc) {
      missingBankDetails.push({ employeeCode: emp.employeeCode, fullName: emp.fullName, reason: "No IFSC code on file" });
      continue;
    }
    included.push(emp);
  }

  return { included, excludedCash, excludedZeroNet, missingBankDetails };
};

export const generateBankFileCsv = (input: BankFileInput): { csv: string; validation: BankFileValidation } => {
  const validation = validateBankFile(input);
  const narration = `Salary ${MONTH_NAMES[input.month - 1]} ${input.year}`;

  const csvEscape = (val: string | number) => {
    const s = String(val);
    return s.includes(",") || s.includes('"') || s.includes("\n") ? `"${s.replace(/"/g, '""')}"` : s;
  };

  const headers = ["Beneficiary Name", "Account Number", "IFSC", "Amount", "Narration", "Employee Code"];
  const lines = [headers.join(",")];

  for (const emp of validation.included) {
    lines.push([
      csvEscape(emp.fullName),
      csvEscape(emp.bankAccountNumber),
      csvEscape(emp.bankIfsc ?? ""),
      Number(emp.netPay.toString()).toFixed(2),
      csvEscape(narration),
      csvEscape(emp.employeeCode ?? ""),
    ].join(","));
  }

  return { csv: lines.join("\n"), validation };
};
