import { and, eq } from "drizzle-orm";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { createDb } from "../db/client";
import { universities, universityDomains, users } from "../db/schema";
import { apiError } from "./error";
import type { FirebaseUser } from "./firebase-auth";

export type Account = typeof users.$inferSelect;
export type University = { id: string; slug: string };

type Variables = {
  requestId: string;
  firebaseUser: FirebaseUser;
  university: University;
};

export type TenantEnv = {
  Bindings: Cloudflare.Env;
  Variables: Variables & { account: Account | null };
};

// The university comes from the verified email's domain, never from the
// client. The account is looked up within that university only, so an account
// row from another university is invisible here.
export const tenant = createMiddleware<TenantEnv>(async (c, next) => {
  const { uid, email } = c.get("firebaseUser");
  const domain = email.slice(email.lastIndexOf("@") + 1).toLowerCase();
  const [row] = await createDb(c.env.DB)
    .select({ id: universities.id, slug: universities.slug, account: users })
    .from(universityDomains)
    .innerJoin(
      universities,
      and(
        eq(universities.id, universityDomains.universityId),
        eq(universities.status, "active"),
      ),
    )
    .leftJoin(
      users,
      and(eq(users.universityId, universities.id), eq(users.firebaseUid, uid)),
    )
    .where(eq(universityDomains.domain, domain))
    .limit(1);

  if (!row) {
    return apiError(
      c,
      403,
      "UNIVERSITY_NOT_SUPPORTED",
      "This university is not supported.",
    );
  }
  // Everything past this point is about one signed-in user.
  c.header("Cache-Control", "private, no-store");
  c.set("university", { id: row.id, slug: row.slug });
  c.set("account", row.account);
  await next();
});

// Writes act as a provisioned user: `if (!account) return accountRequired(c)`.
export const accountRequired = (c: Context<TenantEnv>) =>
  apiError(c, 404, "NOT_FOUND", "Create the account with PUT /v2/me.");

// With TERMS_VERSION set, accounts must have accepted exactly that version.
// Without it, any recorded acceptance counts and writes aren't gated.
export const termsAcceptanceRequired = (
  env: Cloudflare.Env,
  account: Account,
) =>
  env.TERMS_VERSION
    ? account.termsVersion !== env.TERMS_VERSION
    : account.termsVersion === null;

// Blocks content writes until the current terms are accepted. Reads, deletes
// and safety actions (reports, blocks) stay open.
export const termsGate = createMiddleware<TenantEnv>(async (c, next) => {
  const account = c.get("account");
  if (
    c.env.TERMS_VERSION &&
    account &&
    ["POST", "PUT", "PATCH"].includes(c.req.method) &&
    termsAcceptanceRequired(c.env, account)
  ) {
    return apiError(
      c,
      403,
      "TERMS_REQUIRED",
      "Accept the current terms to continue.",
    );
  }
  await next();
});
