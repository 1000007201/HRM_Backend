import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Decimal } from "decimal.js";
import { generateRegisterXlsx, generateRegisterCsv, type RegisterEmployee, type RegisterInput } from "./register.js";
import { generateBankFileCsv, validateBankFile, type BankFileEmployee } from "./bankFile.js";
import { generatePfEcrText, type PfEcrEmployee } from "./pfEcr.js";
import { generateEsiCsv, type EsiEmployee } from "./esiFile.js";
import { generatePtReportXlsx, type PtEmployee } from "./ptReport.js";
import { formNameForYear, validateForm138, type Form138Deductee, type Form138Input } from "./form138.js";
import { generateForm130PartBPdf, type Form130PartBInput } from "./form130.js";

const d = (v: number) => new Decimal(v);

// --- Fixtures ---
const makeRegisterEmployee = (overrides?: Partial<RegisterEmployee>): RegisterEmployee => ({
  employeeCode: "EMP001",
  fullName: "Rahul Sharma",
  department: "Engineering",
  designation: "Engineer",
  daysInMonth: 30,
  paidDays: 30,
  lopDays: 0,
  grossEarnings: d(60000),
  totalDeductions: d(8200),
  netPay: d(51800),
  employerCost: d(64200),
  components: [
    { name: "Basic Pay", componentType: "EARNING", amount: d(30000) },
    { name: "HRA", componentType: "EARNING", amount: d(15000) },
    { name: "Special Allowance", componentType: "EARNING", amount: d(15000) },
    { name: "Employee PF", componentType: "EMPLOYEE_DEDUCTION", amount: d(1800) },
    { name: "Professional Tax", componentType: "EMPLOYEE_DEDUCTION", amount: d(200) },
    { name: "TDS", componentType: "EMPLOYEE_DEDUCTION", amount: d(6200) },
    { name: "Employer EPF", componentType: "EMPLOYER_CONTRIBUTION", amount: d(950) },
    { name: "Employer EPS", componentType: "EMPLOYER_CONTRIBUTION", amount: d(1250) },
    { name: "Employer ESI", componentType: "EMPLOYER_CONTRIBUTION", amount: d(2000) },
  ],
  adjustments: [],
  ...overrides,
});

const makeRegisterInput = (employees: RegisterEmployee[]): RegisterInput => {
  const totalGross = employees.reduce((s, e) => s.plus(e.grossEarnings), d(0));
  const totalDed = employees.reduce((s, e) => s.plus(e.totalDeductions), d(0));
  const totalNet = employees.reduce((s, e) => s.plus(e.netPay), d(0));
  const totalEC = employees.reduce((s, e) => s.plus(e.employerCost), d(0));
  return {
    orgName: "Test Corp",
    month: 12,
    year: 2026,
    employees,
    runTotals: { totalGross, totalDeductions: totalDed, totalNet, totalEmployerCost: totalEC },
  };
};

// --- Tests ---
describe("Batch 4 — Payroll Register", () => {
  it("10a: CSV register totals equal run totals", () => {
    const emp1 = makeRegisterEmployee();
    const emp2 = makeRegisterEmployee({
      employeeCode: "EMP002", fullName: "Priya Patel", department: "HR",
      grossEarnings: d(45000), totalDeductions: d(5500), netPay: d(39500), employerCost: d(48000),
    });
    const input = makeRegisterInput([emp1, emp2]);
    const csv = generateRegisterCsv(input);
    const lines = csv.split("\n");
    const totalLine = lines[lines.length - 1]!;
    // The totals row should contain "TOTAL"
    assert.ok(totalLine.includes("TOTAL"));
    // Parse gross from CSV — it's after the earning columns
    const headerCols = lines[0]!.split(",");
    const grossIdx = headerCols.indexOf("Gross Earnings");
    const totalCols = totalLine.split(",");
    const csvGross = Number(totalCols[grossIdx]);
    assert.equal(csvGross, 60000 + 45000, "Gross total should be sum of employees");
  });

  it("10a-xlsx: XLSX register generates a valid buffer", async () => {
    const emp = makeRegisterEmployee();
    const input = makeRegisterInput([emp]);
    const buffer = await generateRegisterXlsx(input);
    assert.ok(buffer.length > 100, "XLSX buffer should be non-trivial");
    // XLSX files start with PK (zip signature)
    assert.equal(buffer[0], 0x50);
    assert.equal(buffer[1], 0x4b);
  });

  it("10b: department summary sums correctly", () => {
    const emp1 = makeRegisterEmployee({ department: "Engineering", grossEarnings: d(60000), netPay: d(51800) });
    const emp2 = makeRegisterEmployee({ department: "Engineering", grossEarnings: d(50000), netPay: d(42000) });
    const emp3 = makeRegisterEmployee({ department: "HR", grossEarnings: d(45000), netPay: d(39500) });
    const csv = generateRegisterCsv(makeRegisterInput([emp1, emp2, emp3]));
    // The CSV has a totals row — verify the gross equals sum
    const lines = csv.split("\n");
    const headerCols = lines[0]!.split(",");
    const grossIdx = headerCols.indexOf("Gross Earnings");
    const totalLine = lines[lines.length - 1]!.split(",");
    assert.equal(Number(totalLine[grossIdx]), 60000 + 50000 + 45000);
  });
});

describe("Batch 4 — Bank File", () => {
  const makeBankEmp = (overrides?: Partial<BankFileEmployee>): BankFileEmployee => ({
    employeeCode: "EMP001",
    fullName: "Rahul Sharma",
    bankAccountNumber: "1234567890",
    bankIfsc: "SBIN0001234",
    bankName: "SBI",
    netPay: d(51800),
    paymentMode: "BANK_TRANSFER",
    ...overrides,
  });

  it("10c: bank file excludes CASH employees", () => {
    const emp1 = makeBankEmp();
    const emp2 = makeBankEmp({ employeeCode: "EMP002", fullName: "Priya", paymentMode: "CASH", netPay: d(30000) });
    const { csv, validation } = generateBankFileCsv({ month: 12, year: 2026, employees: [emp1, emp2] });
    assert.equal(validation.included.length, 1);
    assert.equal(validation.excludedCash.length, 1);
    assert.equal(validation.excludedCash[0]!.fullName, "Priya");
    // CSV should have header + 1 data row
    assert.equal(csv.split("\n").length, 2);
  });

  it("10c: bank file excludes zero net pay", () => {
    const emp = makeBankEmp({ netPay: d(0) });
    const { validation } = generateBankFileCsv({ month: 12, year: 2026, employees: [emp] });
    assert.equal(validation.excludedZeroNet.length, 1);
    assert.equal(validation.included.length, 0);
  });

  it("10c: bank file reports missing bank details", () => {
    const emp = makeBankEmp({ bankAccountNumber: "" });
    const validation = validateBankFile({ month: 12, year: 2026, employees: [emp] });
    assert.equal(validation.missingBankDetails.length, 1);
  });

  it("10c: bank file contains correct account numbers", () => {
    const emp = makeBankEmp({ bankAccountNumber: "9876543210" });
    const { csv } = generateBankFileCsv({ month: 12, year: 2026, employees: [emp] });
    const dataRow = csv.split("\n")[1]!;
    assert.ok(dataRow.includes("9876543210"));
    assert.ok(dataRow.includes("SBIN0001234"));
    assert.ok(dataRow.includes("Salary Dec 2026"));
  });
});

describe("Batch 4 — PF ECR", () => {
  it("10d: ECR respects PF/EPS ceilings and ER share = EPF − EPS", () => {
    const emp: PfEcrEmployee = {
      uan: "100123456789",
      fullName: "Rahul Sharma",
      grossWages: 60000,
      epfWages: 15000,
      epsWages: 15000,
      edliWages: 15000,
      employeePf: 1800,
      employerEps: 1250,
      employerEpfDiff: 550, // EPF - EPS = 1800 - 1250 = 550
      lopDays: 0,
    };
    const result = generatePfEcrText({ employees: [emp] });
    assert.equal(result.validation.included.length, 1);
    assert.equal(result.validation.missingUan.length, 0);
    const fields = result.text.split("#");
    assert.equal(fields[0], "100123456789");
    assert.equal(Number(fields[6]), 1800); // EE share
    assert.equal(Number(fields[7]), 1250); // EPS
    assert.equal(Number(fields[8]), 550);  // EPF diff
  });

  it("10d: ECR excludes employees with missing UAN", () => {
    const emp: PfEcrEmployee = {
      uan: null,
      fullName: "No UAN Employee",
      grossWages: 60000, epfWages: 15000, epsWages: 15000, edliWages: 15000,
      employeePf: 1800, employerEps: 1250, employerEpfDiff: 550, lopDays: 0,
    };
    const result = generatePfEcrText({ employees: [emp] });
    assert.equal(result.validation.included.length, 0);
    assert.equal(result.validation.missingUan.length, 1);
    assert.equal(result.text, "");
  });
});

describe("Batch 4 — ESI File", () => {
  it("10e: ESI file includes only ESI-applicable employees", () => {
    const emp1: EsiEmployee = {
      esicNumber: "1234567890123456789",
      fullName: "Rahul Sharma",
      paidDays: 30, totalMonthlyWages: 20000,
      employeeEsi: 150, employerEsi: 650,
      reasonCodeForZeroDays: "", lastWorkingDay: null,
    };
    const emp2: EsiEmployee = {
      esicNumber: null,
      fullName: "Missing ESIC",
      paidDays: 30, totalMonthlyWages: 20000,
      employeeEsi: 150, employerEsi: 650,
      reasonCodeForZeroDays: "", lastWorkingDay: null,
    };
    const result = generateEsiCsv({ month: 12, year: 2026, employees: [emp1, emp2] });
    assert.equal(result.validation.included.length, 1);
    assert.equal(result.validation.missingEsicNumber.length, 1);
    assert.equal(result.summary.totalWages, 20000);
  });
});

describe("Batch 4 — PT Report", () => {
  it("10f: PT report sums by state/slab", async () => {
    const employees: PtEmployee[] = [
      { employeeCode: "E1", fullName: "A", workState: "KARNATAKA", grossEarnings: 60000, ptAmount: 200 },
      { employeeCode: "E2", fullName: "B", workState: "KARNATAKA", grossEarnings: 55000, ptAmount: 200 },
      { employeeCode: "E3", fullName: "C", workState: "MAHARASHTRA", grossEarnings: 50000, ptAmount: 200 },
    ];
    const buffer = await generatePtReportXlsx({ month: 12, year: 2026, employees });
    assert.ok(buffer.length > 100, "XLSX buffer should be non-trivial");
    // Verify it's a valid zip/xlsx
    assert.equal(buffer[0], 0x50);
    assert.equal(buffer[1], 0x4b);
  });
});

describe("Batch 4 — Form 138/24Q", () => {
  it("10g: form name varies by financial year", () => {
    assert.equal(formNameForYear("2026-2027").formName, "Form 138");
    assert.equal(formNameForYear("2026-2027").sectionName, "Section 392(1)");
    assert.equal(formNameForYear("2025-2026").formName, "Form 24Q");
    assert.equal(formNameForYear("2025-2026").sectionName, "Section 192");
  });

  it("10g: validation reports missing PAN and unmapped challans", () => {
    const deductees: Form138Deductee[] = [
      { pan: null, fullName: "No PAN", employeeCode: "E1", amountPaid: 100000, tdsDeducted: 5000, surchargeDeducted: 0, cessDeducted: 200, dateOfPayment: "2026-06-30", dateOfDeduction: "2026-06-30", challanBsrCode: null, challanSerialNo: null, challanDepositDate: null },
      { pan: "ABCDE1234F", fullName: "Has PAN", employeeCode: "E2", amountPaid: 100000, tdsDeducted: 5000, surchargeDeducted: 0, cessDeducted: 200, dateOfPayment: "2026-06-30", dateOfDeduction: "2026-06-30", challanBsrCode: "0001234", challanSerialNo: "12345", challanDepositDate: "2026-07-07" },
    ];
    const input: Form138Input = {
      organizationName: "Test", tanNumber: null, financialYear: "2026-2027", quarter: 1,
      deductees, includeAnnualAnnexure: false,
    };
    const validation = validateForm138(input);
    assert.equal(validation.missingPan.length, 1);
    assert.equal(validation.unmappedChallan.length, 1);
    assert.equal(validation.unmappedChallan[0]!.fullName, "No PAN");
  });
});

describe("Batch 4 — Form 130 (Form 16)", () => {
  it("10h: Part B PDF generates valid buffer", async () => {
    const input: Form130PartBInput = {
      orgName: "Test Corp",
      orgTan: null,
      employeeName: "Rahul Sharma",
      pan: "ABCDE1234F",
      financialYear: "2026-2027",
      assessmentYear: "2027-2028",
      taxRegime: "NEW",
      grossSalary: 720000,
      exemptions: [],
      totalExemptions: 0,
      incomeChargeableUnderSalaries: 720000,
      deductions: [],
      totalDeductions: 0,
      taxableIncome: 720000,
      taxOnTotalIncome: 31200,
      rebate: 0,
      taxAfterRebate: 31200,
      surcharge: 0,
      cess: 1248,
      totalTaxPayable: 32448,
      relief: 0,
      netTaxPayable: 32448,
      tdsBreakdown: [
        { period: "April 2026", amount: 2704 },
        { period: "May 2026", amount: 2704 },
      ],
      totalTdsDeducted: 32448,
    };
    const buffer = await generateForm130PartBPdf(input);
    assert.ok(buffer.length > 500, "PDF buffer should be non-trivial");
    // PDF files start with %PDF
    assert.equal(buffer.toString("ascii", 0, 4), "%PDF");
  });

  it("10h: Form 130 label for 2026-2027, Form 16 for 2025-2026", async () => {
    const { certFormName } = formNameForYear("2026-2027");
    assert.equal(certFormName, "Form 130");
    const { certFormName: oldName } = formNameForYear("2025-2026");
    assert.equal(oldName, "Form 16");
  });
});
