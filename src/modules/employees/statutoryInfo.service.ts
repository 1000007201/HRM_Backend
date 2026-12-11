import type { Prisma, PrismaClient, PaymentMode, VpfType, PfBase, EsiMode } from "../../generated/prisma/client.js";
import { AppError } from "../../core/errors.js";
import { encrypt, decrypt, blindIndex, last4 } from "../../core/crypto.js";
import { writeAuditLog } from "./auditLog.service.js";
import { maskPan, maskGeneric } from "./statutoryValidation.js";

type Db = PrismaClient | Prisma.TransactionClient;

export interface MaskedStatutoryInfo {
  panMasked: string | null;
  uanMasked: string | null;
  esicNumberMasked: string | null;
  bankAccountMasked: string | null;
  bankIfsc: string | null;
  bankName: string | null;
  accountHolderName: string | null;
  paymentMode: PaymentMode;
  fatherOrSpouseName: string | null;
  pfApplicable: boolean | null;
  pfOptOutReason: string | null;
  pfExcludedDeclared: boolean;
  pfExcludedDeclaredDate: string | null;
  pfOnActualWages: boolean | null;
  employeePfBaseOverride: PfBase | null;
  employerPfBaseOverride: PfBase | null;
  customCapOverride: string | null;
  epsEligible: boolean | null;
  esiApplicable: boolean | null;
  esiMode: EsiMode;
  esiExemptReason: string | null;
  isPersonWithDisability: boolean;
  ptApplicable: boolean | null;
  vpfType: VpfType;
  vpfValue: string | null;
}

const toMasked = (row: NonNullable<Awaited<ReturnType<Db["employeeStatutoryInfo"]["findUnique"]>>>): MaskedStatutoryInfo => ({
  panMasked: row.panLast4 ? maskPan(row.panLast4) : null,
  uanMasked: row.uanLast4 ? maskGeneric(row.uanLast4) : null,
  esicNumberMasked: row.esicNumberLast4 ? maskGeneric(row.esicNumberLast4) : null,
  bankAccountMasked: row.bankAccountLast4 ? maskGeneric(row.bankAccountLast4) : null,
  bankIfsc: row.bankIfsc,
  bankName: row.bankName,
  accountHolderName: row.accountHolderName,
  paymentMode: row.paymentMode,
  fatherOrSpouseName: row.fatherOrSpouseName,
  pfApplicable: row.pfApplicable,
  pfOptOutReason: row.pfOptOutReason,
  pfExcludedDeclared: row.pfExcludedDeclared,
  pfExcludedDeclaredDate: row.pfExcludedDeclaredDate?.toISOString().slice(0, 10) ?? null,
  pfOnActualWages: row.pfOnActualWages,
  employeePfBaseOverride: row.employeePfBaseOverride,
  employerPfBaseOverride: row.employerPfBaseOverride,
  customCapOverride: row.customCapOverride?.toString() ?? null,
  epsEligible: row.epsEligible,
  esiApplicable: row.esiApplicable,
  esiMode: row.esiMode,
  esiExemptReason: row.esiExemptReason,
  isPersonWithDisability: row.isPersonWithDisability,
  ptApplicable: row.ptApplicable,
  vpfType: row.vpfType,
  vpfValue: row.vpfValue?.toString() ?? null,
});

export const getStatutoryInfoMasked = async (
  db: Db,
  params: { organizationId: string; employeeId: string },
): Promise<MaskedStatutoryInfo | null> => {
  const row = await db.employeeStatutoryInfo.findUnique({
    where: { employeeId: params.employeeId },
  });
  if (!row || row.organizationId !== params.organizationId) return null;
  return toMasked(row);
};

export const revealStatutoryFields = async (
  db: Db,
  params: {
    organizationId: string;
    employeeId: string;
    actorEmployeeId: string;
    fields: string[];
  },
): Promise<Record<string, string | null>> => {
  const row = await db.employeeStatutoryInfo.findUnique({
    where: { employeeId: params.employeeId },
  });
  if (!row || row.organizationId !== params.organizationId) {
    throw new AppError(404, "NOT_FOUND", "Statutory info not found");
  }

  const result: Record<string, string | null> = {};
  const encryptedFieldMap: Record<string, string | null> = {
    pan: row.panEncrypted,
    uan: row.uanEncrypted,
    esicNumber: row.esicNumberEncrypted,
    bankAccount: row.bankAccountEncrypted,
  };

  for (const field of params.fields) {
    const encrypted = encryptedFieldMap[field];
    result[field] = encrypted ? decrypt(encrypted) : null;
  }

  await writeAuditLog(db, {
    organizationId: params.organizationId,
    actorEmployeeId: params.actorEmployeeId,
    action: "REVEAL",
    entityType: "EmployeeStatutoryInfo",
    entityId: params.employeeId,
    metadata: { fields: params.fields },
  });

  return result;
};

export interface UpsertStatutoryInfoParams {
  organizationId: string;
  employeeId: string;
  actorEmployeeId: string;
  pan?: string | null;
  uan?: string | null;
  esicNumber?: string | null;
  bankAccount?: string | null;
  bankIfsc?: string | null;
  bankName?: string | null;
  accountHolderName?: string | null;
  paymentMode?: PaymentMode;
  fatherOrSpouseName?: string | null;
  pfApplicable?: boolean | null;
  pfOptOutReason?: string | null;
  pfExcludedDeclared?: boolean;
  pfExcludedDeclaredDate?: string | null;
  pfOnActualWages?: boolean | null;
  employeePfBaseOverride?: PfBase | null;
  employerPfBaseOverride?: PfBase | null;
  customCapOverride?: number | null;
  epsEligible?: boolean | null;
  esiApplicable?: boolean | null;
  esiMode?: EsiMode;
  esiExemptReason?: string | null;
  isPersonWithDisability?: boolean;
  ptApplicable?: boolean | null;
  vpfType?: VpfType;
  vpfValue?: number | null;
}

export const upsertStatutoryInfo = async (
  db: Db,
  params: UpsertStatutoryInfoParams,
): Promise<MaskedStatutoryInfo> => {
  const { organizationId, employeeId, actorEmployeeId, ...fields } = params;

  const employee = await db.employee.findFirst({
    where: { id: employeeId, organizationId },
    select: { id: true },
  });
  if (!employee) throw new AppError(404, "NOT_FOUND", "Employee not found");

  const data: Record<string, unknown> = {};

  if (fields.pan !== undefined) {
    if (fields.pan) {
      data.panEncrypted = encrypt(fields.pan);
      data.panLast4 = last4(fields.pan);
      data.panBlindIndex = blindIndex(fields.pan);
    } else {
      data.panEncrypted = null;
      data.panLast4 = null;
      data.panBlindIndex = null;
    }
  }
  if (fields.uan !== undefined) {
    data.uanEncrypted = fields.uan ? encrypt(fields.uan) : null;
    data.uanLast4 = fields.uan ? last4(fields.uan) : null;
  }
  if (fields.esicNumber !== undefined) {
    data.esicNumberEncrypted = fields.esicNumber ? encrypt(fields.esicNumber) : null;
    data.esicNumberLast4 = fields.esicNumber ? last4(fields.esicNumber) : null;
  }
  if (fields.bankAccount !== undefined) {
    data.bankAccountEncrypted = fields.bankAccount ? encrypt(fields.bankAccount) : null;
    data.bankAccountLast4 = fields.bankAccount ? last4(fields.bankAccount) : null;
  }
  if (fields.bankIfsc !== undefined) data.bankIfsc = fields.bankIfsc;
  if (fields.bankName !== undefined) data.bankName = fields.bankName;
  if (fields.accountHolderName !== undefined) data.accountHolderName = fields.accountHolderName;
  if (fields.paymentMode !== undefined) data.paymentMode = fields.paymentMode;
  if (fields.fatherOrSpouseName !== undefined) data.fatherOrSpouseName = fields.fatherOrSpouseName;
  if (fields.pfApplicable !== undefined) data.pfApplicable = fields.pfApplicable;
  if (fields.pfOptOutReason !== undefined) data.pfOptOutReason = fields.pfOptOutReason;
  if (fields.pfExcludedDeclared !== undefined) data.pfExcludedDeclared = fields.pfExcludedDeclared;
  if (fields.pfExcludedDeclaredDate !== undefined) data.pfExcludedDeclaredDate = fields.pfExcludedDeclaredDate ? new Date(fields.pfExcludedDeclaredDate) : null;
  if (fields.pfOnActualWages !== undefined) data.pfOnActualWages = fields.pfOnActualWages;
  if (fields.employeePfBaseOverride !== undefined) data.employeePfBaseOverride = fields.employeePfBaseOverride;
  if (fields.employerPfBaseOverride !== undefined) data.employerPfBaseOverride = fields.employerPfBaseOverride;
  if (fields.customCapOverride !== undefined) data.customCapOverride = fields.customCapOverride;
  if (fields.epsEligible !== undefined) data.epsEligible = fields.epsEligible;
  if (fields.esiApplicable !== undefined) data.esiApplicable = fields.esiApplicable;
  if (fields.esiMode !== undefined) data.esiMode = fields.esiMode;
  if (fields.esiExemptReason !== undefined) data.esiExemptReason = fields.esiExemptReason;
  if (fields.isPersonWithDisability !== undefined) data.isPersonWithDisability = fields.isPersonWithDisability;
  if (fields.ptApplicable !== undefined) data.ptApplicable = fields.ptApplicable;
  if (fields.vpfType !== undefined) data.vpfType = fields.vpfType;
  if (fields.vpfValue !== undefined) data.vpfValue = fields.vpfValue;

  const row = await db.employeeStatutoryInfo.upsert({
    where: { employeeId },
    create: { employeeId, organizationId, ...data } as Prisma.EmployeeStatutoryInfoUncheckedCreateInput,
    update: data as Prisma.EmployeeStatutoryInfoUncheckedUpdateInput,
  });

  await writeAuditLog(db, {
    organizationId,
    actorEmployeeId,
    action: "UPSERT",
    entityType: "EmployeeStatutoryInfo",
    entityId: employeeId,
    metadata: { fieldsChanged: Object.keys(fields).filter((k) => (fields as Record<string, unknown>)[k] !== undefined) },
  });

  return toMasked(row);
};
