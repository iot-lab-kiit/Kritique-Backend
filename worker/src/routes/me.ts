import { eq } from "drizzle-orm";
import { type Context, Hono } from "hono";
import {
  adjectives,
  animals,
  uniqueNamesGenerator,
} from "unique-names-generator";
import { z } from "zod";
import { createDb } from "../db/client";
import { reviews, users } from "../db/schema";
import { scoped } from "../db/scope";
import { invalidCursor, pageQuery } from "../lib/pagination";
import { apiError } from "../middleware/error";
import type { Account, TenantEnv } from "../middleware/tenant";
import { validate } from "../middleware/validate";
import { reviewPage } from "./reviews";

const me = new Hono<TenantEnv>();

export function toAccount(c: Context<TenantEnv>, account: Account) {
  return {
    id: account.id,
    name: account.name,
    anonName: account.anonName,
    // The verified token is the source of truth for the address.
    email: c.get("firebaseUser").email,
    photoUrl: account.photoUrl,
    universitySlug: c.get("university").slug,
    termsVersion: account.termsVersion,
    termsAcceptedAt: account.termsAcceptedAt,
    termsAcceptanceRequired: account.termsVersion === null,
  };
}

const anonName = () =>
  uniqueNamesGenerator({
    dictionaries: [adjectives, animals],
    separator: " ",
    style: "capital",
  });

me.get("/", (c) => {
  const account = c.get("account");
  return account
    ? c.json(toAccount(c, account))
    : apiError(c, 404, "NOT_FOUND", "Create the account with PUT /v2/me.");
});

me.put("/", async (c) => {
  const existing = c.get("account");
  if (existing) return c.json(toAccount(c, existing));

  const { uid, email, name, picture } = c.get("firebaseUser");
  const universityId = c.get("university").id;
  const db = createDb(c.env.DB);
  const [created] = await db
    .insert(users)
    .values({
      id: crypto.randomUUID(),
      universityId,
      firebaseUid: uid,
      name: name ?? email.slice(0, email.lastIndexOf("@")),
      anonName: anonName(),
      email,
      photoUrl: picture?.startsWith("https://") ? picture : null,
    })
    .onConflictDoNothing({ target: users.firebaseUid })
    .returning();
  if (created) return c.json(toAccount(c, created), 201);

  // A concurrent PUT won the insert, or this uid belongs to another university.
  const [current] = await db
    .select()
    .from(users)
    .where(scoped(users, universityId, eq(users.firebaseUid, uid)));
  return current
    ? c.json(toAccount(c, current))
    : apiError(
        c,
        403,
        "FORBIDDEN",
        "This account is registered with another university.",
      );
});

// Every status, so authors can follow moderation of their own reviews.
me.get("/reviews", validate("query", z.strictObject(pageQuery)), async (c) => {
  const account = c.get("account");
  if (!account) return c.json({ items: [], nextCursor: null });
  const page = await reviewPage(c, {
    ...c.req.valid("query"),
    tag: "mine",
    where: eq(reviews.userId, account.id),
  });
  return page ? c.json(page) : invalidCursor(c);
});

export default me;
