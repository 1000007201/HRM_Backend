import { Prisma, type CalcType, type PrismaClient } from "../../generated/prisma/client.js";
import { AppError } from "../../core/errors.js";
import { computeCtcBreakdown, type CtcBreakdownResult, type CtcComponentInput, type CtcInclusions, type StatutoryRatesForCtc } from "./salaryComputation.js";
import { getOrCreatePayrollSettings } from "../payroll/payrollSettings.service.js";
import { getStatutoryRatesForPeriod } from "../payroll/statutoryConfig.service.js";

const structureInclude = { components: { include: { component: true } } } as const;

/** Indian-style ₹ formatting: ₹12,00,000 */
const formatInr = (amount: number): string =>
  `₹${amount.toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;

// ── Line calc types (API-level, 4 user-friendly values) ──

export const LINE_CALC_TYPES = ["FIXED", "PERCENT_OF_CTC", "PERCENT_OF_BASIC", "BALANCE"] as const;
export type LineCalcType = (typeof LINE_CALC_TYPES)[number];

export interface StructureLine {
  componentId: string;
  calcType: LineCalcType;
  value?: number;
}

/** Map a line to the engine's CalcType + fixedAmount/percentage/baseComponentId. */
function mapLineToEngine(line: StructureLine, basicComponentId: string | undefined): {
  calcType: CalcType;
  fixedAmount: number | null;
  percentage: number | null;
  baseComponentId: string | null;
} {
  switch (line.calcType) {
    case "FIXED":
      return { calcType: "FIXED", fixedAmount: line.value ?? 0, percentage: null, baseComponentId: null };
    case "PERCENT_OF_CTC":
      return { calcType: "PERCENTAGE", fixedAmount: null, percentage: line.value ?? 0, baseComponentId: null };
    case "PERCENT_OF_BASIC":
      return { calcType: "PERCENTAGE", fixedAmount: null, percentage: line.value ?? 0, baseComponentId: basicComponentId ?? null };
    case "BALANCE":
      return { calcType: "BALANCE", fixedAmount: null, percentage: null, baseComponentId: null };
  }
}

/** Reverse: DB CalcType + baseComponentId → user-friendly LineCalcType. */
export function toLineCalcType(calcType: CalcType, baseComponentId: string | null): LineCalcType {
  if (calcType === "FIXED") return "FIXED";
  if (calcType === "BALANCE") return "BALANCE";
  return baseComponentId ? "PERCENT_OF_BASIC" : "PERCENT_OF_CTC";
}

// ── Validation ──

export function validateLines(
  lines: StructureLine[],
  componentById: Map<string, { code: string; componentType: string; isActive: boolean }>,
  previousComponentIds: Set<string>,
): void {
  // No duplicates.
  const ids = lines.map((l) => l.componentId);
  if (new Set(ids).size !== ids.length) {
    throw new AppError(400, "VALIDATION", "Each component may only appear once");
  }

  // Every component exists.
  for (const line of lines) {
    const comp = componentById.get(line.componentId);
    if (!comp) throw new AppError(400, "VALIDATION", "Component not found in your organization");
    // Active check: inactive allowed only if on previous structure.
    if (!comp.isActive && !previousComponentIds.has(line.componentId)) {
      throw new AppError(422, "VALIDATION", `Component "${line.componentId}" is inactive and was not on the previous structure`);
    }
  }

  // Exactly one BALANCE among earnings.
  const balanceLines = lines.filter((l) => {
    const comp = componentById.get(l.componentId);
    return l.calcType === "BALANCE" && comp?.componentType === "EARNING";
  });
  if (balanceLines.length !== 1) {
    throw new AppError(422, "VALIDATION", "Exactly one earning component must use the Balance calc type");
  }

  // BASIC must be present.
  const hasBasic = lines.some((l) => {
    const comp = componentById.get(l.componentId);
    return comp?.code.toUpperCase() === "BASIC" || comp?.code.toUpperCase() === "BASIC_PAY";
  });
  if (!hasBasic) {
    throw new AppError(422, "VALIDATION", "A Basic Pay component is required");
  }

  // FIXED/PERCENTAGE lines need a value.
  for (const line of lines) {
    if ((line.calcType === "FIXED" || line.calcType === "PERCENT_OF_CTC" || line.calcType === "PERCENT_OF_BASIC") && (line.value === undefined || line.value === null)) {
      throw new AppError(400, "VALIDATION", "Fixed and percentage lines require a value");
    }
  }
}

// ── Shared CTC breakdown computation (single source of truth) ──

export interface BuildCtcBreakdownParams {
  organizationId: string;
  employeeId: string;
  annualCtc: number;
  lines: StructureLine[];
  previousComponentIds?: Set<string>;
}

export const buildCtcBreakdownForEmployee = async (
  prisma: PrismaClient,
  params: BuildCtcBreakdownParams,
): Promise<CtcBreakdownResult> => {
  const { organizationId, employeeId, annualCtc, lines, previousComponentIds = new Set() } = params;

  const componentIds = lines.map((l) => l.componentId);
  const salaryComponents = await prisma.salaryComponent.findMany({
    where: { id: { in: componentIds }, organizationId },
  });
  const componentById = new Map(salaryComponents.map((c) => [c.id, c]));

  validateLines(lines, componentById as Map<string, { code: string; componentType: string; isActive: boolean }>, previousComponentIds);

  // Find the Basic component (for PERCENT_OF_BASIC mapping).
  const basicComponent = salaryComponents.find((c) => c.code.toUpperCase() === "BASIC" || c.code.toUpperCase() === "BASIC_PAY");

  const settings = await getOrCreatePayrollSettings(prisma, { organizationId });
  const rates = await getStatutoryRatesForPeriod(prisma, new Date());

  const statInfo = await prisma.employeeStatutoryInfo.findUnique({ where: { employeeId } });
  const pfApplicable = statInfo?.pfApplicable ?? settings.pfEnabled;
  const esiApplicable = statInfo?.esiApplicable ?? settings.esiEnabled;
  const employerPfBase = statInfo?.employerPfBaseOverride ?? settings.employerPfBase;
  const customCap = statInfo?.customCapOverride?.toNumber() ?? settings.customCapAmount?.toNumber();

  // Merge line overrides onto component catalog data.
  const components: CtcComponentInput[] = lines.map((line) => {
    const comp = componentById.get(line.componentId)!;
    const mapped = mapLineToEngine(line, basicComponent?.id);
    return {
      id: comp.id,
      sequence: comp.sequence,
      calcType: mapped.calcType,
      fixedAmount: mapped.fixedAmount,
      percentage: mapped.percentage,
      baseComponentId: mapped.baseComponentId,
      componentType: comp.componentType,
      isPfApplicable: comp.isPfApplicable,
      name: comp.name,
      code: comp.code,
    };
  });

  const statutory: StatutoryRatesForCtc = {
    pfEmployerRate: rates.pf.employerRate.toNumber(),
    pfWageCeiling: rates.pf.wageCeiling.toNumber(),
    edliRate: rates.pf.edliRate.toNumber(),
    edliCeiling: rates.pf.edliCeiling.toNumber(),
    adminChargeRate: rates.pf.adminChargeRate.toNumber(),
    esiEmployerRate: rates.esi.employerRate.toNumber(),
    esiGrossCeiling: rates.esi.grossCeiling.toNumber(),
  };

  const ctcInclusions: CtcInclusions = {
    employerPf: settings.ctcIncludesEmployerPf,
    employerEsi: settings.ctcIncludesEmployerEsi,
    gratuity: settings.ctcIncludesGratuity,
    edli: settings.ctcIncludesEdli,
    adminCharge: settings.ctcIncludesAdminCharge,
  };

  return computeCtcBreakdown({
    annualCtc,
    components,
    statutory,
    ctcInclusions,
    pfBase: employerPfBase,
    customCapAmount: customCap,
    pfApplicable,
    esiApplicable,
    minimumBasicPercent: settings.minimumBasicPercentOfCtc?.toNumber(),
  });
};

// ── Create / save ──

export interface CreateSalaryStructureParams {
  organizationId: string;
  employeeId: string;
  annualCtc: number;
  effectiveFrom: Date;
  lines: StructureLine[];
}

export interface RevisionDelta {
  componentId: string;
  name: string;
  previousAnnual: number;
  newAnnual: number;
  change: number;
}

export interface CreateSalaryStructureResult {
  structure: Awaited<ReturnType<typeof createSalaryStructureInner>>;
  previousStructure?: { annualCtc: number; effectiveFrom: Date };
  deltas?: RevisionDelta[];
  ctcIncrement?: { amount: number; percent: number };
  arrearsFlag: boolean;
  midMonthWarning: boolean;
}

const createSalaryStructureInner = async (
  tx: Prisma.TransactionClient,
  structureData: {
    organizationId: string;
    employeeId: string;
    annualCtc: number;
    effectiveFrom: Date;
    grossAnnual: number;
    employerPfAnnual: number;
    employerEsiAnnual: number;
    edliAnnual: number;
    adminChargeAnnual: number;
    employerTotal: number;
  },
  componentRows: { componentId: string; monthlyAmount: number; annualAmount: number; lineCalcType: CalcType; lineValue: number | null; lineBaseComponentId: string | null }[],
) => {
  const structure = await tx.salaryStructure.create({ data: structureData });
  await tx.salaryStructureComponent.createMany({
    data: componentRows.map((c) => ({
      structureId: structure.id,
      componentId: c.componentId,
      monthlyAmount: c.monthlyAmount,
      annualAmount: c.annualAmount,
      lineCalcType: c.lineCalcType,
      lineValue: c.lineValue,
      lineBaseComponentId: c.lineBaseComponentId,
    })),
  });
  return tx.salaryStructure.findUniqueOrThrow({ where: { id: structure.id }, include: structureInclude });
};

export const createSalaryStructure = async (prisma: PrismaClient, params: CreateSalaryStructureParams): Promise<CreateSalaryStructureResult> => {
  const { organizationId, employeeId, annualCtc, effectiveFrom, lines } = params;

  const employee = await prisma.employee.findFirst({ where: { id: employeeId, organizationId } });
  if (!employee) throw new AppError(404, "NOT_FOUND", "Employee not found");

  if (lines.length === 0) throw new AppError(400, "VALIDATION", "At least one component is required");

  // Get previous structure for inactive-component check and delta.
  const prevStructure = await prisma.salaryStructure.findFirst({
    where: { employeeId, effectiveTo: null },
    include: structureInclude,
  });
  const previousComponentIds = new Set((prevStructure?.components ?? []).map((c) => c.componentId));

  const result = await buildCtcBreakdownForEmployee(prisma, { organizationId, employeeId, annualCtc, lines, previousComponentIds });

  if (result.earnings.length === 0) {
    const excessWarning = result.warnings.find((w) => w.includes("exceed CTC"));
    if (excessWarning) {
      const excess = excessWarning.match(/₹([\d.]+)/)?.[1] ?? "0";
      throw new AppError(400, "VALIDATION", `Reduce fixed components by ${formatInr(Number(excess))} — they exceed the CTC of ${formatInr(annualCtc)}`);
    }
    throw new AppError(400, "VALIDATION", "Could not compute a valid salary breakdown for this CTC");
  }

  // Find the Basic component for mapping.
  const componentIds = lines.map((l) => l.componentId);
  const salaryComponents = await prisma.salaryComponent.findMany({ where: { id: { in: componentIds }, organizationId } });
  const basicComponent = salaryComponents.find((c) => c.code.toUpperCase() === "BASIC" || c.code.toUpperCase() === "BASIC_PAY");

  // Build component rows with line overrides.
  const lineByComponentId = new Map(lines.map((l) => [l.componentId, l]));
  const componentRows = [
    ...result.earnings.map((e) => {
      const line = lineByComponentId.get(e.componentId)!;
      const mapped = mapLineToEngine(line, basicComponent?.id);
      return {
        componentId: e.componentId,
        monthlyAmount: e.monthlyAmount,
        annualAmount: e.annualAmount,
        lineCalcType: mapped.calcType,
        lineValue: mapped.fixedAmount ?? mapped.percentage,
        lineBaseComponentId: mapped.baseComponentId,
      };
    }),
    ...result.employerContributions
      .filter((c) => c.source === "component" && c.componentId)
      .map((c) => {
        const line = lineByComponentId.get(c.componentId!);
        const mapped = line ? mapLineToEngine(line, basicComponent?.id) : { calcType: "PERCENTAGE" as CalcType, fixedAmount: null, percentage: null, baseComponentId: null };
        return {
          componentId: c.componentId!,
          monthlyAmount: c.monthlyAmount,
          annualAmount: c.annualAmount,
          lineCalcType: mapped.calcType,
          lineValue: mapped.fixedAmount ?? mapped.percentage,
          lineBaseComponentId: mapped.baseComponentId,
        };
      }),
  ];

  // Statutory snapshot.
  const findStatutory = (name: string) =>
    result.employerContributions.find((c) => c.source === "statutory" && c.name === name)?.annualAmount ?? 0;

  // Arrears flag: effectiveFrom falls in a month with an APPROVED/PAID payroll run.
  const efMonth = effectiveFrom.getUTCMonth() + 1;
  const efYear = effectiveFrom.getUTCFullYear();
  const payrollInMonth = await prisma.payrollRun.findFirst({
    where: { organizationId, month: efMonth, year: efYear, status: { in: ["APPROVED", "PAID"] } },
  });
  const arrearsFlag = !!payrollInMonth;
  const midMonthWarning = effectiveFrom.getUTCDate() !== 1;

  const structure = await prisma.$transaction(
    async (tx) => {
      if (prevStructure) {
        if (effectiveFrom <= prevStructure.effectiveFrom) {
          throw new AppError(400, "VALIDATION", "New structure must start after the current one");
        }
        const closesOldStructureOn = new Date(effectiveFrom);
        closesOldStructureOn.setUTCDate(closesOldStructureOn.getUTCDate() - 1);
        await tx.salaryStructure.update({
          where: { id: prevStructure.id },
          data: { effectiveTo: closesOldStructureOn },
        });
      }

      return createSalaryStructureInner(tx, {
        organizationId, employeeId, annualCtc, effectiveFrom,
        grossAnnual: result.grossAnnual,
        employerPfAnnual: findStatutory("Employer PF"),
        employerEsiAnnual: findStatutory("Employer ESI"),
        edliAnnual: findStatutory("EDLI"),
        adminChargeAnnual: findStatutory("PF Admin Charges"),
        employerTotal: result.employerTotal,
      }, componentRows);
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );

  // Revision deltas.
  let deltas: RevisionDelta[] | undefined;
  let ctcIncrement: { amount: number; percent: number } | undefined;
  if (prevStructure) {
    const prevByCompId = new Map(prevStructure.components.map((c) => [c.componentId, c]));
    const allCompIds = new Set([...prevByCompId.keys(), ...componentRows.map((r) => r.componentId)]);
    const compNameById = new Map(salaryComponents.map((c) => [c.id, c.name]));

    deltas = [...allCompIds].map((compId) => {
      const prev = prevByCompId.get(compId);
      const curr = componentRows.find((r) => r.componentId === compId);
      return {
        componentId: compId,
        name: compNameById.get(compId) ?? compId,
        previousAnnual: prev ? prev.annualAmount.toNumber() : 0,
        newAnnual: curr?.annualAmount ?? 0,
        change: (curr?.annualAmount ?? 0) - (prev ? prev.annualAmount.toNumber() : 0),
      };
    }).filter((d) => d.change !== 0);

    const prevCtc = prevStructure.annualCtc.toNumber();
    if (prevCtc > 0) {
      ctcIncrement = {
        amount: annualCtc - prevCtc,
        percent: ((annualCtc - prevCtc) / prevCtc) * 100,
      };
    }
  }

  return { structure, previousStructure: prevStructure ? { annualCtc: prevStructure.annualCtc.toNumber(), effectiveFrom: prevStructure.effectiveFrom } : undefined, deltas, ctcIncrement, arrearsFlag, midMonthWarning };
};

export const getActiveSalaryStructure = async (
  prisma: PrismaClient,
  params: { organizationId: string; employeeId: string },
) => {
  const { organizationId, employeeId } = params;
  const employee = await prisma.employee.findFirst({ where: { id: employeeId, organizationId } });
  if (!employee) throw new AppError(404, "NOT_FOUND", "Employee not found");

  const structure = await prisma.salaryStructure.findFirst({
    where: { employeeId, effectiveTo: null },
    include: structureInclude,
  });
  if (!structure) throw new AppError(404, "NOT_FOUND", "This employee has no active salary structure");
  return structure;
};

export const listSalaryStructureHistory = async (
  prisma: PrismaClient,
  params: { organizationId: string; employeeId: string },
) => {
  const { organizationId, employeeId } = params;
  const employee = await prisma.employee.findFirst({ where: { id: employeeId, organizationId } });
  if (!employee) throw new AppError(404, "NOT_FOUND", "Employee not found");

  return prisma.salaryStructure.findMany({
    where: { employeeId },
    include: structureInclude,
    orderBy: { effectiveFrom: "desc" },
  });
};

// ── Template CRUD ──

export interface TemplateLine {
  componentId: string;
  calcType: LineCalcType;
  value?: number;
}

const templateInclude = { lines: { include: { component: true } } } as const;

export const listSalaryTemplates = async (prisma: PrismaClient, params: { organizationId: string }) => {
  return prisma.salaryTemplate.findMany({
    where: { organizationId: params.organizationId },
    include: templateInclude,
    orderBy: { name: "asc" },
  });
};

export const getSalaryTemplate = async (prisma: PrismaClient, params: { organizationId: string; id: string }) => {
  const template = await prisma.salaryTemplate.findFirst({
    where: { id: params.id, organizationId: params.organizationId },
    include: templateInclude,
  });
  if (!template) throw new AppError(404, "NOT_FOUND", "Template not found");
  return template;
};

export const createSalaryTemplate = async (
  prisma: PrismaClient,
  params: { organizationId: string; name: string; lines: TemplateLine[] },
) => {
  const { organizationId, name, lines } = params;

  // Validate components exist.
  const componentIds = lines.map((l) => l.componentId);
  const components = await prisma.salaryComponent.findMany({ where: { id: { in: componentIds }, organizationId, isActive: true } });
  if (components.length !== componentIds.length) {
    throw new AppError(400, "VALIDATION", "Every component must be an active component in your organization");
  }

  const basicComponent = components.find((c) => c.code.toUpperCase() === "BASIC" || c.code.toUpperCase() === "BASIC_PAY");

  return prisma.salaryTemplate.create({
    data: {
      organizationId,
      name,
      lines: {
        create: lines.map((l) => {
          const mapped = mapLineToEngine(l, basicComponent?.id);
          return {
            componentId: l.componentId,
            calcType: mapped.calcType,
            value: mapped.fixedAmount ?? mapped.percentage,
            baseComponentId: mapped.baseComponentId,
          };
        }),
      },
    },
    include: templateInclude,
  });
};

export const updateSalaryTemplate = async (
  prisma: PrismaClient,
  params: { organizationId: string; id: string; name?: string; lines?: TemplateLine[] },
) => {
  const { organizationId, id, name, lines } = params;
  const existing = await prisma.salaryTemplate.findFirst({ where: { id, organizationId } });
  if (!existing) throw new AppError(404, "NOT_FOUND", "Template not found");

  if (lines) {
    const componentIds = lines.map((l) => l.componentId);
    const components = await prisma.salaryComponent.findMany({ where: { id: { in: componentIds }, organizationId, isActive: true } });
    if (components.length !== componentIds.length) {
      throw new AppError(400, "VALIDATION", "Every component must be an active component in your organization");
    }
    const basicComponent = components.find((c) => c.code.toUpperCase() === "BASIC" || c.code.toUpperCase() === "BASIC_PAY");

    await prisma.$transaction([
      prisma.salaryTemplateLine.deleteMany({ where: { templateId: id } }),
      prisma.salaryTemplate.update({
        where: { id },
        data: {
          ...(name !== undefined ? { name } : {}),
          lines: {
            create: lines.map((l) => {
              const mapped = mapLineToEngine(l, basicComponent?.id);
              return {
                componentId: l.componentId,
                calcType: mapped.calcType,
                value: mapped.fixedAmount ?? mapped.percentage,
                baseComponentId: mapped.baseComponentId,
              };
            }),
          },
        },
      }),
    ]);
  } else if (name !== undefined) {
    await prisma.salaryTemplate.update({ where: { id }, data: { name } });
  }

  return prisma.salaryTemplate.findUniqueOrThrow({ where: { id }, include: templateInclude });
};

export const deleteSalaryTemplate = async (prisma: PrismaClient, params: { organizationId: string; id: string }) => {
  const existing = await prisma.salaryTemplate.findFirst({ where: { id: params.id, organizationId: params.organizationId } });
  if (!existing) throw new AppError(404, "NOT_FOUND", "Template not found");
  await prisma.salaryTemplate.delete({ where: { id: params.id } });
};
