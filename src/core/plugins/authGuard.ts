import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import fp from "fastify-plugin";
import { prisma } from "../prisma.js";
import { AppError } from "../errors.js";
import { EmployeeRole } from "../../generated/prisma/client.js";
import { env } from "../../env.js";

export interface RequestAuthContext {
  userId: string;
  organizationId: string;
  employeeId: string;
  role: EmployeeRole;
}

export interface PlatformAdminContext {
  userId: string;
  email: string;
}

declare module "fastify" {
  interface FastifyRequest {
    auth: RequestAuthContext;
    platformAdmin: PlatformAdminContext;
  }
  interface FastifyInstance {
    requireAuth(request: FastifyRequest, reply: FastifyReply): Promise<void>;
    requireRole(roles: EmployeeRole[]): (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
    requirePlatformAdmin(request: FastifyRequest, reply: FastifyReply): Promise<void>;
  }
}

// Session -> active org -> the caller's own Employee row for that org. Every
// guarded route reads tenant/role off request.auth afterwards — never off the
// request body/query, which the caller controls.
const resolveAuth = async (request: FastifyRequest): Promise<RequestAuthContext> => {
  const session = await request.getSession();
  if (!session) {
    throw new AppError(401, "UNAUTHORIZED", "Unauthorized");
  }

  const organizationId = session.session.activeOrganizationId;
  if (!organizationId) {
    throw new AppError(403, "FORBIDDEN", "No active organization on session");
  }

  const employee = await prisma.employee.findUnique({ where: { userId: session.user.id } });
  if (!employee || employee.organizationId !== organizationId) {
    throw new AppError(403, "FORBIDDEN", "Not a member of this organization");
  }
  // An inactive employee is locked out of the portal entirely — deactivating
  // (see PATCH /api/employees/:id) only means something if this check exists.
  // Their Better Auth session stays alive until it expires; this just rejects
  // every guarded request in the meantime rather than proactively revoking it.
  if (!employee.isActive) {
    throw new AppError(403, "FORBIDDEN", "Your account has been deactivated");
  }

  return { userId: session.user.id, organizationId, employeeId: employee.id, role: employee.role };
};

const authGuardPlugin = async (app: FastifyInstance) => {
  app.decorate("requireAuth", async (request: FastifyRequest) => {
    request.auth = await resolveAuth(request);
  });

  app.decorate("requireRole", (roles: EmployeeRole[]) => async (request: FastifyRequest) => {
    request.auth = await resolveAuth(request);
    if (!roles.includes(request.auth.role)) {
      throw new AppError(403, "FORBIDDEN", "Forbidden");
    }
  });

  app.decorate("requirePlatformAdmin", async (request: FastifyRequest) => {
    const session = await request.getSession();
    if (!session) {
      throw new AppError(401, "UNAUTHORIZED", "Unauthorized");
    }
    const email = session.user.email.toLowerCase();
    if (!env.PLATFORM_ADMIN_EMAILS.includes(email)) {
      throw new AppError(403, "FORBIDDEN", "Platform admin access required");
    }
    request.platformAdmin = { userId: session.user.id, email };
  });
};

export default fp(authGuardPlugin, { name: "auth-guard-plugin" });
