// ESI monthly contribution file exporter — ESIC portal upload format.
// Version: 1.0.0
// verify: layout against current ESIC monthly contribution template.

import ExcelJS from "exceljs";

export const ESI_FILE_VERSION = "1.0.0";

export interface EsiEmployee {
  esicNumber: string | null;
  fullName: string;
  paidDays: number;
  totalMonthlyWages: number;
  employeeEsi: number;
  employerEsi: number;
  reasonCodeForZeroDays: string;
  lastWorkingDay: string | null; // ISO date for leavers
}

export interface EsiFileInput {
  month: number;
  year: number;
  employees: EsiEmployee[];
}

export interface EsiValidation {
  included: EsiEmployee[];
  missingEsicNumber: EsiEmployee[];
}

export const validateEsiFile = (input: EsiFileInput): EsiValidation => {
  const included: EsiEmployee[] = [];
  const missingEsicNumber: EsiEmployee[] = [];
  for (const emp of input.employees) {
    if (!emp.esicNumber) {
      missingEsicNumber.push(emp);
    } else {
      included.push(emp);
    }
  }
  return { included, missingEsicNumber };
};

// verify: ESIC upload CSV format — IP Number, IP Name, No of Days, Total Monthly Wages, Reason Code, Last Working Day
export const generateEsiCsv = (input: EsiFileInput): { csv: string; validation: EsiValidation; summary: { totalEmployeeEsi: number; totalEmployerEsi: number; totalWages: number } } => {
  const validation = validateEsiFile(input);

  const csvEscape = (val: string | number) => {
    const s = String(val);
    return s.includes(",") || s.includes('"') || s.includes("\n") ? `"${s.replace(/"/g, '""')}"` : s;
  };

  const headers = ["IP Number", "IP Name", "No of Days", "Total Monthly Wages", "Reason Code for zero workdays", "Last Working Day"];
  const lines = [headers.join(",")];

  let totalEmployeeEsi = 0;
  let totalEmployerEsi = 0;
  let totalWages = 0;

  for (const emp of validation.included) {
    lines.push([
      csvEscape(emp.esicNumber ?? ""),
      csvEscape(emp.fullName),
      emp.paidDays,
      Math.round(emp.totalMonthlyWages),
      csvEscape(emp.reasonCodeForZeroDays),
      csvEscape(emp.lastWorkingDay ?? ""),
    ].join(","));
    totalEmployeeEsi += emp.employeeEsi;
    totalEmployerEsi += emp.employerEsi;
    totalWages += emp.totalMonthlyWages;
  }

  return {
    csv: lines.join("\n"),
    validation,
    summary: { totalEmployeeEsi: Math.round(totalEmployeeEsi), totalEmployerEsi: Math.round(totalEmployerEsi), totalWages: Math.round(totalWages) },
  };
};
