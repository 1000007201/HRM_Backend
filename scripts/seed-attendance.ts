#!/usr/bin/env tsx
/**
 * Dev-only: seed a month of attendance records for payroll testing.
 *
 * Usage:
 *   npx tsx scripts/seed-attendance.ts --org "NovaTech Solutions" --month 2026-11 [--dry-run] [--reset] [--seed 42] [--force]
 */
import "dotenv/config";
import { parseArgs } from "node:util";
import { PrismaPg } from "@prisma/adapter-pg";
import { AttendanceSource, AttendanceStatus, PrismaClient } from "../src/generated/prisma/client.js";
import { eachUtcDateInRange, isWeekOff, toUtcDateKey, utcMidnight } from "../src/shared/workingDays.js";
import { getAttendanceSettings, weekOffSet } from "../src/modules/attendance/attendanceSettings.service.js";
import { statusFromWorkedMinutes, toWorkedMinutes } from "../src/modules/attendance/derivation.js";

// ── CLI args ────────────────────────────────────────────────────────────
const { values: args } = parseArgs({
  options: {
    org: { type: "string" },
    month: { type: "string" },
    "dry-run": { type: "boolean", default: false },
    reset: { type: "boolean", default: false },
    seed: { type: "string" },
    force: { type: "boolean", default: false },
  },
  strict: true,
});

if (!args.org || !args.month) {
  console.error("Usage: npx tsx scripts/seed-attendance.ts --org <name> --month YYYY-MM [--dry-run] [--reset] [--seed N] [--force]");
  process.exit(1);
}

// ── Safety: refuse production ───────────────────────────────────────────
if (process.env.NODE_ENV === "production" && !args.force) {
  console.error("Refusing to run in production. Pass --force to override.");
  process.exit(1);
}

// ── Parse month ─────────────────────────────────────────────────────────
const monthMatch = args.month.match(/^(\d{4})-(\d{2})$/);
if (!monthMatch) {
  console.error("--month must be YYYY-MM, e.g. 2026-11");
  process.exit(1);
}
const [, yearStr, monthStr] = monthMatch;
const year = Number(yearStr);
const month = Number(monthStr); // 1-based
const monthStart = new Date(Date.UTC(year, month - 1, 1));
const monthEnd = new Date(Date.UTC(year, month, 0)); // last day

// ── Deterministic PRNG (mulberry32) ─────────────────────────────────────
const SEED_NOTE = "seed-attendance-script";

function mulberry32(seed: number) {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const seedValue = args.seed !== undefined ? Number(args.seed) : 42;
const rand = mulberry32(seedValue);

/** Random int in [min, max] inclusive. */
const randInt = (min: number, max: number) => min + Math.floor(rand() * (max - min + 1));

/** Pick `count` unique random indices from [0, length). */
function pickIndices(length: number, count: number): number[] {
  const indices = Array.from({ length }, (_, i) => i);
  const picked: number[] = [];
  for (let i = 0; i < Math.min(count, length); i++) {
    const j = randInt(i, indices.length - 1);
    [indices[i], indices[j]] = [indices[j], indices[i]];
    picked.push(indices[i]);
  }
  return picked;
}

// ── DB ──────────────────────────────────────────────────────────────────
const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL! });
const prisma = new PrismaClient({ adapter });

async function main() {
  // Find org (case-insensitive exact match)
  const orgs = await prisma.organization.findMany({
    select: { id: true, name: true },
  });
  const matched = orgs.filter((o) => o.name.toLowerCase() === args.org!.toLowerCase());

  if (matched.length !== 1) {
    console.error(matched.length === 0
      ? `No organization named "${args.org}" found.`
      : `Multiple matches for "${args.org}".`);
    console.error("Available organizations:");
    for (const o of orgs) console.error(`  - ${o.name}`);
    process.exit(1);
  }
  const org = matched[0];

  // Check payroll runs
  const payrollRuns = await prisma.payrollRun.findMany({
    where: { organizationId: org.id, month, year },
    select: { id: true, status: true },
  });
  for (const run of payrollRuns) {
    if (run.status === "APPROVED" || run.status === "PAID") {
      console.error(`Aborting: payroll run for ${args.month} is ${run.status}. Seeding would not affect existing payslips.`);
      process.exit(1);
    }
    if (run.status === "DRAFT" || run.status === "REVIEW") {
      console.warn(`⚠ Payroll run for ${args.month} is ${run.status}. Reprocess the run after seeding.`);
    }
  }

  // Load settings + holidays + employees
  const settings = await getAttendanceSettings(prisma, org.id);
  const wod = weekOffSet(settings.weekOffDays);

  const holidays = await prisma.holiday.findMany({
    where: { organizationId: org.id, date: { gte: monthStart, lte: monthEnd }, isOptional: false },
    select: { date: true },
  });
  const holidayKeys = new Set(holidays.map((h) => toUtcDateKey(h.date)));

  const employees = await prisma.employee.findMany({
    where: { organizationId: org.id, isActive: true },
    select: { id: true, fullName: true, employeeCode: true, joiningDate: true, leavingDate: true },
    orderBy: { fullName: "asc" },
  });

  if (employees.length === 0) {
    console.error("No active employees found in this organization.");
    process.exit(1);
  }

  // Approved leaves per employee in this month
  const approvedLeaves = await prisma.leaveRequest.findMany({
    where: {
      organizationId: org.id,
      employeeId: { in: employees.map((e) => e.id) },
      status: "APPROVED",
      startDate: { lte: monthEnd },
      endDate: { gte: monthStart },
    },
    select: { employeeId: true, startDate: true, endDate: true },
  });
  const leaveDatesByEmployee = new Map<string, Set<string>>();
  for (const leave of approvedLeaves) {
    const set = leaveDatesByEmployee.get(leave.employeeId) ?? new Set();
    for (const d of eachUtcDateInRange(
      leave.startDate < monthStart ? monthStart : leave.startDate,
      leave.endDate > monthEnd ? monthEnd : leave.endDate,
    )) {
      set.add(toUtcDateKey(d));
    }
    leaveDatesByEmployee.set(leave.employeeId, set);
  }

  // ── Build plan per employee ───────────────────────────────────────────
  interface EmployeePlan {
    employee: (typeof employees)[number];
    workingDays: Date[];
    absentDates: Date[];
    presentDates: Date[];
    leaveDays: number;
  }

  const plans: EmployeePlan[] = [];

  for (const emp of employees) {
    // Effective date range within the month
    const effStart = emp.joiningDate && emp.joiningDate > monthStart ? utcMidnight(emp.joiningDate) : monthStart;
    const effEnd = emp.leavingDate && emp.leavingDate < monthEnd ? utcMidnight(emp.leavingDate) : monthEnd;
    if (effStart > effEnd) continue;

    const leaveKeys = leaveDatesByEmployee.get(emp.id) ?? new Set<string>();

    // Working days: not weekend, not holiday, not on approved leave
    const workingDays: Date[] = [];
    for (const d of eachUtcDateInRange(effStart, effEnd)) {
      if (isWeekOff(d, wod)) continue;
      if (holidayKeys.has(toUtcDateKey(d))) continue;
      if (leaveKeys.has(toUtcDateKey(d))) continue;
      workingDays.push(d);
    }

    // Pick 1–3 absent days
    const absentCount = workingDays.length <= 3 ? (workingDays.length > 0 ? 1 : 0) : randInt(1, 3);
    const absentIndices = new Set(pickIndices(workingDays.length, absentCount));
    const absentDates: Date[] = [];
    const presentDates: Date[] = [];

    for (let i = 0; i < workingDays.length; i++) {
      if (absentIndices.has(i)) {
        absentDates.push(workingDays[i]);
      } else {
        presentDates.push(workingDays[i]);
      }
    }

    plans.push({
      employee: emp,
      workingDays,
      absentDates,
      presentDates,
      leaveDays: leaveKeys.size,
    });
  }

  // ── Print summary table ───────────────────────────────────────────────
  const header = ["Code", "Name", "Working", "Present", "Absent", "Absent dates", "Leave days"];
  const rows: string[][] = [];
  let totalWorking = 0, totalPresent = 0, totalAbsent = 0, totalLeave = 0;

  for (const plan of plans) {
    const code = plan.employee.employeeCode ?? "-";
    const absentStr = plan.absentDates.map((d) => toUtcDateKey(d).slice(8)).join(", ");
    rows.push([
      code,
      plan.employee.fullName.slice(0, 25),
      String(plan.workingDays.length),
      String(plan.presentDates.length),
      String(plan.absentDates.length),
      absentStr || "-",
      String(plan.leaveDays),
    ]);
    totalWorking += plan.workingDays.length;
    totalPresent += plan.presentDates.length;
    totalAbsent += plan.absentDates.length;
    totalLeave += plan.leaveDays;
  }

  // Column widths
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const pad = (s: string, w: number) => s.padEnd(w);
  const line = (cols: string[]) => cols.map((c, i) => pad(c, widths[i])).join(" | ");
  const sep = widths.map((w) => "-".repeat(w)).join("-+-");

  console.log();
  console.log(line(header));
  console.log(sep);
  for (const r of rows) console.log(line(r));
  console.log(sep);
  console.log(line(["TOTAL", `${plans.length} employees`, String(totalWorking), String(totalPresent), String(totalAbsent), "", String(totalLeave)]));
  console.log();

  if (args["dry-run"]) {
    console.log("(dry run — no records written)");
    return;
  }

  // ── Write records ─────────────────────────────────────────────────────
  if (args.reset) {
    const deleted = await prisma.attendanceRecord.deleteMany({
      where: {
        organizationId: org.id,
        date: { gte: monthStart, lte: monthEnd },
        note: SEED_NOTE,
      },
    });
    console.log(`Reset: deleted ${deleted.count} seed records.`);
  }

  let created = 0, skipped = 0;

  for (const plan of plans) {
    for (const d of plan.presentDates) {
      const day = utcMidnight(d);
      const existing = await prisma.attendanceRecord.findUnique({
        where: { employeeId_date: { employeeId: plan.employee.id, date: day } },
        select: { id: true },
      });
      if (existing) { skipped++; continue; }

      // Check-in around 09:30 IST (04:00 UTC) ± 20 min
      const offsetMinutes = randInt(-20, 20);
      const checkInAt = new Date(day.getTime() + (4 * 60 + 30 + offsetMinutes) * 60_000); // 09:30 IST = 04:00 UTC, +30 for the half-hour

      // Worked = fullDayMinutes + 15 + small random buffer
      const targetWorked = settings.fullDayMinutes + 15 + randInt(0, 30);
      const checkOutAt = new Date(checkInAt.getTime() + targetWorked * 60_000);
      const workedMinutes = toWorkedMinutes(checkInAt, checkOutAt);

      await prisma.attendanceRecord.create({
        data: {
          organizationId: org.id,
          employeeId: plan.employee.id,
          date: day,
          checkInAt,
          checkOutAt,
          workedMinutes,
          status: statusFromWorkedMinutes(workedMinutes, settings.fullDayMinutes),
          source: AttendanceSource.SYSTEM,
          note: SEED_NOTE,
        },
      });
      created++;
    }

    // Absent days: no record (derivation will mark as ABSENT for past days).
    // No AttendanceRecord is the correct representation — consistent with
    // the sparse-table design described in the schema comment.
  }

  console.log(`Done: ${created} records created, ${skipped} skipped (already existed).`);
  console.log();
  console.log("Set Payroll settings → LOP source = Attendance, then (re)process the November 2026 payroll run.");
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
