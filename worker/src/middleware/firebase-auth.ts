import { createMiddleware } from "hono/factory";
import {
  createRemoteJWKSet,
  errors,
  type JWTVerifyGetKey,
  jwtVerify,
} from "jose";
import type { Env } from "../env";
import { apiError } from "./error";

const googleKeys = createRemoteJWKSet(
  new URL(
    "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com",
  ),
);

export type FirebaseUser = {
  uid: string;
  email: string;
  name?: string;
  picture?: string;
  // Only sign-in providers a university can allow; others stay undefined.
  provider?: "google" | "microsoft";
};

const PROVIDERS: Record<string, FirebaseUser["provider"]> = {
  "google.com": "google",
  "microsoft.com": "microsoft",
};

export type FirebaseAuthEnv = {
  Bindings: Pick<Env, "FIREBASE_PROJECT_ID">;
  Variables: {
    requestId: string;
    firebaseUser: FirebaseUser;
  };
};

function providerOf(firebase: unknown) {
  const signIn =
    typeof firebase === "object" && firebase !== null
      ? (firebase as { sign_in_provider?: unknown }).sign_in_provider
      : undefined;
  const provider =
    typeof signIn === "string" && Object.hasOwn(PROVIDERS, signIn)
      ? PROVIDERS[signIn]
      : undefined;
  return provider ? { provider } : {};
}

/** The token itself is bad, as opposed to the signing keys being unreachable. */
export const isTokenError = (error: unknown) =>
  error instanceof errors.JWTExpired ||
  error instanceof errors.JWTClaimValidationFailed ||
  error instanceof errors.JWTInvalid ||
  error instanceof errors.JWSInvalid ||
  error instanceof errors.JWSSignatureVerificationFailed ||
  error instanceof errors.JOSEAlgNotAllowed ||
  error instanceof errors.JWKSNoMatchingKey;

export function createFirebaseAuth(keys: JWTVerifyGetKey = googleKeys) {
  return createMiddleware<FirebaseAuthEnv>(async (c, next) => {
    const unauthorized = () => {
      c.header("WWW-Authenticate", "Bearer");
      return apiError(
        c,
        401,
        "UNAUTHORIZED",
        "A valid Firebase ID token is required.",
      );
    };

    const unavailable = () =>
      apiError(
        c,
        503,
        "SERVICE_UNAVAILABLE",
        "Identity verification is temporarily unavailable.",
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
      return isTokenError(error) ? unauthorized() : unavailable();
    }

    const {
      aud,
      auth_time,
      email,
      email_verified,
      firebase,
      iat,
      name,
      picture,
      sub,
    } = payload;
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
      return apiError(
        c,
        403,
        "EMAIL_NOT_VERIFIED",
        "A verified email address is required.",
      );
    }

    c.set("firebaseUser", {
      uid: sub,
      email,
      ...(typeof name === "string" && name && { name }),
      ...(typeof picture === "string" && picture && { picture }),
      ...providerOf(firebase),
    });
    await next();
  });
}

export const firebaseAuth = createFirebaseAuth();
