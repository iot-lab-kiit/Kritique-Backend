import { env } from "cloudflare:workers";
import { createMiddleware } from "hono/factory";
import { createApp } from "../src/index";
import { apiError } from "../src/middleware/error";
import { checkResponse, type Method } from "./contract";

export type TestUser = { uid: string; email: string };

// Stands in for Firebase token verification, which test/firebase-auth.test.ts
// covers against real signatures.
const testAuth = createMiddleware(async (c, next) => {
  const uid = c.req.header("X-Test-Uid");
  const email = c.req.header("X-Test-Email");
  if (!uid || !email) {
    c.header("WWW-Authenticate", "Bearer");
    return apiError(c, 401, "UNAUTHORIZED", "A test identity is required.");
  }
  c.set("firebaseUser", { uid, email });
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
    env?: Partial<Cloudflare.Env>;
  } = {},
) {
  const res = await app.request(
    `https://api.test${options.path ?? template}`,
    {
      method: method.toUpperCase(),
      headers: {
        "X-Test-Uid": user.uid,
        "X-Test-Email": user.email,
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
