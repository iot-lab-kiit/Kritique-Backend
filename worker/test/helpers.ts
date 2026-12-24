import { createMiddleware } from "hono/factory";
import type { Env } from "../src/env";
import { createApp } from "../src/index";
import { apiError } from "../src/middleware/error";
import { checkResponse, type Method } from "./contract";
import { env } from "./env";

export type TestUser = { uid: string; email: string; provider?: string };

/** `criteria` with the same number of stars for all four. */
export const stars = (n: number) => ({
  teaching: n,
  grading: n,
  attendance: n,
  approachability: n,
});

// Stands in for Firebase token verification, which test/firebase-auth.test.ts
// covers against real signatures.
const testAuth = createMiddleware(async (c, next) => {
  const uid = c.req.header("X-Test-Uid");
  const email = c.req.header("X-Test-Email");
  if (!uid || !email) {
    c.header("WWW-Authenticate", "Bearer");
    return apiError(c, 401, "UNAUTHORIZED", "A test identity is required.");
  }
  const provider = c.req.header("X-Test-Provider") ?? "google";
  c.set("firebaseUser", {
    uid,
    email,
    ...((provider === "google" || provider === "microsoft") && { provider }),
  });
  await next();
});

const app = createApp(testAuth);

// Calls the app as `user` and checks the response against the spec operation
// at `template` (e.g. "/v2/faculty/{facultyId}").
export async function call(
  user: TestUser,
  method: Method,
  template: string,
  options: {
    path?: string;
    body?: unknown;
    env?: Partial<Env>;
  } = {},
) {
  const res = await app.request(
    `https://api.test${options.path ?? template}`,
    {
      method: method.toUpperCase(),
      headers: {
        "X-Test-Uid": user.uid,
        "X-Test-Email": user.email,
        ...(user.provider && { "X-Test-Provider": user.provider }),
        ...(options.body !== undefined && {
          "Content-Type": "application/json",
        }),
      },
      body:
        options.body === undefined ? undefined : JSON.stringify(options.body),
    },
    { ...env, ...options.env },
  );
  const { problems, body } = await checkResponse(res, method, template);
  return { status: res.status, headers: res.headers, body, problems };
}
