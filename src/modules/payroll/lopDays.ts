import { type LopBasis, type LopSource, type Prisma, type PrismaClient } from "../../generated/prisma/client.js";
import { buildMonthlyAttendance, monthBounds } from "../attendance/derivation.js";
import { getHolidayDateKeys } from "../holidays/holidays.js";
import { countWorkingDays, eachUtcDateInRange } from "../../shared/workingDays.js";
import { getAttendanceSettings, weekOffSet } from "../attendance/attendanceSettings.service.js";

type Db = PrismaClient | Prisma.TransactionClient;

export interface LopResult {
  daysInMonth: number;
  lopDays: number;
  paidDays: number;
  warnings: string[];
}

export const computeLopAndPaidDays = async (
  db: Db,
  params: {
    organizationId: string;
    employeeId: string;
    month: number;
    year: number;
    lopBasis: LopBasis;
    lopSource: LopSource;
    joiningDate: Date | null;
    leavingDate: Date | null;
  },
): Promise<LopResult> => {
  const { organizationId, employeeId, month, year, lopBasis, lopSource, joiningDate, leavingDate } = params;
  const { startDate, endDate } = monthBounds(year, month);
  const warnings: string[] = [];

  const [settings, holidayDateKeys] = await Promise.all([
    getAttendanceSettings(db, organizationId),
    getHolidayDateKeys(db, organizationId, startDate, endDate),
  ]);
  const wod = weekOffSet(settings.weekOffDays);

  const calendarDaysInMonth = eachUtcDateInRange(startDate, endDate).length;

  // Determine employment-limited days in this month.
  const effectiveStart = joiningDate && joiningDate > startDate ? joiningDate : startDate;
  const effectiveEnd = leavingDate && leavingDate < endDate ? leavingDate : endDate;

  // If employee wasn't employed at all this month, zero paid days.
  if (effectiveStart > effectiveEnd) {
    return { daysInMonth: calendarDaysInMonth, lopDays: calendarDaysInMonth, paidDays: 0, warnings };
  }

  // Days employed in the month (calendar or working, depending on lopBasis).
  const employedCalendarDays = eachUtcDateInRange(effectiveStart, effectiveEnd).length;
  const nonEmployedDays = calendarDaysInMonth - employedCalendarDays;

  // LOP from leave/attendance within the employed period.
  let lopFromLeaveAndAbsence = 0;

  if (lopSource === "ATTENDANCE") {
    const days = await buildMonthlyAttendance(db, { organizationId, employeeId, year, month, today: new Date() });
    const hasAnyRecords = days.some((d) => d.checkInAt !== null || d.checkOutAt !== null);
    if (!hasAnyRecords) {
      warnings.push("ATTENDANCE mode selected but no attendance records found — only unpaid leave counted as LOP");
    }
    if (hasAnyRecords) {
      // Count absent days only within the employed period.
      lopFromLeaveAndAbsence += days.filter((d) => {
        const dayDate = new Date(d.date);
        return d.status === "ABSENT" && dayDate >= effectiveStart && dayDate <= effectiveEnd;
      }).length;
    }
  }

  // Unpaid leave within the employed period (both ATTENDANCE and LEAVE_ONLY).
  const unpaidLeaves = await db.leaveRequest.findMany({
    where: {
      organizationId,
      employeeId,
      status: "APPROVED",
      startDate: { lte: effectiveEnd },
      endDate: { gte: effectiveStart },
      leaveType: { isPaid: false },
    },
    select: { startDate: true, endDate: true, isHalfDay: true },
  });
  const unpaidLeaveDays = unpaidLeaves.reduce((sum, leave) => {
    const overlapStart = leave.startDate < effectiveStart ? effectiveStart : leave.startDate;
    const overlapEnd = leave.endDate > effectiveEnd ? effectiveEnd : leave.endDate;
    return sum + countWorkingDays(overlapStart, overlapEnd, leave.isHalfDay, holidayDateKeys, wod);
  }, 0);

  if (lopSource === "LEAVE_ONLY") {
    lopFromLeaveAndAbsence = unpaidLeaveDays;
  } else {
    // ATTENDANCE mode: absent days from attendance already includes some overlap
    // with unpaid leaves (attendance marks ON_LEAVE days). To avoid double-counting
    // we take the max rather than adding.
    lopFromLeaveAndAbsence = Math.max(lopFromLeaveAndAbsence, unpaidLeaveDays);
  }

  // Compute working days for the basis calculation.
  let workingDaysInMonth = calendarDaysInMonth;
  if (lopBasis === "WORKING_DAYS") {
    const days = await buildMonthlyAttendance(db, { organizationId, employeeId, year, month, today: new Date() });
    workingDaysInMonth = days.filter((d) => d.status !== "WEEK_OFF" && d.status !== "HOLIDAY").length;
  }

  const daysInMonth = lopBasis === "WORKING_DAYS" ? workingDaysInMonth : calendarDaysInMonth;

  // Total LOP = non-employed days + LOP from leave/absence within employed period.
  const totalLop = Math.min(Math.round(nonEmployedDays + lopFromLeaveAndAbsence), daysInMonth);

  return { daysInMonth, lopDays: totalLop, paidDays: daysInMonth - totalLop, warnings };
};
