import type { Prisma, PrismaClient } from "../../generated/prisma/client.js";
import { STATUTORY_COMPONENT_NAMES } from "./engine.js";
import { type Decimal, D, ZERO } from "./rounding.js";

type Db = PrismaClient | Prisma.TransactionClient;

export interface YtdFigures {
  ytdEarnings: Decimal;
  ytdTdsDeducted: Decimal;
}

const fyStartYear = (month: number, year: number): number => (month >= 4 ? year : year - 1);

export const getYtdFigures = async (
  db: Db,
  params: { organizationId: string; employeeId: string; month: number; year: number },
): Promise<YtdFigures> => {
  const { organizationId, employeeId, month, year } = params;
  const startYear = fyStartYear(month, year);

  const payslips = await db.payslip.findMany({
    where: {
      employeeId,
      payrollRun: {
        organizationId,
        status: { in: ["APPROVED", "PAID"] },
        OR: [
          { year: startYear, month: { gte: 4 } },
          { year: startYear + 1, month: { lte: 3 } },
        ],
      },
    },
    select: { grossEarnings: true, components: { where: { name: STATUTORY_COMPONENT_NAMES.TDS }, select: { amount: true } } },
  });

  let ytdEarnings: Decimal = ZERO;
  let ytdTdsDeducted: Decimal = ZERO;
  for (const payslip of payslips) {
    ytdEarnings = ytdEarnings.plus(payslip.grossEarnings);
    for (const component of payslip.components) {
      ytdTdsDeducted = ytdTdsDeducted.plus(component.amount);
    }
  }

  return { ytdEarnings, ytdTdsDeducted };
};
