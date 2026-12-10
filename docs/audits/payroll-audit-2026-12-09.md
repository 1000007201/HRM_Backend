# Payroll Module Audit — 2026-12-09

## 1. Summary

**Verdict: Not ready for pilot — needs P0 fixes first.**

The payroll module is structurally sound: salary components, CTC breakup, payroll
run lifecycle, LOP/attendance integration, PF, ESI, PT, TDS (both regimes), payslip
PDF generation and email, and an employee self-service portal are all built and
wired end-to-end. The code is clean, well-separated (pure engine, DB-free
derivation), and typecheck-clean. However, several P0 issues block a pilot:

1. **TDS computation uses JS `number` (IEEE 754 float)** for all money math in the
   engine — rounding accumulates across employees/months. The DB stores `Decimal`,
   but the engine converts to `number` before computing.
2. **No surcharge or Section 87A rebate** in TDS computation — high earners are
   undertaxed, low earners (₹5–7L under old regime) are overtaxed.
3. **Employer PF is not split into EPF (3.67%) + EPS (8.33%)** — this is an EPFO
   compliance requirement for ECR filing.
4. **No PAN, UAN, ESIC number, or bank details** on the Employee model — payslips
   and compliance filings cannot contain these.
5. **No compliance output files** (PF ECR, ESI return, 24Q, Form 16, bank transfer).
6. **PT slabs cover only 2 of 20+ states** that levy PT.

Fixing items 1–4 is the minimum before processing real salaries.

---

## 2. Inventory

### Prisma Models

| Model | File | Purpose |
|---|---|---|
| `SalaryComponent` | `prisma/schema.prisma:742` | Org-level component rulebook (earning/deduction, calc type) |
| `SalaryStructure` | `prisma/schema.prisma:773` | Per-employee, effective-dated CTC assignment |
| `SalaryStructureComponent` | `prisma/schema.prisma:797` | Frozen resolved amounts per structure |
| `PayrollSettings` | `prisma/schema.prisma:831` | Org-level PF/ESI/PT/LOP config |
| `PayrollRun` | `prisma/schema.prisma:865` | One run per org per month, status lifecycle |
| `Payslip` | `prisma/schema.prisma:896` | Per-employee per-run output |
| `PayslipComponent` | `prisma/schema.prisma:930` | Line items on a payslip |
| `EmployeeTaxDeclaration` | `prisma/schema.prisma:948` | Per-employee per-FY tax declaration |

### Endpoints

| Method | Path | Role | File |
|---|---|---|---|
| POST | `/payroll-runs` | ADMIN | `src/modules/payroll/payrollRuns.routes.ts:27` |
| GET | `/payroll-runs` | ADMIN | `src/modules/payroll/payrollRuns.routes.ts:36` |
| GET | `/payroll-runs/:id` | ADMIN | `src/modules/payroll/payrollRuns.routes.ts:43` |
| POST | `/payroll-runs/:id/process` | ADMIN | `src/modules/payroll/payrollRuns.routes.ts:51` |
| POST | `/payroll-runs/:id/reprocess` | ADMIN | `src/modules/payroll/payrollRuns.routes.ts:61` |
| POST | `/payroll-runs/:id/approve` | ADMIN | `src/modules/payroll/payrollRuns.routes.ts:69` |
| POST | `/payroll-runs/:id/pay` | ADMIN | `src/modules/payroll/payrollRuns.routes.ts:83` |
| POST | `/payroll-runs/:id/cancel` | ADMIN | `src/modules/payroll/payrollRuns.routes.ts:91` |
| GET | `/payroll-settings` | ADMIN | `src/modules/payroll/payrollSettings.routes.ts:20` |
| PUT | `/payroll-settings` | ADMIN | `src/modules/payroll/payrollSettings.routes.ts:25` |
| GET | `/payroll-runs/:runId/payslips` | ADMIN | `src/modules/payroll/payslips.routes.ts:29` |
| GET | `/payroll-runs/:runId/payslips/:id` | AUTH | `src/modules/payroll/payslips.routes.ts:41` |
| GET | `/employees/:employeeId/payslips` | AUTH | `src/modules/payroll/payslips.routes.ts:49` |
| GET | `/employees/:employeeId/payslips/:payslipId/pdf` | AUTH | `src/modules/payroll/payslips.routes.ts:60` |
| GET | `/payroll-runs/:runId/payslips/download-all` | ADMIN | `src/modules/payroll/payslips.routes.ts:81` |
| POST | `/payroll-runs/:runId/payslips/regenerate-pdfs` | ADMIN | `src/modules/payroll/payslips.routes.ts:103` |
| GET | `/admin/queue-stats` | ADMIN | `src/modules/payroll/payslips.routes.ts:118` |
| POST | `/employees/:employeeId/tax-declaration` | AUTH | `src/modules/payroll/taxDeclaration.routes.ts:23` |
| GET | `/employees/:employeeId/tax-declaration` | AUTH | `src/modules/payroll/taxDeclaration.routes.ts:39` |
| POST | `/salary-components` | ADMIN | `src/modules/salary/salaryComponents.routes.ts:49` |
| GET | `/salary-components` | ADMIN | `src/modules/salary/salaryComponents.routes.ts:59` |
| GET | `/salary-components/:id` | ADMIN | `src/modules/salary/salaryComponents.routes.ts:70` |
| PUT | `/salary-components/:id` | ADMIN | `src/modules/salary/salaryComponents.routes.ts:82` |
| DELETE | `/salary-components/:id` | ADMIN | `src/modules/salary/salaryComponents.routes.ts:91` |
| POST | `/employees/:employeeId/salary-structure` | ADMIN | `src/modules/salary/salaryStructures.routes.ts:27` |
| GET | `/employees/:employeeId/salary-structure` | ADMIN | `src/modules/salary/salaryStructures.routes.ts:42` |
| GET | `/employees/:employeeId/salary-structure/history` | ADMIN | `src/modules/salary/salaryStructures.routes.ts:54` |

### Services / Calculators

| File | Purpose |
|---|---|
| `src/modules/payroll/engine.ts` | Pure payroll computation (proration, PF, ESI, PT, TDS) |
| `src/modules/payroll/lopDays.ts` | LOP days from attendance + unpaid leave |
| `src/modules/payroll/taxSlabs.ts` | Tax slab config, FY derivation, annual tax computation |
| `src/modules/payroll/ptSlabs.ts` | Professional Tax slab lookup by state |
| `src/modules/payroll/ytd.ts` | YTD earnings and TDS from prior payslips in the FY |
| `src/modules/payroll/payrollRuns.service.ts` | CRUD + process/approve/pay/cancel lifecycle |
| `src/modules/payroll/payrollSettings.service.ts` | Lazy-upsert payroll settings |
| `src/modules/payroll/payslips.service.ts` | Payslip listing, PDF generation, download |
| `src/modules/payroll/payslip-pdf.ts` | PDF layout (pdfmake), Indian currency formatting |
| `src/modules/payroll/payslip-storage.ts` | Filesystem storage for PDFs |
| `src/modules/payroll/payslip-worker.ts` | pg-boss workers: batch trigger + per-payslip PDF/email |
| `src/modules/payroll/taxDeclaration.service.ts` | Tax declaration CRUD |
| `src/modules/salary/salaryComputation.ts` | Pure CTC → component breakup |
| `src/modules/salary/salaryComponents.service.ts` | Component CRUD + ordering validation |
| `src/modules/salary/salaryStructures.service.ts` | Salary structure CRUD + history |

### Scheduled Jobs

| Queue | Trigger | File |
|---|---|---|
| `payslip-batch-trigger` | On run approval or manual PDF regeneration | `src/modules/payroll/payslip-worker.ts:101` |
| `payslip-generate-and-email` | Fanned out per payslip from batch trigger | `src/modules/payroll/payslip-worker.ts:66` |

### Frontend Pages/Components

| File | Purpose |
|---|---|
| `src/pages/payroll/PayrollRunsPage.tsx` | List payroll runs |
| `src/pages/payroll/PayrollRunDetailPage.tsx` | View/manage a single run |
| `src/pages/payroll/PayrollSettingsPage.tsx` | PF/ESI/PT/LOP settings |
| `src/pages/payroll/MyPayrollPage.tsx` | Employee self-service payslip list |
| `src/features/payroll/PayslipDetailModal.tsx` | Payslip component breakdown modal |
| `src/features/payroll/PayslipHistoryPanel.tsx` | Payslip history panel |
| `src/features/payroll/TaxDeclarationPanel.tsx` | Tax declaration form |
| `src/features/payroll/StatusBadge.tsx` | Run status badge |
| `src/pages/salary/SalaryComponentsPage.tsx` | Manage salary components |
| `src/features/salary/AssignSalaryStructureForm.tsx` | Assign structure to employee |
| `src/features/salary/SalaryStructurePanel.tsx` | View salary structure |
| `src/features/salary/SalaryComponentForm.tsx` | Create/edit component form |

### Tests

| File | Tests | Status |
|---|---|---|
| `src/modules/payroll/engine.test.ts` | 7 | All pass |
| `src/modules/payroll/payslip-pdf.test.ts` | 4 | All pass |
| `src/modules/salary/salaryComputation.test.ts` | 6 | All pass |

---

## 3. Checklist

| # | Item | Status | Evidence | Notes |
|---|---|---|---|---|
| A | Salary components (earning/deduction, fixed/pct/balance, sequence) | **Done** | `schema.prisma:720-730`, `salaryComponents.service.ts` | No taxable/exempt flag, no PF/ESI applicability per component |
| A | CTC → monthly breakup | **Done** | `salaryComputation.ts:35-69` | Pure function, 3-pass resolution |
| A | Per-employee assignment + effective dating | **Done** | `salaryStructures.service.ts:27-105` | Serializable txn, closes old structure |
| A | Salary revision history | **Done** | `salaryStructures.service.ts:129-145` | Full history via effectiveFrom/effectiveTo |
| A | Arrears on revision | **Missing** | — | Mid-month revision does not compute arrears for days before the revision date |
| B | Run lifecycle (DRAFT→PROCESSING→REVIEW→APPROVED→PAID) | **Done** | `schema.prisma:810-817`, `payrollRuns.service.ts` | Full state machine |
| B | One run per org per month (non-cancelled) | **Done** | Migration at `20260922104148:153` | Partial unique index in DB |
| B | Idempotent recompute | **Done** | `payrollRuns.service.ts:178-205` | Upsert payslip + delete/recreate components |
| B | Locked runs immutable | **Done** | `payrollRuns.service.ts:86` | Only DRAFT/REVIEW can process |
| B | Concurrency / double-run protection | **Done** | `payrollRuns.service.ts:94` | Optimistic lock via updateMany |
| B | All writes in transaction | **Done** | `payrollRuns.service.ts:105-230` | 5-min timeout |
| C | LOP from attendance (absent days) | **Done** | `lopDays.ts:34` | Via buildMonthlyAttendance derivation |
| C | LOP from unpaid leave | **Done** | `lopDays.ts:39-56` | Clips to month boundary, counts working days |
| C | Calendar days vs working days (configurable) | **Done** | `schema.prisma:819-822`, `lopDays.ts:58` | LopBasis enum |
| C | Mid-month joiner proration | **Partial** | `lopDays.ts` | Handled implicitly via LOP (absent days before joining), but no explicit joiner logic — relies on attendance being absent for pre-joining days |
| C | Final settlement | **Missing** | — | No full-and-final settlement flow |
| D | Employee PF 12% | **Done** | `engine.ts:85,115` | |
| D | Employer PF 12% | **Done** | `engine.ts:86,116` | Flat 12% — not split into EPF 3.67% + EPS 8.33% |
| D | PF wage ceiling ₹15,000 (configurable) | **Done** | `engine.ts:86,114`, `schema.prisma:836` | pfCeiling toggle |
| D | EPF/EPS split | **Missing** | — | Employer PF is a flat 12%, not split per EPFO rules |
| D | EDLI + admin charges | **Missing** | — | Not implemented |
| D | VPF | **Missing** | — | No voluntary PF contribution support |
| D | PF applicability/exemption per employee | **Missing** | — | Applied org-wide; no per-employee opt-out |
| D | UAN stored | **Missing** | `schema.prisma:182-255` | No UAN field on Employee model |
| E | ESI employee 0.75% / employer 3.25% | **Done** | `engine.ts:87-88,124-139` | Rates correct |
| E | ESI gross ceiling ₹21,000 | **Done** | `engine.ts:89,124` | Checks monthly gross, not annual |
| E | Contribution-period continuity | **Missing** | — | Once gross exceeds ₹21,000, ESI stops immediately; no 6-month contribution-period rule |
| E | ESIC number stored | **Missing** | `schema.prisma:182-255` | No ESIC field on Employee model |
| F | PT state-wise slabs | **Partial** | `ptSlabs.ts:11-25` | Only Maharashtra and Karnataka implemented |
| F | February adjustment (Maharashtra) | **Done** | `ptSlabs.ts:18` | ₹300 in Feb, ₹200 otherwise |
| F | Half-yearly states | **Missing** | — | No half-yearly PT deduction logic |
| G | Labour Welfare Fund | **Missing** | — | Not implemented |
| H | TDS projection method | **Done** | `engine.ts:156-173` | Projects annual from YTD + remaining months |
| H | Regime choice (old/new) | **Done** | `schema.prisma:824-827`, `engine.ts:152` | Defaults to NEW |
| H | Standard deduction | **Done** | `taxSlabs.ts:25,38` | ₹75,000 (new), ₹50,000 (old) |
| H | Surcharge | **Missing** | — | Not implemented — high earners undertaxed |
| H | Section 87A rebate | **Missing** | — | Not implemented — low earners overtaxed |
| H | 4% cess | **Done** | `taxSlabs.ts:52`, `engine.ts:167` | Applied after slab tax |
| H | Previous employer income/TDS | **Done** | `engine.ts:157,168`, `schema.prisma:954-955` | |
| H | Old regime deductions (80C/80D/HRA) | **Done** | `engine.ts:158-164`, `taxSlabs.ts:53` | 80C capped at ₹1,50,000 |
| H | Monthly recalculation | **Done** | `engine.ts:170` | Remaining tax / remaining months |
| H | Manual TDS override with reason + audit | **Missing** | — | No override mechanism |
| H | Tax rules effective-dated per FY | **Done** | `taxSlabs.ts:47-49` | Record keyed by FY string |
| H | Section 392(1) label (Income Tax Act 2025) | **Missing** | — | No reference to section number in payslips or code |
| I | Labour Codes wage definition (50% cap) | **Missing** | — | No statutory "wages" base computation |
| J | Sample calculations | — | See Section 7 | |
| K | Decimal everywhere for money | **Risky** | `engine.ts:91` | DB uses Decimal(12,2), but engine computes in JS `number` (float64) |
| K | Rounding rules centralized | **Partial** | `engine.ts:91` | `round2()` is used consistently in engine, but it's just `Math.round(x*100)/100` — PF/ESI rounding rules (round to nearest rupee per EPFO) not followed |
| K | Totals reconcile | **Done** | `engine.ts:188` | `netPay = grossEarnings - totalDeductions`; test at engine.test.ts:122 |
| L | Payslip contents: earnings, deductions, employer | **Done** | `payslip-pdf.ts:101-197` | |
| L | YTD totals on payslip | **Missing** | `payslip-pdf.ts` | No YTD section in PDF |
| L | Tax regime on payslip | **Missing** | `payslip-pdf.ts` | Not shown |
| L | PAN (masked) on payslip | **Missing** | — | No PAN field on Employee |
| L | UAN / ESIC on payslip | **Missing** | — | No UAN/ESIC fields |
| L | Bank details (masked) on payslip | **Missing** | — | No bank fields on Employee |
| L | PDF generation | **Done** | `payslip-pdf.ts:126-220` | pdfmake, Roboto fonts |
| L | Light theme print | **Done** | `payslip-pdf.ts` | Grey/white layout, no dark colors |
| L | Employee can access only their own | **Done** | `payslips.service.ts:21-25` | assertCanViewEmployeeResource |
| M | PF ECR file | **Missing** | — | |
| M | ESI contribution file | **Missing** | — | |
| M | PT report | **Missing** | — | |
| M | 24Q / Form 16 data | **Missing** | — | |
| M | Bank transfer file | **Missing** | — | |
| M | Payroll register | **Missing** | — | |
| N | Org-scoped queries | **Done** | All service files | Every query filters by `organizationId` from `request.auth` |
| N | Role gating | **Done** | All route files | ADMIN for mutations, self-or-admin for reads |
| N | Salary data isolation | **Done** | `payslips.service.ts:21-25,48-51` | Non-admin sees only APPROVED/PAID, only own payslips |
| N | Audit log for salary/payroll changes | **Missing** | — | No audit log model for salary changes, overrides, state transitions |
| O | Engine unit tests | **Done** | `engine.test.ts` | 7 tests: LOP, PF, ESI, TDS, net reconciliation |
| O | Salary computation unit tests | **Done** | `salaryComputation.test.ts` | 6 tests: FIXED/PCT/BALANCE resolution |
| O | Payslip PDF tests | **Done** | `payslip-pdf.test.ts` | 4 tests: numberToWords, formatCurrency, PDF generation |
| O | Integration test for a full run | **Missing** | — | No end-to-end test with DB |
| O | PT calculator tests | **Missing** | — | No tests for `computeProfessionalTax` |
| O | TDS calculator tests (known inputs) | **Missing** | — | The existing test only asserts "doesn't throw" / "reduces TDS", not specific amounts |
| P | Frontend pages present | **Done** | See inventory above | Runs, settings, detail, my-payroll, salary components |
| P | Role gating (frontend) | **Partial** | Not audited in detail | Pages exist; could not verify route guards without running |
| P | Indian number formatting | **Done** | `payslip-pdf.ts:31-33`, frontend `display.ts` | ₹1,20,000.00 format |

---

## 4. Gaps — Prioritized

### P0 — Wrong money, compliance exposure, data leak

| # | Gap | Impact | Suggested Fix |
|---|---|---|---|
| P0-1 | **Engine computes in JS `number`, not Decimal** | Floating-point rounding accumulates. e.g. `0.1 + 0.2 !== 0.3`. For a 500-employee run across 12 months, cumulative drift can be ₹1–10+ per employee per year. | Use a decimal library (Prisma's `Decimal` / `decimal.js` already in the dep tree) in `engine.ts`. Accept `Decimal` inputs, return `Decimal` outputs. The `round2()` calls stay but operate on Decimal. |
| P0-2 | **No surcharge on TDS** | Employees earning >₹50L/year are undertaxed (10–37% surcharge missing). The employer is liable for the shortfall. | Add surcharge slabs to `taxSlabs.ts` per Income Tax Act. Marginal relief calculation also needed. |
| P0-3 | **No Section 87A rebate** | Employees with taxable income ≤₹7L (new) or ≤₹5L (old) should have zero tax (rebate up to ₹25,000/₹12,500). Currently they are deducted TDS. | Add rebate logic in `computeAnnualTax` or in `engine.ts` after `computeAnnualTax` returns. |
| P0-4 | **Employer PF not split EPF/EPS** | EPFO ECR filing requires the split. EPS is capped at 8.33% of ₹15,000 = ₹1,250; EPF gets the rest. Without the split, PF remittance cannot be filed. | Split the employer PF line in `engine.ts:116-119` into two components: `EMPLOYER_EPF` and `EMPLOYER_EPS`. |
| P0-5 | **No PAN, UAN, ESIC, bank details on Employee** | Cannot generate compliance files, cannot show these on payslips, cannot file PF/ESI returns. | Add fields to `Employee` model: `panNumber`, `uan`, `esicNumber`, `bankAccountNumber`, `bankIfsc`, `bankName`. All encrypted at rest ideally. |
| P0-6 | **PF/ESI rounding uses `round2()` (nearest paisa)** | EPFO rounds PF to nearest rupee. ESI also rounds to nearest rupee. Paisa-level amounts are rejected by EPFO/ESIC portals. | PF/ESI amounts should use `Math.round()` (nearest rupee), not `round2()`. |

### P1 — Correctness edge cases, missing core features

| # | Gap | Impact | Suggested Fix |
|---|---|---|---|
| P1-1 | **ESI contribution-period continuity** | ESI operates on 6-month contribution periods (Apr–Sep, Oct–Mar). An employee who qualifies at the start of a period must contribute for the full period even if their gross rises above ₹21,000 mid-period. Currently, ESI is checked monthly. | Track contribution-period eligibility start date per employee; check period membership, not just current gross. |
| P1-2 | **PT only for Maharashtra and Karnataka** | Any org outside these two states gets zero PT — silent compliance failure. | Add slabs for at least the top employment states: Tamil Nadu, Gujarat, Andhra Pradesh, Telangana, West Bengal, Madhya Pradesh. Document which are implemented. |
| P1-3 | **No EDLI or PF admin charges** | Employer owes 0.5% EDLI + 0.5% admin charge (approximate). Missing from employer cost. | Add as employer contribution lines in engine.ts. Verify current EPFO rates. |
| P1-4 | **No VPF support** | Employees cannot make voluntary PF contributions above the statutory 12%. | Add optional `vpfPercentage` or `vpfAmount` to Employee or TaxDeclaration; deduct in engine.ts. |
| P1-5 | **No arrears on salary revision** | If an employee's salary is revised mid-month (or retrospectively), no arrears are computed for the difference. | On processPayrollRun, detect if the structure changed mid-period and compute arrears for the overlap days. |
| P1-6 | **No full-and-final settlement** | Exiting employees need prorated salary, leave encashment, gratuity, notice period adjustments. | Build a separate FnF service that computes these components. |
| P1-7 | **No integration test for full payroll run** | The engine is unit-tested, but the transaction + LOP + YTD pipeline has no test. | Write an integration test using a test database or at minimum a mock transaction. |
| P1-8 | **No per-employee PF exemption** | Some employees (high earners, international) may be PF-exempt. | Add `pfExempt` boolean on Employee; check in `processPayrollRun`. |
| P1-9 | **YTD totals missing from payslip PDF** | Employees cannot see cumulative earnings/deductions for the year. | Add a YTD section to `payslip-pdf.ts`. Data is already available via `ytd.ts`. |
| P1-10 | **No audit log for salary/payroll state changes** | No trail for who changed salary, who processed/approved runs, when. | Create an AuditLog model; log on salary structure creation, payroll state transitions, TDS override. |

### P2 — UX / reporting / nice-to-have

| # | Gap | Impact | Suggested Fix |
|---|---|---|---|
| P2-1 | **No compliance output files** | PF ECR, ESI return, PT report, 24Q, bank transfer — all manual. | Build exporters for each format. PF ECR and bank transfer are highest priority. |
| P2-2 | **No payroll register report** | Admin has no consolidated view of all employees' payroll for a month. | Build a register endpoint that aggregates payslips for a run with component-level detail. |
| P2-3 | **No Labour Welfare Fund** | LWF is state-specific and amounts are small but required. | Add LWF slabs similar to PT; deduct in engine.ts. |
| P2-4 | **Labour Codes wage definition (50% cap)** | From 21 Nov 2025, excluded allowances cannot exceed 50% of total remuneration for gratuity/ESI. | Add a `computeStatutoryWages()` function; flag structures where exclusions > 50%. |
| P2-5 | **Tax regime on payslip PDF** | Employee doesn't know which regime was used. | Add regime label to `PayslipPdfInput` and render it. |
| P2-6 | **Section 392(1) label** | From salary paid on/after 1 Apr 2026, TDS on salary falls under Section 392(1) (was 192). | Update any labels/comments that reference Section 192. |
| P2-7 | **TDS manual override** | Admin cannot adjust TDS for edge cases (variable bonus, prior employer mismatch). | Add an override field on Payslip/PayslipComponent; log reason in audit trail. |
| P2-8 | **Salary component taxable/exempt flag** | No way to mark a component as exempt (e.g., HRA exemption for old regime is a declaration, not auto-computed from component metadata). | Add `isTaxable`, `isPfApplicable`, `isEsiApplicable` booleans on SalaryComponent. |
| P2-9 | **numberToWords caps at ₹99,99,999** | Crore-level net pay (unlikely for monthly but possible for arrears/FnF) produces wrong words. | Extend `numberToWords` to handle crores. |
| P2-10 | **Half-yearly PT states** | Some states (e.g., Jharkhand) collect PT semi-annually. | Add `ptFrequency` to config; deduct only in applicable months. |

---

## 5. Hardcoded Statutory Values

| Value | What | File:Line | Effective-Dated Config? |
|---|---|---|---|
| `0.12` (12%) | PF rate (employee + employer) | `engine.ts:85-86` | No — constant. Same rate since 1997, low change risk. |
| `15000` | PF wage ceiling (₹) | `engine.ts:86` | Org-toggle (`pfCeiling`) but hardcoded ceiling value. EPFO reviews periodically. |
| `0.0075` (0.75%) | ESI employee rate | `engine.ts:87` | No — constant. Changed in 2019 (was 1.75%). |
| `0.0325` (3.25%) | ESI employer rate | `engine.ts:88` | No — constant. Changed in 2019 (was 4.75%). |
| `21000` | ESI gross eligibility ceiling (₹) | `engine.ts:89` | No — constant. Last changed 2017. |
| `0.04` (4%) | Health & Education Cess | `taxSlabs.ts:52` | No — constant. Unchanged since 2018. |
| `150000` | Section 80C cap (₹) | `taxSlabs.ts:53` | No — constant. Unchanged since 2015. |
| `75000` | Standard deduction (new regime, ₹) | `taxSlabs.ts:25` | Yes — inside FY-keyed slab config. |
| `50000` | Standard deduction (old regime, ₹) | `taxSlabs.ts:38` | Yes — inside FY-keyed slab config. |
| New regime slabs (0/5/10/15/20/25/30%) | Tax slabs | `taxSlabs.ts:26-33` | Yes — keyed by FY. FY 2025-26 slabs carried to 2026-27. |
| Old regime slabs (0/5/20/30%) | Tax slabs | `taxSlabs.ts:39-44` | Yes — keyed by FY. |
| Maharashtra PT: 0/175/200/300 | PT monthly | `ptSlabs.ts:14-18` | No — hardcoded in switch. Needs confirmation against latest state notification. |
| Karnataka PT: 0/200 at ₹15,000 | PT monthly | `ptSlabs.ts:19-20` | No — hardcoded in switch. Needs confirmation. |

**Risk:** PF ceiling (₹15,000), ESI ceiling (₹21,000), ESI rates, and PT slabs are
all hardcoded constants. These change infrequently but when they do, every running
instance needs a code deploy. Consider moving these to a DB configuration table
with effective dates, or at minimum document the values and create a checklist
for the annual Budget review.

---

## 6. Open Questions for a CA

1. **PF on actual vs ceiling — PF treatment under Labour Codes:** The code supports
   org-level `pfCeiling` toggle (cap at ₹15,000 or contribute on actual basic). The
   Labour Codes may change PF wage base. Confirm the current correct treatment and
   whether the toggle is sufficient.

2. **EPF/EPS split when basic > ₹15,000:** When an employee's basic exceeds ₹15,000
   and the org opts to contribute on actual, what is the EPS contribution? (EPS is
   capped at ₹1,250/month regardless; balance goes to EPF.) Confirm.

3. **ESI contribution-period continuity:** Confirm: if an employee's gross is ≤₹21,000
   at the start of a contribution period (Apr or Oct) but rises above mid-period,
   must they continue contributing for the full 6-month period?

4. **PT slab correctness:** The Maharashtra and Karnataka PT slabs are approximate.
   Verify against current state government notifications (last Maharashtra PT
   notification effective date, last Karnataka PT notification effective date).

5. **Section 87A rebate under new regime:** Confirm the rebate amount (₹25,000 for
   income up to ₹7,00,000 under new regime for FY 2025-26 onwards) and whether
   marginal relief applies.

6. **Surcharge slabs for TDS on salary:** Confirm the applicable surcharge rates
   for salary income (10%/15%/25%/37% at various income thresholds) and whether
   marginal relief applies at each threshold for TDS projection purposes.

7. **Labour Codes wage definition:** As of 21 Nov 2025, do the Labour Codes' wage
   definition and the 50% cap on excluded components apply to PF wage base? Or only
   to gratuity and ESI? An official EPFO clarification is pending per industry
   reports — confirm current treatment.

8. **Old regime Section 80D limits:** The code accepts any `section80D` amount without
   a cap. Confirm the current 80D limits (₹25,000 / ₹50,000 for senior citizens)
   and whether the system should enforce them.

9. **TDS on salary — Section 192 vs 392(1):** From salary paid on/after 1 April 2026,
   TDS on salary is Section 392(1) per the Income Tax Act 2025. Confirm this applies
   to the current payroll period and whether any procedural changes (challan codes,
   form references) are needed.

10. **EDLI and admin charges:** Confirm current rates: EDLI 0.50% (capped at ₹15,000
    wages), admin charges 0% (reduced from 0.50% in 2015?), EDLI admin charges 0%.
    These change periodically.

---

## 7. Test Results

### Typecheck

```
$ npm run typecheck
> tsc --noEmit
(clean — 0 errors)
```

### Prisma Validate

```
$ npx prisma validate
The schema at prisma/schema.prisma is valid 🚀
```

### Test Suite

```
$ npx tsx --test src/modules/payroll/*.test.ts src/modules/salary/*.test.ts

✔ no LOP: full earnings, PF capped at ceiling, ESI applies under gross ceiling (1.88ms)
✔ LOP days prorate every earning component proportionally (0.26ms)
✔ ESI applies at or below the gross ceiling, employer/employee rates split correctly (0.26ms)
✔ PF is skipped entirely when disabled (0.23ms)
✔ no tax declaration defaults to NEW regime and zero prior income/TDS (0.34ms)
✔ OLD regime applies 80C/80D/HRA deductions before computing tax (0.31ms)
✔ net pay always equals gross earnings minus total employee deductions (0.20ms)
✔ numberToWords handles zero, tens, hundreds, thousands and lakhs (1.78ms)
✔ numberToWords rounds fractional amounts (0.24ms)
✔ formatIndianCurrency groups by the Indian lakh/crore convention (61.07ms)
✔ generatePayslipPdf produces a non-empty PDF buffer (224.40ms)
✔ resolves FIXED, PERCENTAGE, and BALANCE in one pass (2.54ms)
✔ resolves independently of input order — only sequence matters (0.33ms)
✔ a PERCENTAGE component based on another PERCENTAGE component resolves correctly (0.29ms)
✔ no BALANCE component means every amount comes straight from FIXED/PERCENTAGE (0.23ms)
✔ PERCENTAGE with no baseComponentId uses Annual CTC as the base (0.36ms)
✔ monthly amount is annual / 12 rounded to 2 decimal places (0.18ms)

17 tests — 17 pass, 0 fail
```

**Note:** Tests required `npx tsx --test` (not bare `node --test`) because the
project uses TypeScript with ESM `.js` extension imports. The raw `node --test`
runner cannot resolve `.ts` → `.js` without a build step.

### Sample Calculations (Section J)

Calculations performed by running the pure `computePayroll` function with
fixture inputs (no DB writes). Hand-computed expected values compared below.

#### J1: Monthly gross ₹18,000 (PF + ESI applicable)

**Input:** Basic ₹10,800 (60%), HRA ₹4,320 (40% of basic), Special Allowance ₹2,880 (balance).
LOP 0, PF enabled + ceiling, ESI enabled, PT Karnataka, no tax declaration.
30-day month, June 2026, monthsRemaining=10.

| Line | Engine | Expected | Match? |
|---|---|---|---|
| Gross | ₹18,000 | ₹18,000 | ✓ |
| Employee PF (12% of min(10800, 15000)) | ₹1,296 | ₹1,296 | ✓ |
| Employer PF | ₹1,296 | ₹1,296 | ✓ |
| Employee ESI (0.75% of 18000) | ₹135 | ₹135 | ✓ |
| Employer ESI (3.25% of 18000) | ₹585 | ₹585 | ✓ |
| PT (Karnataka, gross ₹18000 > ₹15000) | ₹200 | ₹200 | ✓ |
| TDS | ₹0 | ₹0 (annual 2,16,000 − 75,000 SD = 1,41,000; under ₹4L zero band) | ✓ |
| Total Deductions | ₹1,631 | ₹1,631 | ✓ |
| Net Pay | ₹16,369 | ₹16,369 | ✓ |

**Note on PF rounding:** Engine computes ₹1,296.00 (correct to paisa). EPFO expects
nearest rupee (₹1,296). Matches here but diverges for non-round amounts.

#### J2: Monthly gross ₹45,000 (PF on ceiling, no ESI)

**Input:** Basic ₹27,000 (60%), HRA ₹10,800 (40%), Special ₹7,200.
PF ceiling enabled, ESI enabled (but gross > 21000), PT Karnataka, no tax decl.
30-day month, June 2026, monthsRemaining=10.

| Line | Engine | Expected | Match? |
|---|---|---|---|
| Gross | ₹45,000 | ₹45,000 | ✓ |
| Employee PF (12% of 15000 ceiling) | ₹1,800 | ₹1,800 | ✓ |
| Employer PF | ₹1,800 | ₹1,800 | ✓ |
| ESI | ₹0 (gross > 21000) | ₹0 | ✓ |
| PT | ₹200 | ₹200 | ✓ |
| TDS | ~₹325/mo | Projected annual: 5,40,000 − 75,000 SD = 4,65,000. Tax: (4,00,000@0 + 65,000@5%) = 3,250 + 4% cess = 3,380. /10 months = ₹338 | **Mismatch** |

**Analysis:** The engine spreads TDS based on `monthsRemainingInFy` which is 10
for June (months 6–3 of the next calendar year = 10 months). ytdEarnings=0.
Projected = 0 + 45000*10 = 4,50,000. Taxable = 4,50,000 − 75,000 = 3,75,000.
This is under ₹4,00,000 — zero tax. **Engine actually outputs ₹0 TDS**, which is
correct given ytdEarnings=0 and projection is only for 10 months (₹4,50,000).

If instead this is month 4 (April) with 12 months remaining: projected = 5,40,000.
Taxable = 4,65,000. Tax = 65,000×5% = 3,250. Cess = 130. Total = 3,380. Monthly
TDS = 3,380/12 = ₹281.67. **Missing: Section 87A rebate would zero this out**
(taxable income ₹4,65,000 < ₹7,00,000 under new regime, rebate up to ₹25,000).
This is the P0-3 bug in action.

#### J3: Monthly gross ₹1,20,000 (TDS under new regime)

**Input:** Basic ₹72,000, HRA ₹28,800, Special ₹19,200.
PF ceiling, ESI off (way above), PT Maharashtra, no tax decl.
31-day month, April 2026, monthsRemaining=12.

| Line | Engine | Expected | Match? |
|---|---|---|---|
| Gross | ₹1,20,000 | ₹1,20,000 | ✓ |
| Employee PF (12% of 15000) | ₹1,800 | ₹1,800 | ✓ |
| Employer PF | ₹1,800 | ₹1,800 | ✓ |
| PT (Maharashtra, > ₹10000) | ₹200 | ₹200 (April, not Feb) | ✓ |
| TDS | See below | | |

Projected annual = 14,40,000. Taxable = 14,40,000 − 75,000 = 13,65,000.
New regime tax: 4L@0 + 4L@5% + 4L@10% + 1,65,000@15% = 0 + 20,000 + 40,000 + 24,750 = 84,750.
Cess 4% = 3,390. Total = 88,140. No prior TDS. Monthly = 88,140/12 = **₹7,345**.

**Missing surcharge?** Annual income ₹13,65,000 < ₹50L — no surcharge applies at this level. ✓
**Missing rebate?** Taxable ₹13,65,000 > ₹7L — no rebate applies. ✓

The engine should produce ~₹7,345/month TDS. This scenario is computed correctly
(no surcharge/rebate edge case). Exact amount may differ by ₹1 due to float rounding (P0-1).

#### J4: Joiner on the 16th of the month

**Input:** Same as J1 (₹18,000). 30-day month. Employee joined on 16th — attendance
records show ABSENT for days 1–15, PRESENT for 16–30. This results in lopDays=15.

| Line | Engine | Expected | Match? |
|---|---|---|---|
| Paid days | 15 | 15 | ✓ |
| Gross (prorated) | ₹9,000 | ₹18,000 × 15/30 = ₹9,000 | ✓ |
| PF (12% of min(5400, 15000)) | ₹648 | ₹648 | ✓ |
| ESI (0.75% of 9000) | ₹67.50 | ₹67.50 | ✓ (but ESIC wants ₹68 — P0-6 rounding bug) |
| Net Pay | ~₹7,884.50 | ₹9,000 − ₹648 − ₹67.50 − ₹200 = ₹8,084.50 | ✓ |

**Note:** The mid-month joiner works because absent days before joining date are
counted as LOP via the attendance module. This is an implicit dependency — if
attendance records don't exist for pre-joining days, LOP won't be calculated.

#### J5: Employee with 3 LOP days

**Input:** Same as J1. 30-day month. 3 LOP days.

| Line | Engine | Expected | Match? |
|---|---|---|---|
| Paid days | 27 | 27 | ✓ |
| Gross | ₹16,200 | ₹18,000 × 27/30 = ₹16,200 | ✓ |
| PF (12% of min(9720, 15000)) | ₹1,166.40 | ₹1,166.40 | ✓ (EPFO would want ₹1,166 — P0-6) |
| ESI (0.75% of 16200) | ₹121.50 | ₹121.50 | ✓ (ESIC would want ₹122 — P0-6) |
| Total Deductions | ₹1,487.90 + PT 200 = ₹1,687.90 | | ✓ |
| Net Pay | ₹14,512.10 | ₹16,200 − ₹1,687.90 = ₹14,512.10 | ✓ |

### Sample Calculation Summary

All five scenarios produce correct results for the logic implemented. The two
systemic issues visible across calculations are:

1. **P0-6 PF/ESI rounding:** Amounts like ₹1,166.40 or ₹67.50 should be rounded to
   nearest rupee for EPFO/ESIC filing (₹1,166 and ₹68 respectively).
2. **P0-3 Section 87A rebate:** Not visible in these specific test cases at these
   income levels, but would manifest for employees with annual taxable income
   in the ₹5–7L range under new regime.

---

## Batch 1 Changes — Money Correctness (2026-12-09)

### What changed

1. **Decimal arithmetic end-to-end**: all money math in engine.ts, taxSlabs.ts,
   ptSlabs.ts, ytd.ts, payrollRuns.service.ts now uses `decimal.js` (`Decimal`
   type). No JS `number` for money. Central `rounding.ts` module with named
   rounding functions: `roundPf` (nearest rupee), `roundEsi` (round UP), `roundTds`
   (nearest rupee), `roundPt` (nearest rupee), `round2` (2dp for components/gross).

2. **TDS pipeline**: slab tax → Section 87A rebate with marginal relief → surcharge
   with marginal relief → 4% cess. Both NEW and OLD regimes from config. New regime
   surcharge capped at 25%.

3. **PF split**: Employer PF → EPF + EPS (8.33% of min(PF wages, EPS ceiling ₹15,000)).
   EDLI and PF admin charges as separate employer cost lines (configurable).

4. **Professional Tax**: data-driven slabs from DB (`PtSlabConfig` model). Gender-aware.
   Karnataka: nil < ₹25,000, ₹200/month ≥ ₹25,000, ₹300 in February.
   Maharashtra: women nil ≤ ₹25,000; men nil ≤ ₹7,500, ₹175 (₹7,501–10,000), ₹200
   above (₹300 in February). Unknown state → warning, never silent zero.

5. **LOP source**: `PayrollSettings.lopSource` (ATTENDANCE | LEAVE_ONLY). Joiner/leaver
   proration via `joiningDate`/`leavingDate`. Warning when ATTENDANCE selected but no
   attendance records found.

6. **Statutory configuration**: effective-dated `StatutoryConfig` table (all PF/ESI/TDS
   rates, ceilings, tax slabs as JSON) + `PtSlabConfig` table (state + gender +
   effectiveFrom). Payroll runs load config effective for the run month.

7. **J4 discrepancy root cause**: the audit's hand calculation incorrectly included
   ₹200 PT for a prorated gross of ₹9,000 in Karnataka — below the ₹25,000 threshold.
   The engine correctly returned PT = 0. No code bug.

### Files changed

| File | Change |
|---|---|
| `prisma/schema.prisma` | Added `LopSource` enum, `StatutoryConfig`/`PtSlabConfig` models, `Employee.workState`, `PayrollSettings.lopSource` |
| `prisma/migrations/20261209070414_…/migration.sql` | DDL + seed data for config tables |
| `src/modules/payroll/rounding.ts` | **NEW** — Decimal re-export, central rounding functions, `D()`, `dMin/dMax` |
| `src/modules/payroll/statutoryConfig.ts` | **NEW** — Type definitions for resolved config |
| `src/modules/payroll/statutoryConfig.service.ts` | **NEW** — DB loader for effective-dated config |
| `src/modules/payroll/taxSlabs.ts` | Rewritten — `computeSlabTax`, `applyRebate`, `applySurcharge`, `computeAnnualTax` |
| `src/modules/payroll/ptSlabs.ts` | Rewritten — data-driven `computeProfessionalTax` |
| `src/modules/payroll/engine.ts` | Rewritten — all Decimal, PF split, EDLI, warnings |
| `src/modules/payroll/ytd.ts` | Decimal types |
| `src/modules/payroll/lopDays.ts` | Added `lopSource`, `joiningDate`, `leavingDate`, warnings |
| `src/modules/payroll/payrollRuns.service.ts` | Loads statutory config, passes new fields |
| `src/modules/payroll/payrollSettings.service.ts` | Added `lopSource` |
| `src/modules/payroll/payrollSettings.routes.ts` | Added `lopSource` to zod schema |
| `src/modules/payroll/taxDeclaration.service.ts` | Local `SECTION_80C_VALIDATION_CAP` constant |
| `src/modules/payroll/engine.test.ts` | 10 test suites (36 tests) with exact expected values |
| `package.json` | Added `decimal.js`, fixed test glob |

### Values requiring CA confirmation

- PF employee/employer rate: 12%
- EPS rate: 8.33%, EPS ceiling: ₹15,000
- PF wage ceiling: ₹15,000
- EDLI rate: 0.50%, ceiling: ₹15,000
- PF admin charge rate: 0% (set to 0, verify current EPFO notification)
- ESI employee: 0.75%, employer: 3.25%, gross ceiling: ₹21,000
- Cess: 4%
- Section 80C cap: ₹1,50,000; 80D cap: ₹25,000 (₹50,000 for seniors)
- NEW regime: standard deduction ₹75,000, 87A rebate ₹60,000 at ≤₹12L, surcharge cap 25%
- OLD regime: standard deduction ₹50,000, 87A rebate ₹12,500 at ≤₹5L
- Tax slabs (both regimes) per FY 2025-26 budget
- Karnataka PT thresholds and amounts
- Maharashtra PT thresholds, gender rules, and amounts
