// Payroll Register exporter — XLSX + CSV
// Version: 1.0.0
// verify: column layout matches your company's register format; adjust as needed.

import ExcelJS from "exceljs";
import type { Prisma } from "../../../generated/prisma/client.js";
import { D, ZERO, type Decimal } from "../rounding.js";

type PrismaDecimal = Prisma.Decimal;
import { STATUTORY_COMPONENT_NAMES } from "../engine.js";
import { formatIndianCurrency } from "../payslip-pdf.js";

export const REGISTER_VERSION = "1.0.0";

export interface RegisterEmployee {
  employeeCode: string | null;
  fullName: string;
  department: string | null;
  designation: string | null;
  daysInMonth: number;
  paidDays: number;
  lopDays: number;
  grossEarnings: PrismaDecimal;
  totalDeductions: PrismaDecimal;
  netPay: PrismaDecimal;
  employerCost: PrismaDecimal;
  components: Array<{ name: string; componentType: string; amount: PrismaDecimal }>;
  adjustments: Array<{ label: string; type: string; amount: PrismaDecimal }>;
}

export interface RegisterInput {
  orgName: string;
  month: number;
  year: number;
  employees: RegisterEmployee[];
  runTotals: { totalGross: PrismaDecimal; totalDeductions: PrismaDecimal; totalNet: PrismaDecimal; totalEmployerCost: PrismaDecimal };
}

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

const toNum = (d: PrismaDecimal | Decimal): number => Number(d.toString());

const collectAllComponentNames = (employees: RegisterEmployee[]): { earnings: string[]; deductions: string[]; employer: string[] } => {
  const earningSet = new Set<string>();
  const deductionSet = new Set<string>();
  const employerSet = new Set<string>();
  for (const emp of employees) {
    for (const c of emp.components) {
      if (c.componentType === "EARNING") earningSet.add(c.name);
      else if (c.componentType === "EMPLOYEE_DEDUCTION") deductionSet.add(c.name);
      else if (c.componentType === "EMPLOYER_CONTRIBUTION") employerSet.add(c.name);
    }
  }
  return { earnings: [...earningSet], deductions: [...deductionSet], employer: [...employerSet] };
};

export const generateRegisterXlsx = async (input: RegisterInput): Promise<Buffer> => {
  const { orgName, month, year, employees, runTotals } = input;
  const { earnings, deductions, employer } = collectAllComponentNames(employees);

  const wb = new ExcelJS.Workbook();

  // --- Sheet 1: Employee-wise register ---
  const ws = wb.addWorksheet("Payroll Register");

  const headers = [
    "S.No", "Emp Code", "Employee Name", "Department", "Designation",
    "Days in Month", "Paid Days", "LOP Days",
    ...earnings, "Adjustments",
    "Gross Earnings",
    ...deductions,
    "Total Deductions", "Net Pay",
    ...employer,
    "Employer Cost",
  ];

  const headerRow = ws.addRow(headers);
  headerRow.font = { bold: true };
  headerRow.alignment = { horizontal: "center" };

  const totals: number[] = new Array(headers.length).fill(0);

  for (let i = 0; i < employees.length; i++) {
    const emp = employees[i]!;
    const compMap = new Map<string, number>();
    for (const c of emp.components) compMap.set(c.name, toNum(c.amount));
    const adjTotal = emp.adjustments.reduce((s, a) => s + toNum(a.amount), 0);

    const row: (string | number)[] = [
      i + 1,
      emp.employeeCode ?? "",
      emp.fullName,
      emp.department ?? "",
      emp.designation ?? "",
      emp.daysInMonth,
      emp.paidDays,
      emp.lopDays,
      ...earnings.map((name) => compMap.get(name) ?? 0),
      adjTotal,
      toNum(emp.grossEarnings),
      ...deductions.map((name) => compMap.get(name) ?? 0),
      toNum(emp.totalDeductions),
      toNum(emp.netPay),
      ...employer.map((name) => compMap.get(name) ?? 0),
      toNum(emp.employerCost),
    ];
    ws.addRow(row);

    // Accumulate totals (skip S.No/code/name/dept/desig columns).
    for (let j = 5; j < row.length; j++) {
      if (typeof row[j] === "number") totals[j] = (totals[j] ?? 0) + (row[j] as number);
    }
  }

  // Totals row
  const totalsRow: (string | number)[] = ["", "", "TOTAL", "", "", ...totals.slice(5)];
  const totalExcelRow = ws.addRow(totalsRow);
  totalExcelRow.font = { bold: true };

  ws.columns.forEach((col) => { col.width = 14; });
  ws.getColumn(3).width = 24;

  // --- Sheet 2: Department-wise summary ---
  const deptWs = wb.addWorksheet("Department Summary");
  const deptMap = new Map<string, { count: number; gross: number; deductions: number; net: number; employerCost: number }>();
  for (const emp of employees) {
    const dept = emp.department ?? "(Unassigned)";
    const existing = deptMap.get(dept) ?? { count: 0, gross: 0, deductions: 0, net: 0, employerCost: 0 };
    existing.count++;
    existing.gross += toNum(emp.grossEarnings);
    existing.deductions += toNum(emp.totalDeductions);
    existing.net += toNum(emp.netPay);
    existing.employerCost += toNum(emp.employerCost);
    deptMap.set(dept, existing);
  }

  const deptHeaders = ["Department", "Employees", "Gross Earnings", "Total Deductions", "Net Pay", "Employer Cost"];
  const deptHeaderRow = deptWs.addRow(deptHeaders);
  deptHeaderRow.font = { bold: true };

  let deptTotals = { count: 0, gross: 0, deductions: 0, net: 0, employerCost: 0 };
  for (const [dept, data] of deptMap) {
    deptWs.addRow([dept, data.count, data.gross, data.deductions, data.net, data.employerCost]);
    deptTotals.count += data.count;
    deptTotals.gross += data.gross;
    deptTotals.deductions += data.deductions;
    deptTotals.net += data.net;
    deptTotals.employerCost += data.employerCost;
  }
  const deptTotalRow = deptWs.addRow(["TOTAL", deptTotals.count, deptTotals.gross, deptTotals.deductions, deptTotals.net, deptTotals.employerCost]);
  deptTotalRow.font = { bold: true };
  deptWs.columns.forEach((col) => { col.width = 18; });

  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf);
};

export const generateRegisterCsv = (input: RegisterInput): string => {
  const { employees, runTotals } = input;
  const { earnings, deductions, employer } = collectAllComponentNames(employees);

  const headers = [
    "S.No", "Emp Code", "Employee Name", "Department", "Designation",
    "Days in Month", "Paid Days", "LOP Days",
    ...earnings, "Adjustments",
    "Gross Earnings",
    ...deductions,
    "Total Deductions", "Net Pay",
    ...employer,
    "Employer Cost",
  ];

  const csvEscape = (val: string | number) => {
    const s = String(val);
    return s.includes(",") || s.includes('"') || s.includes("\n") ? `"${s.replace(/"/g, '""')}"` : s;
  };

  const lines = [headers.map(csvEscape).join(",")];
  const totals: number[] = new Array(headers.length).fill(0);

  for (let i = 0; i < employees.length; i++) {
    const emp = employees[i]!;
    const compMap = new Map<string, number>();
    for (const c of emp.components) compMap.set(c.name, toNum(c.amount));
    const adjTotal = emp.adjustments.reduce((s, a) => s + toNum(a.amount), 0);

    const row: (string | number)[] = [
      i + 1,
      emp.employeeCode ?? "",
      emp.fullName,
      emp.department ?? "",
      emp.designation ?? "",
      emp.daysInMonth,
      emp.paidDays,
      emp.lopDays,
      ...earnings.map((name) => compMap.get(name) ?? 0),
      adjTotal,
      toNum(emp.grossEarnings),
      ...deductions.map((name) => compMap.get(name) ?? 0),
      toNum(emp.totalDeductions),
      toNum(emp.netPay),
      ...employer.map((name) => compMap.get(name) ?? 0),
      toNum(emp.employerCost),
    ];
    lines.push(row.map(csvEscape).join(","));
    for (let j = 5; j < row.length; j++) {
      if (typeof row[j] === "number") totals[j] = (totals[j] ?? 0) + (row[j] as number);
    }
  }

  const totalRow: (string | number)[] = ["", "", "TOTAL", "", "", ...totals.slice(5)];
  lines.push(totalRow.map(csvEscape).join(","));
  return lines.join("\n");
};
