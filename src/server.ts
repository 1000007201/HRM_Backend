import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import { env, isProduction } from "./env.js";
import authPlugin from "./core/plugins/auth.js";
import authGuardPlugin from "./core/plugins/authGuard.js";
import { registerErrorHandler } from "./core/plugins/errorHandler.js";
import { healthRoutes } from "./modules/health/health.routes.js";
import { registerCompanyRoutes } from "./modules/identity/registerCompany.routes.js";
import { invitationRoutes } from "./modules/identity/invitations.routes.js";
import { employeeRoutes } from "./modules/employees/employees.routes.js";
import { employeeDocumentRoutes, MAX_DOCUMENT_SIZE_BYTES } from "./modules/employees/employeeDocuments.routes.js";
import { departmentRoutes } from "./modules/departments/departments.routes.js";
import { leaveRoutes } from "./modules/leave/leave.routes.js";
import { leaveRequestRoutes } from "./modules/leave/leaveRequests.routes.js";
import { systemAccrualRoutes } from "./modules/leave/systemAccrual.routes.js";
import { holidayRoutes } from "./modules/holidays/holidays.routes.js";
import { attendanceRoutes } from "./modules/attendance/attendance.routes.js";
import { attendanceSettingsRoutes } from "./modules/attendance/attendanceSettings.routes.js";
import { regularizationRoutes } from "./modules/attendance/regularizations.routes.js";
import { expenseTypeRoutes } from "./modules/expenses/expenseTypes.routes.js";
import { expenseRequestRoutes } from "./modules/expenses/expenseRequests.routes.js";
import { expenseAttachmentRoutes } from "./modules/expenses/expenseAttachments.routes.js";
import { currencyRoutes } from "./modules/currency/currency.routes.js";
import { systemCurrencyRoutes } from "./modules/currency/systemCurrency.routes.js";
import { salaryComponentRoutes } from "./modules/salary/salaryComponents.routes.js";
import { salaryStructureRoutes } from "./modules/salary/salaryStructures.routes.js";
import { payrollSettingsRoutes } from "./modules/payroll/payrollSettings.routes.js";
import { payrollRunRoutes } from "./modules/payroll/payrollRuns.routes.js";
import { payslipRoutes } from "./modules/payroll/payslips.routes.js";
import { taxDeclarationRoutes } from "./modules/payroll/taxDeclaration.routes.js";
import { statutoryInfoRoutes } from "./modules/employees/statutoryInfo.routes.js";
import { statutoryBulkImportRoutes } from "./modules/employees/statutoryBulkImport.routes.js";
import { openingBalanceRoutes } from "./modules/payroll/openingBalance.routes.js";
import { adjustmentRoutes } from "./modules/payroll/adjustment.routes.js";
import { auditLogRoutes } from "./modules/payroll/auditLog.routes.js";
import { exportsRoutes } from "./modules/payroll/exports/exports.routes.js";
import { tdsChallanRoutes } from "./modules/payroll/tdsChallan.routes.js";
import { complianceRoutes } from "./modules/payroll/form130.routes.js";

export const buildApp = (): FastifyInstance => {
  const app = Fastify({
    logger: isProduction
      ? true
      : {
          transport: {
            target: "pino-pretty",
            options: { colorize: true, translateTime: "HH:MM:ss", ignore: "pid,hostname" },
          },
        },
  });

  app.register(cors, {
    origin: env.FRONTEND_ORIGIN,
    credentials: true,
    methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"],
  });
  app.register(multipart, { limits: { fileSize: MAX_DOCUMENT_SIZE_BYTES, files: 1 } });

  // fp-wrapped plugins: decorator + hooks escape encapsulation so they're
  // available inside the /api scope below. The auth catch-all route
  // (/api/auth/*) is hardcoded in auth.ts and stays at root.
  app.register(authPlugin);
  app.register(authGuardPlugin);
  registerErrorHandler(app);

  // Every application route lives under /api.
  app.register(
    async (api) => {
      api.register(healthRoutes);
      api.register(registerCompanyRoutes);
      api.register(invitationRoutes);
      api.register(employeeRoutes);
      api.register(employeeDocumentRoutes);
      api.register(departmentRoutes);
      api.register(leaveRoutes);
      api.register(leaveRequestRoutes);
      api.register(systemAccrualRoutes);
      api.register(holidayRoutes);
      api.register(attendanceRoutes);
      api.register(attendanceSettingsRoutes);
      api.register(regularizationRoutes);
      api.register(expenseTypeRoutes);
      api.register(expenseRequestRoutes);
      api.register(expenseAttachmentRoutes);
      api.register(currencyRoutes);
      api.register(systemCurrencyRoutes);
      api.register(salaryComponentRoutes);
      api.register(salaryStructureRoutes);
      api.register(payrollSettingsRoutes);
      api.register(payrollRunRoutes);
      api.register(payslipRoutes);
      api.register(taxDeclarationRoutes);
      api.register(statutoryInfoRoutes);
      api.register(statutoryBulkImportRoutes);
      api.register(openingBalanceRoutes);
      api.register(adjustmentRoutes);
      api.register(auditLogRoutes);
      api.register(exportsRoutes);
      api.register(tdsChallanRoutes);
      api.register(complianceRoutes);
    },
    { prefix: "/api" },
  );

  return app;
};
