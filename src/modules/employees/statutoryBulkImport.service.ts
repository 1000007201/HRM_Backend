import type { PrismaClient } from "../../generated/prisma/client.js";
import { upsertStatutoryInfo } from "./statutoryInfo.service.js";
import {
  panSchema, uanSchema, esicSchema, ifscSchema, bankAccountSchema,
  paymentModeSchema,
} from "./statutoryValidation.js";

export interface CsvRow {
  employeeCode?: string;
  email?: string;
  pan?: string;
  uan?: string;
  esicNumber?: string;
  bankAccount?: string;
  bankIfsc?: string;
  bankName?: string;
  accountHolderName?: string;
  paymentMode?: string;
  fatherOrSpouseName?: string;
}

export interface ValidationError {
  row: number;
  field: string;
  message: string;
}

export interface DryRunResult {
  valid: number;
  errors: ValidationError[];
  rows: Array<{ row: number; employeeId: string | null; matched: boolean; fields: Record<string, string | undefined> }>;
}

const tryParse = <T>(schema: { safeParse: (v: unknown) => { success: boolean; data?: T; error?: { issues: Array<{ message: string }> } } }, value: string | undefined): { value: T | undefined; error: string | null } => {
  if (!value || value.trim() === "") return { value: undefined, error: null };
  const result = schema.safeParse(value);
  if (result.success) return { value: result.data, error: null };
  return { value: undefined, error: result.error?.issues[0]?.message ?? "Invalid" };
};

export const parseCsvText = (text: string): CsvRow[] => {
  const lines = text.trim().split(/\r?\n/);
  if (lines.length < 2) return [];
  const headers = lines[0]!.split(",").map((h) => h.trim().replace(/^"|"$/g, ""));
  return lines.slice(1).map((line) => {
    const values = line.split(",").map((v) => v.trim().replace(/^"|"$/g, ""));
    const row: Record<string, string> = {};
    headers.forEach((h, i) => { if (values[i]) row[h] = values[i]!; });
    return row as CsvRow;
  });
};

export const dryRunImport = async (
  prisma: PrismaClient,
  params: { organizationId: string; rows: CsvRow[] },
): Promise<DryRunResult> => {
  const { organizationId, rows } = params;
  const errors: ValidationError[] = [];
  const resultRows: DryRunResult["rows"] = [];

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const rowNum = i + 2; // 1-indexed, +1 for header

    if (!row.employeeCode && !row.email) {
      errors.push({ row: rowNum, field: "employeeCode/email", message: "Either employeeCode or email is required" });
      resultRows.push({ row: rowNum, employeeId: null, matched: false, fields: {} });
      continue;
    }

    const employee = await prisma.employee.findFirst({
      where: {
        organizationId,
        OR: [
          ...(row.employeeCode ? [{ employeeCode: row.employeeCode }] : []),
          ...(row.email ? [{ email: row.email.toLowerCase() }] : []),
        ],
      },
      select: { id: true },
    });

    if (!employee) {
      errors.push({ row: rowNum, field: "employeeCode/email", message: `No employee found matching ${row.employeeCode || row.email}` });
      resultRows.push({ row: rowNum, employeeId: null, matched: false, fields: {} });
      continue;
    }

    const fields: Record<string, string | undefined> = {};
    const validate = (field: string, schema: Parameters<typeof tryParse>[0], value: string | undefined) => {
      const { value: parsed, error } = tryParse(schema, value);
      if (error) errors.push({ row: rowNum, field, message: error });
      else if (parsed !== undefined) fields[field] = String(parsed);
    };

    validate("pan", panSchema, row.pan);
    validate("uan", uanSchema, row.uan);
    validate("esicNumber", esicSchema, row.esicNumber);
    validate("bankAccount", bankAccountSchema, row.bankAccount);
    validate("bankIfsc", ifscSchema, row.bankIfsc);
    if (row.bankName) fields.bankName = row.bankName;
    if (row.accountHolderName) fields.accountHolderName = row.accountHolderName;
    if (row.paymentMode) {
      const pm = tryParse(paymentModeSchema, row.paymentMode.toUpperCase());
      if (pm.error) errors.push({ row: rowNum, field: "paymentMode", message: pm.error });
      else if (pm.value) fields.paymentMode = pm.value;
    }
    if (row.fatherOrSpouseName) fields.fatherOrSpouseName = row.fatherOrSpouseName;

    resultRows.push({ row: rowNum, employeeId: employee.id, matched: true, fields });
  }

  return { valid: resultRows.filter((r) => r.matched).length, errors, rows: resultRows };
};

export const commitImport = async (
  prisma: PrismaClient,
  params: { organizationId: string; actorEmployeeId: string; dryRunResult: DryRunResult },
): Promise<{ imported: number }> => {
  const { organizationId, actorEmployeeId, dryRunResult } = params;
  let imported = 0;

  for (const row of dryRunResult.rows) {
    if (!row.matched || !row.employeeId) continue;
    const hasErrors = dryRunResult.errors.some((e) => e.row === row.row);
    if (hasErrors) continue;

    await upsertStatutoryInfo(prisma, {
      organizationId,
      employeeId: row.employeeId,
      actorEmployeeId,
      pan: row.fields.pan,
      uan: row.fields.uan,
      esicNumber: row.fields.esicNumber,
      bankAccount: row.fields.bankAccount,
      bankIfsc: row.fields.bankIfsc,
      bankName: row.fields.bankName,
      accountHolderName: row.fields.accountHolderName,
      paymentMode: row.fields.paymentMode as "BANK_TRANSFER" | "CHEQUE" | "CASH" | undefined,
      fatherOrSpouseName: row.fields.fatherOrSpouseName,
    });
    imported++;
  }

  return { imported };
};

export const CSV_TEMPLATE = "employeeCode,email,pan,uan,esicNumber,bankAccount,bankIfsc,bankName,accountHolderName,paymentMode,fatherOrSpouseName\n";
