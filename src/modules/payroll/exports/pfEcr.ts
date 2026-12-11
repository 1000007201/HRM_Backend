// PF ECR (Electronic Challan cum Return) exporter — EPFO text format.
// Version: 1.0.0
// verify: layout against current EPFO ECR specification. Field order and
// separators may change; this implements the commonly documented format.

import { STATUTORY_COMPONENT_NAMES } from "../engine.js";

export const PF_ECR_VERSION = "1.0.0";

export interface PfEcrEmployee {
  uan: string | null;
  fullName: string;
  grossWages: number; // from payslip grossEarnings
  epfWages: number; // PF wage base (min(basic, ceiling) or actual)
  epsWages: number; // min(epfWages, EPS ceiling ₹15,000)
  edliWages: number; // min(epfWages, EDLI ceiling)
  employeePf: number; // EE share
  employerEps: number; // EPS portion
  employerEpfDiff: number; // EPF portion (ER PF - EPS)
  lopDays: number;
}

export interface PfEcrInput {
  employees: PfEcrEmployee[];
}

export interface PfEcrValidation {
  included: PfEcrEmployee[];
  missingUan: PfEcrEmployee[];
}

export interface PfSummary {
  account1: number; // EPF (EE + ER EPF diff)
  account2: number; // Admin charges (reported separately on challan)
  account10: number; // EPS total
  account21: number; // EDLI
  account22: number; // EDLI admin
  totalEmployees: number;
}

export const validatePfEcr = (input: PfEcrInput): PfEcrValidation => {
  const included: PfEcrEmployee[] = [];
  const missingUan: PfEcrEmployee[] = [];
  for (const emp of input.employees) {
    if (!emp.uan) {
      missingUan.push(emp);
    } else {
      included.push(emp);
    }
  }
  return { included, missingUan };
};

// verify: EPFO ECR text format — pipe-separated, one member per line.
// UAN#Name#Gross#EPFWages#EPSWages#EDLIWages#EEShare#EPSShare#ERShare(EPF-EPS)#NCPDays#Refund
export const generatePfEcrText = (input: PfEcrInput): { text: string; validation: PfEcrValidation; summary: PfSummary } => {
  const validation = validatePfEcr(input);

  const lines: string[] = [];
  let totalEeEpf = 0;
  let totalErEpfDiff = 0;
  let totalEps = 0;

  for (const emp of validation.included) {
    const fields = [
      emp.uan ?? "",
      emp.fullName.toUpperCase(),
      Math.round(emp.grossWages),
      Math.round(emp.epfWages),
      Math.round(emp.epsWages),
      Math.round(emp.edliWages),
      Math.round(emp.employeePf),
      Math.round(emp.employerEps),
      Math.round(emp.employerEpfDiff),
      emp.lopDays,
      0, // refund
    ];
    lines.push(fields.join("#"));
    totalEeEpf += Math.round(emp.employeePf);
    totalErEpfDiff += Math.round(emp.employerEpfDiff);
    totalEps += Math.round(emp.employerEps);
  }

  const summary: PfSummary = {
    account1: totalEeEpf + totalErEpfDiff,
    account2: 0, // admin charges — computed on challan, not in ECR
    account10: totalEps,
    account21: 0, // EDLI — computed from wages on challan
    account22: 0, // EDLI admin
    totalEmployees: validation.included.length,
  };

  return { text: lines.join("\n"), validation, summary };
};
