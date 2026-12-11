// Professional Tax report exporter — state-wise summary + employee sheet.
// Version: 1.0.0

import ExcelJS from "exceljs";

export const PT_REPORT_VERSION = "1.0.0";

export interface PtEmployee {
  employeeCode: string | null;
  fullName: string;
  workState: string;
  grossEarnings: number;
  ptAmount: number;
}

export interface PtReportInput {
  month: number;
  year: number;
  employees: PtEmployee[];
}

interface SlabBucket {
  ptAmount: number;
  count: number;
  total: number;
}

export const generatePtReportXlsx = async (input: PtReportInput): Promise<Buffer> => {
  const { month, year, employees } = input;
  const wb = new ExcelJS.Workbook();

  // Group by state
  const byState = new Map<string, PtEmployee[]>();
  for (const emp of employees) {
    const state = emp.workState || "(Unknown)";
    const list = byState.get(state) ?? [];
    list.push(emp);
    byState.set(state, list);
  }

  // State-wise summary sheet
  const summaryWs = wb.addWorksheet("State Summary");
  const sumHeaders = ["State", "Employee Count", "Total PT"];
  const sumHeaderRow = summaryWs.addRow(sumHeaders);
  sumHeaderRow.font = { bold: true };

  let grandTotal = 0;
  let grandCount = 0;
  for (const [state, emps] of byState) {
    const total = emps.reduce((s, e) => s + e.ptAmount, 0);
    summaryWs.addRow([state, emps.length, total]);
    grandTotal += total;
    grandCount += emps.length;
  }
  const totalRow = summaryWs.addRow(["TOTAL", grandCount, grandTotal]);
  totalRow.font = { bold: true };
  summaryWs.columns.forEach((col) => { col.width = 20; });

  // Per-state slab breakdown sheet
  for (const [state, emps] of byState) {
    const slabMap = new Map<number, SlabBucket>();
    for (const emp of emps) {
      const bucket = slabMap.get(emp.ptAmount) ?? { ptAmount: emp.ptAmount, count: 0, total: 0 };
      bucket.count++;
      bucket.total += emp.ptAmount;
      slabMap.set(emp.ptAmount, bucket);
    }
    const slabWs = wb.addWorksheet(`${state} Slabs`);
    const slabHeaders = ["PT Slab Amount", "Employee Count", "Total PT"];
    const slabHeaderRow = slabWs.addRow(slabHeaders);
    slabHeaderRow.font = { bold: true };
    for (const bucket of [...slabMap.values()].sort((a, b) => a.ptAmount - b.ptAmount)) {
      slabWs.addRow([bucket.ptAmount, bucket.count, bucket.total]);
    }
    slabWs.columns.forEach((col) => { col.width = 18; });
  }

  // Employee detail sheet
  const detailWs = wb.addWorksheet("Employee Detail");
  const detailHeaders = ["Emp Code", "Employee Name", "State", "Gross Earnings", "PT Amount"];
  const detailHeaderRow = detailWs.addRow(detailHeaders);
  detailHeaderRow.font = { bold: true };
  for (const emp of employees) {
    detailWs.addRow([emp.employeeCode ?? "", emp.fullName, emp.workState, emp.grossEarnings, emp.ptAmount]);
  }
  detailWs.columns.forEach((col) => { col.width = 18; });
  detailWs.getColumn(2).width = 24;

  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf);
};
