import { createMiddleware } from "hono/factory";
import {
  createRemoteJWKSet,
  errors,
  type JWTVerifyGetKey,
  jwtVerify,
} from "jose";

const googleKeys = createRemoteJWKSet(
  new URL(
    "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com",
  ),
);

export type FirebaseAuthEnv = {
  Bindings: Pick<Cloudflare.Env, "FIREBASE_PROJECT_ID">;
  Variables: { firebaseUser: { uid: string; email: string } };
};

export function createFirebaseAuth(keys: JWTVerifyGetKey = googleKeys) {
  return createMiddleware<FirebaseAuthEnv>(async (c, next) => {
    const requestId =
      c.req.header("X-Request-Id") ||
      c.req.header("cf-ray") ||
      crypto.randomUUID();
    c.header("X-Request-Id", requestId);

    const unauthorized = () => {
      c.header("WWW-Authenticate", "Bearer");
      return c.json(
        {
          error: {
            code: "UNAUTHORIZED",
            message: "A valid Firebase ID token is required.",
            requestId,
          },
        },
        401,
      );
    };

    const unavailable = () =>
      c.json(
        {
          error: {
            code: "SERVICE_UNAVAILABLE",
            message: "Identity verification is temporarily unavailable.",
            requestId,
          },
        },
        503,
      );

    const token = /^Bearer ([^\s,]+)$/i.exec(
      c.req.header("Authorization") ?? "",
    )?.[1];
    if (!token) return unauthorized();

    const projectId = c.env.FIREBASE_PROJECT_ID;
    if (!projectId) return unavailable();

    let payload: Awaited<ReturnType<typeof jwtVerify>>["payload"];
    try {
      ({ payload } = await jwtVerify(token, keys, {
        algorithms: ["RS256"],
        issuer: `https://securetoken.google.com/${projectId}`,
        audience: projectId,
        requiredClaims: ["exp", "iat", "sub", "auth_time"],
      }));
    } catch (error) {
      if (
        error instanceof errors.JWTExpired ||
        error instanceof errors.JWTClaimValidationFailed ||
        error instanceof errors.JWTInvalid ||
        error instanceof errors.JWSInvalid ||
        error instanceof errors.JWSSignatureVerificationFailed ||
        error instanceof errors.JOSEAlgNotAllowed ||
        error instanceof errors.JWKSNoMatchingKey
      ) {
        return unauthorized();
      }
      return unavailable();
    }

    const { aud, auth_time, email, email_verified, iat, sub } = payload;
    const now = Math.floor(Date.now() / 1000);
    if (
      aud !== projectId ||
      typeof sub !== "string" ||
      sub.length === 0 ||
      sub.length > 128 ||
      typeof iat !== "number" ||
      !Number.isSafeInteger(iat) ||
      iat > now ||
      typeof auth_time !== "number" ||
      !Number.isSafeInteger(auth_time) ||
      auth_time > iat
    ) {
      return unauthorized();
    }

    if (email_verified !== true || typeof email !== "string" || !email) {
      return c.json(
        {
          error: {
            code: "EMAIL_NOT_VERIFIED",
            message: "A verified email address is required.",
            requestId,
          },
        },
        403,
      );
    }

    c.set("firebaseUser", { uid: sub, email });
    await next();
  });
}

export const firebaseAuth = createFirebaseAuth();
