import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { createDb } from "../db/client";
import { blocks, users } from "../db/schema";
import { scoped } from "../db/scope";
import { apiError } from "../middleware/error";
import { accountRequired, type TenantEnv } from "../middleware/tenant";
import { opaqueId, validate } from "../middleware/validate";

const routes = new Hono<TenantEnv>();
const userParam = validate("param", z.strictObject({ userId: opaqueId }));

routes.put("/:userId", userParam, async (c) => {
  const account = c.get("account");
  if (!account) return accountRequired(c);
  const { userId } = c.req.valid("param");
  if (userId === account.id) {
    return apiError(c, 400, "VALIDATION_FAILED", "You cannot block yourself.", {
      userId: "INVALID",
    });
  }
  const universityId = c.get("university").id;
  const db = createDb(c.env.DB);
  const [target] = await db
    .select({ id: users.id })
    .from(users)
    .where(scoped(users, universityId, eq(users.id, userId)));
  if (!target) return apiError(c, 404, "NOT_FOUND", "Resource not found.");

  await db
    .insert(blocks)
    .values({ universityId, userId: account.id, blockedUserId: userId })
    .onConflictDoNothing();
  return c.body(null, 204);
});

routes.delete("/:userId", userParam, async (c) => {
  const account = c.get("account");
  if (account) {
    await createDb(c.env.DB)
      .delete(blocks)
      .where(
        and(
          eq(blocks.userId, account.id),
          eq(blocks.blockedUserId, c.req.valid("param").userId),
        ),
      );
  }
  return c.body(null, 204);
});

export default routes;
