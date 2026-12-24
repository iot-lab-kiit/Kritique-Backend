import { and, eq, sql } from "drizzle-orm";
import { type Context, Hono } from "hono";
import {
  adjectives,
  animals,
  uniqueNamesGenerator,
} from "unique-names-generator";
import { z } from "zod";
import { createDb } from "../db/client";
import { devices, firebaseDeletions, reviews, users } from "../db/schema";
import { scoped } from "../db/scope";
import { deleteAccount } from "../lib/delete-account";
import { invalidCursor, pageQuery } from "../lib/pagination";
import { badgeProgress, readAuthor } from "../lib/reputation";
import { apiError } from "../middleware/error";
import {
  type Account,
  accountRequired,
  type TenantEnv,
  termsAcceptanceRequired,
} from "../middleware/tenant";
import { validate } from "../middleware/validate";
import { reviewPage } from "./reviews";

const me = new Hono<TenantEnv>();

export async function toAccount(c: Context<TenantEnv>, account: Account) {
  return {
    id: account.id,
    name: account.name,
    anonName: account.anonName,
    badges: badgeProgress(await readAuthor(createDb(c.env.DB), account.id)),
    // The verified token is the source of truth for the address.
    email: c.get("firebaseUser").email,
    photoUrl: account.photoUrl,
    universitySlug: c.get("university").slug,
    termsVersion: account.termsVersion,
    termsAcceptedAt: account.termsAcceptedAt,
    termsAcceptanceRequired: termsAcceptanceRequired(c.env, account),
  };
}

const anonName = () =>
  uniqueNamesGenerator({
    dictionaries: [adjectives, animals],
    separator: " ",
    style: "capital",
  });

me.get("/", async (c) => {
  const account = c.get("account");
  return account ? c.json(await toAccount(c, account)) : accountRequired(c);
});

me.put("/", async (c) => {
  const existing = c.get("account");
  if (existing) return c.json(await toAccount(c, existing));

  const { uid, email, name, picture } = c.get("firebaseUser");
  const universityId = c.get("university").id;
  const db = createDb(c.env.DB);
  const [, [created]] = await db.batch([
    // Signing up again after deleting the account keeps the sign-in record.
    db.delete(firebaseDeletions).where(eq(firebaseDeletions.uid, uid)),
    db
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
      .returning(),
  ]);
  if (created) return c.json(await toAccount(c, created), 201);

  // A concurrent PUT won the insert, or this uid belongs to another university.
  const [current] = await db
    .select()
    .from(users)
    .where(scoped(users, universityId, eq(users.firebaseUid, uid)));
  return current
    ? c.json(await toAccount(c, current))
    : apiError(
        c,
        403,
        "FORBIDDEN",
        "This account is registered with another university.",
      );
});

// Succeeds when there is no account, so a retried request is safe.
me.delete("/", async (c) => {
  const account = c.get("account");
  if (account) await deleteAccount(createDb(c.env.DB), account.id);
  return c.body(null, 204);
});

me.post(
  "/terms",
  validate(
    "json",
    z.strictObject({ termsVersion: z.string().trim().min(1).max(64) }),
  ),
  async (c) => {
    const account = c.get("account");
    if (!account) return accountRequired(c);
    const { termsVersion } = c.req.valid("json");
    const current = c.env.TERMS_VERSION;
    if (current && termsVersion !== current) {
      return apiError(
        c,
        400,
        "VALIDATION_FAILED",
        "Accept the current terms version.",
        { termsVersion: "INVALID" },
      );
    }
    const [updated] = await createDb(c.env.DB)
      .update(users)
      .set({
        termsVersion,
        termsAcceptedAt: sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
        updatedAt: sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
      })
      .where(scoped(users, c.get("university").id, eq(users.id, account.id)))
      .returning();
    return c.json(await toAccount(c, updated));
  },
);

const MAX_DEVICES = 10;
const deviceBody = validate(
  "json",
  z.strictObject({ token: z.string().min(1).max(4096) }),
);

// A token belongs to one phone, so it moves to whoever registered it last.
me.put("/devices", deviceBody, async (c) => {
  const account = c.get("account");
  // The spec has no 404 here; a device needs an account row to belong to.
  if (!account) {
    return apiError(
      c,
      403,
      "FORBIDDEN",
      "Create the account with PUT /v2/me first.",
    );
  }
  const owner = {
    universityId: c.get("university").id,
    userId: account.id,
    updatedAt: sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
  };
  const db = createDb(c.env.DB);
  await db.batch([
    db
      .insert(devices)
      .values({ token: c.req.valid("json").token, ...owner })
      .onConflictDoUpdate({ target: devices.token, set: owner }),
    // Keeps the most recently registered ones.
    db.run(sql`
      delete from devices where user_id = ${account.id} and token not in (
        select token from devices where user_id = ${account.id}
        order by updated_at desc, rowid desc limit ${MAX_DEVICES})`),
  ]);
  return c.body(null, 204);
});

me.delete("/devices", deviceBody, async (c) => {
  const account = c.get("account");
  if (account) {
    await createDb(c.env.DB)
      .delete(devices)
      .where(
        and(
          eq(devices.token, c.req.valid("json").token),
          eq(devices.userId, account.id),
        ),
      );
  }
  return c.body(null, 204);
});

const toPreferences = (account: Account) => ({
  replies: account.notifyReplies,
  upvotes: account.notifyUpvotes,
  bookmarks: account.notifyBookmarks,
});

me.get("/notification-preferences", (c) => {
  const account = c.get("account");
  return account ? c.json(toPreferences(account)) : accountRequired(c);
});

me.patch(
  "/notification-preferences",
  validate(
    "json",
    z
      .strictObject({
        replies: z.boolean(),
        upvotes: z.boolean(),
        bookmarks: z.boolean(),
      })
      .partial()
      .refine((body) => Object.keys(body).length > 0),
  ),
  async (c) => {
    const account = c.get("account");
    if (!account) return accountRequired(c);
    const { replies, upvotes, bookmarks } = c.req.valid("json");
    const [updated] = await createDb(c.env.DB)
      .update(users)
      .set({
        // Fields left out are undefined, which Drizzle skips.
        notifyReplies: replies,
        notifyUpvotes: upvotes,
        notifyBookmarks: bookmarks,
        updatedAt: sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
      })
      .where(scoped(users, c.get("university").id, eq(users.id, account.id)))
      .returning();
    return c.json(toPreferences(updated));
  },
);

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
