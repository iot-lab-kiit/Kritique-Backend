import { createMiddleware } from "hono/factory";
import { apiError } from "./error";
import type { TenantEnv } from "./tenant";

// The only place that decides who is an admin. Uses `users.role` until #37
// brings role claims. The account belongs to the caller's own university, so
// an admin of one has no rights in another.
export const requireAdmin = createMiddleware<TenantEnv>(async (c, next) => {
  if (c.get("account")?.role !== "admin") {
    return apiError(
      c,
      403,
      "FORBIDDEN",
      "You do not have permission to perform this action.",
    );
  }
  await next();
});
