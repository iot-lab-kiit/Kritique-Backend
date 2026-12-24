import { isIPv4, isIPv6 } from "node:net";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import type { Env } from "../env";
import type { RateLimiter } from "../lib/rate-limit";
import { apiError, type WorkerEnv } from "./error";
import type { FirebaseUser } from "./firebase-auth";

/** The error to send when `key` has spent its budget. */
async function overBudget<E extends WorkerEnv>(
  c: Context<E>,
  limiter: RateLimiter,
  key: string,
) {
  const { success, retryAfter } = await limiter.limit({ key });
  if (success) return undefined;
  c.header("Retry-After", String(retryAfter));
  return apiError(c, 429, "RATE_LIMITED", "Try again later.");
}

const isRead = (c: Context) => ["GET", "HEAD"].includes(c.req.method);

/**
 * The caller's address, from the header our proxy sets. Undefined without that
 * header: the connection itself comes from the proxy, so using its address
 * would put every caller in one budget.
 */
export function clientAddress(
  header: string | undefined,
  read: (name: string) => string | undefined,
) {
  if (!header) return undefined;
  // In a list, the last address is the one the nearest proxy saw.
  const address = read(header)?.split(",").at(-1)?.trim() ?? "";
  if (isIPv4(address)) return address;
  if (!isIPv6(address)) return undefined;
  // One IPv6 customer gets a whole /64, so count by that.
  const [head, tail] = address.split("::");
  const groups = head ? head.split(":") : [];
  if (tail !== undefined) {
    const end = tail ? tail.split(":") : [];
    // An embedded IPv4 address stands for two groups.
    const size = end.length + (tail.includes(".") ? 1 : 0);
    while (groups.length + size < 8) groups.push("0");
    groups.push(...end);
  }
  return groups
    .slice(0, 4)
    .map((group) => Number.parseInt(group, 16).toString(16))
    .join(":");
}

/** Budgets per address. Runs before sign-in is checked. */
export const addressLimit = createMiddleware<WorkerEnv>(async (c, next) => {
  const address = clientAddress(c.env.CLIENT_IP_HEADER, (name) =>
    c.req.header(name),
  );
  if (!address) return next();
  const { addressReads, addressWrites, failedSignIns } = c.env.RATE_LIMITS;
  const refused = await overBudget(
    c,
    isRead(c) ? addressReads : addressWrites,
    address,
  );
  if (refused) return refused;
  await next();
  // Only failures are refused here, so someone guessing tokens can't lock out
  // signed-in people behind the same address.
  if (c.res.status === 401) {
    const blocked = await overBudget(c, failedSignIns, address);
    if (blocked) {
      blocked.headers.delete("WWW-Authenticate");
      c.res = undefined;
      c.res = blocked;
    }
  }
});

/** Budgets per signed-in user. Needs `firebaseUser`. */
export const userLimit = createMiddleware<{
  Bindings: Env;
  Variables: { requestId: string; firebaseUser: FirebaseUser };
}>(async (c, next) => {
  const { userReads, userWrites } = c.env.RATE_LIMITS;
  const refused = await overBudget(
    c,
    isRead(c) ? userReads : userWrites,
    c.get("firebaseUser").uid,
  );
  if (refused) return refused;
  await next();
});
