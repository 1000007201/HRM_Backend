import type { FastifyInstance } from "fastify";
import { ok } from "../../core/response.js";
import { env } from "../../env.js";

export const meRoutes = async (app: FastifyInstance) => {
  // Returns whether the current session user is a platform admin.
  // No org context required — only needs a valid session.
  app.get("/me/platform-admin", async (request) => {
    const session = await request.getSession();
    if (!session) return ok({ isPlatformAdmin: false });
    const email = session.user.email.toLowerCase();
    return ok({ isPlatformAdmin: env.PLATFORM_ADMIN_EMAILS.includes(email) });
  });
};
