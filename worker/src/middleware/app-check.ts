import { createMiddleware } from "hono/factory";
import { createRemoteJWKSet, type JWTVerifyGetKey, jwtVerify } from "jose";
import { apiError, type WorkerEnv } from "./error";
import { isTokenError } from "./firebase-auth";

const appCheckKeys = createRemoteJWKSet(
  new URL("https://firebaseappcheck.googleapis.com/v1/jwks"),
  // Firebase asks to cache the keys for at most 6 hours.
  { cacheMaxAge: 6 * 60 * 60 * 1000 },
);

/**
 * Requires a Firebase App Check token, which proves the request comes from our
 * app. Off until APP_CHECK_PROJECT_NUMBER is set.
 */
export function createAppCheck(keys: JWTVerifyGetKey = appCheckKeys) {
  return createMiddleware<WorkerEnv>(async (c, next) => {
    const project = c.env.APP_CHECK_PROJECT_NUMBER;
    if (!project) return next();

    const failed = () =>
      apiError(
        c,
        403,
        "APP_CHECK_FAILED",
        "App attestation could not be verified.",
      );
    const token = c.req.header("X-Firebase-AppCheck");
    if (!token) return failed();
    try {
      await jwtVerify(token, keys, {
        algorithms: ["RS256"],
        typ: "JWT",
        issuer: `https://firebaseappcheck.googleapis.com/${project}`,
        audience: `projects/${project}`,
        requiredClaims: ["exp", "sub"],
      });
    } catch (error) {
      if (isTokenError(error)) return failed();
      return apiError(
        c,
        503,
        "SERVICE_UNAVAILABLE",
        "App verification is temporarily unavailable.",
      );
    }
    await next();
  });
}

export const appCheck = createAppCheck();
