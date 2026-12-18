import { Hono } from "hono";
import { z } from "zod";
import { createDb } from "../db/client";
import { feedback } from "../db/schema";
import { apiError } from "../middleware/error";
import type { TenantEnv } from "../middleware/tenant";
import { validate } from "../middleware/validate";

const routes = new Hono<TenantEnv>();
const field = (max: number) => z.string().trim().min(1).max(max);

routes.post(
  "/",
  validate(
    "json",
    z.strictObject({
      category: field(50),
      message: field(4000),
      appVersion: field(50),
      device: field(200),
    }),
  ),
  async (c) => {
    const account = c.get("account");
    // The spec has no 404 here; feedback needs an account row to belong to.
    if (!account) {
      return apiError(
        c,
        403,
        "FORBIDDEN",
        "Create the account with PUT /v2/me first.",
      );
    }

    // ponytail: shares the API_RATE_LIMITER budget (per user) until #32 sets
    // per-route limits.
    const { success } = await c.env.API_RATE_LIMITER.limit({
      key: `feedback:${account.id}`,
    });
    if (!success) {
      c.header("Retry-After", "60");
      return apiError(c, 429, "RATE_LIMITED", "Try again later.");
    }

    const id = crypto.randomUUID();
    await createDb(c.env.DB)
      .insert(feedback)
      .values({
        id,
        universityId: c.get("university").id,
        userId: account.id,
        ...c.req.valid("json"),
      });
    return c.json({ id }, 201);
  },
);

export default routes;
