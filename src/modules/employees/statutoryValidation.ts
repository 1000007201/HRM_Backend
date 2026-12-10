import { z } from "zod";

// Formats marked "verify" — confirm with CA/compliance team.

// PAN: AAAAA9999A (5 alpha, 4 digits, 1 alpha) — verify format
const panRegex = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
export const panSchema = z.string().trim().toUpperCase().regex(panRegex, "Invalid PAN format (expected AAAAA9999A)");

// UAN: 12 digits — verify format
const uanRegex = /^[0-9]{12}$/;
export const uanSchema = z.string().trim().regex(uanRegex, "Invalid UAN format (expected 12 digits)");

// ESIC IP number: 10 digits — verify format
const esicRegex = /^[0-9]{10}$/;
export const esicSchema = z.string().trim().regex(esicRegex, "Invalid ESIC number format (expected 10 digits)");

// IFSC: 4 alpha + 0 + 6 alphanumeric — verify format
const ifscRegex = /^[A-Z]{4}0[A-Z0-9]{6}$/;
export const ifscSchema = z.string().trim().toUpperCase().regex(ifscRegex, "Invalid IFSC format (expected AAAA0XXXXXX)");

// Bank account number: 9–18 digits — verify range
const accountRegex = /^[0-9]{9,18}$/;
export const bankAccountSchema = z.string().trim().regex(accountRegex, "Invalid account number (expected 9–18 digits)");

export const paymentModeSchema = z.enum(["BANK_TRANSFER", "CHEQUE", "CASH"]);
export const vpfTypeSchema = z.enum(["NONE", "PERCENT", "AMOUNT"]);

// Masking helpers — never expose full values in normal API responses.
export const maskPan = (last4: string): string => `XXXXX${last4.slice(0, 4)}X`;
export const maskGeneric = (last4: string): string => `••••${last4}`;
