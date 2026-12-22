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
import { meRoutes } from "./modules/identity/me.routes.js";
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
import { salaryTemplateRoutes } from "./modules/salary/salaryTemplates.routes.js";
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
import { platformStatutoryRoutes, companyStatutoryRulesRoutes } from "./modules/payroll/statutoryRules.routes.js";

const SKIP_LOG_PATHS = new Set(["/api/health", "/api/health/"]);
const SKIP_LOG_PREFIXES = ["/api/attendance/status"];
const LOG_REQUESTS_MODE = env.LOG_REQUESTS ?? (isProduction ? "true" : "compact");
const SLOW_THRESHOLD_MS = 1000;

function urlPath(url: string): string {
  const idx = url.indexOf("?");
  return idx === -1 ? url : url.slice(0, idx);
}

function shouldSkipLog(url: string, method: string, statusCode: number): boolean {
  if (statusCode >= 400) return false;
  if (method === "OPTIONS") return true;
  const path = urlPath(url);
  if (SKIP_LOG_PATHS.has(path)) return true;
  for (const prefix of SKIP_LOG_PREFIXES) {
    if (path.startsWith(prefix)) return true;
  }
  if (/\.(js|css|map|ico|png|jpg|svg|woff2?)$/.test(path)) return true;
  return false;
}

export const buildApp = (): FastifyInstance => {
  const app = Fastify({
    disableRequestLogging: true,
    logger: {
      level: env.LOG_LEVEL,
      redact: ["req.headers.authorization", "req.headers.cookie", "res.headers['set-cookie']"],
      ...(isProduction
        ? {}
        : {
            transport: {
              target: "pino-pretty",
              options: { colorize: true, translateTime: "HH:MM:ss", ignore: "pid,hostname", singleLine: true },
            },
          }),
    },
  });

  if (LOG_REQUESTS_MODE !== "false") {
    app.addHook("onResponse", (request, reply, done) => {
      const url = request.url;
      const method = request.method;
      const statusCode = reply.statusCode;

      if (shouldSkipLog(url, method, statusCode)) return done();

      const responseTimeMs = Math.round(reply.elapsedTime);
      const path = urlPath(url);
      const orgId = (request as any).auth?.organizationId as string | undefined;

      const level = statusCode >= 500 ? "error" : statusCode >= 400 ? "warn" : "info";

      if (isProduction) {
        const payload: Record<string, unknown> = {
          msg: "request completed",
          method,
          url: path,
          statusCode,
          responseTimeMs,
          reqId: request.id,
        };
        if (orgId) payload.organizationId = orgId;
        request.log[level](payload);
      } else {
        request.log[level](`${method} ${path} ${statusCode} ${responseTimeMs}ms`);
      }

      if (responseTimeMs > SLOW_THRESHOLD_MS && statusCode < 500) {
        request.log.warn({ reqId: request.id, method, url: path, responseTimeMs }, "slow request");
      }

      done();
    });
  }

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
      api.register(meRoutes);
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
      api.register(salaryTemplateRoutes);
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
      api.register(platformStatutoryRoutes);
      api.register(companyStatutoryRulesRoutes);
    },
    { prefix: "/api" },
  );
  console.log('PLATFORM_ADMIN_EMAILS =', JSON.stringify(env.PLATFORM_ADMIN_EMAILS));
  return app;
};
