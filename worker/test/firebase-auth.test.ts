import { Hono } from "hono";
import {
  createRemoteJWKSet,
  customFetch,
  exportJWK,
  generateKeyPair,
  type JWTPayload,
  SignJWT,
} from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import {
  createFirebaseAuth,
  type FirebaseAuthEnv,
} from "../src/middleware/firebase-auth";
import { requestId } from "../src/middleware/request-id";

const projectId = "kritique-test";
const issuer = `https://securetoken.google.com/${projectId}`;
const kid = "demo-key";
const id = "demo-user";
const email = "student@university.example";
let privateKey: CryptoKey;
const app = new Hono<FirebaseAuthEnv>();

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey;
  const key = { ...(await exportJWK(pair.publicKey)), kid, alg: "RS256" };

  const jwks = createRemoteJWKSet(new URL("https://jwks.example.test/keys"), {
    [customFetch]: async () => Response.json({ keys: [key] }),
  });
  app.use(requestId);
  app.get("/", createFirebaseAuth(jwks), (c) => c.json(c.get("firebaseUser")));
});

function signToken(claims: JWTPayload = {}, signingKey = privateKey) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    iss: issuer,
    aud: projectId,
    sub: id,
    iat: now - 60,
    auth_time: now - 61,
    exp: now + 600,
    email,
    email_verified: true,
    ...claims,
  })
    .setProtectedHeader({ alg: "RS256", kid })
    .sign(signingKey);
}

function request(token?: string) {
  return app.request(
    "https://worker.test",
    token ? { headers: { Authorization: `Bearer ${token}` } } : undefined,
    { FIREBASE_PROJECT_ID: projectId },
  );
}

describe("Firebase ID-token middleware", () => {
  it("exposes the verified identity to the handler", async () => {
    const res = await request(await signToken());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ uid: id, email });
  });

  it.each([
    ["google.com", { provider: "google" }],
    ["microsoft.com", { provider: "microsoft" }],
    ["password", {}],
  ])(
    "passes on the %s sign-in provider if a university can allow it",
    async (signIn, expected) => {
      const res = await request(
        await signToken({ firebase: { sign_in_provider: signIn } }),
      );
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ uid: id, email, ...expected });
    },
  );

  const invalidClaims: [string, JWTPayload][] = [
    ["expired JWT", { exp: 1 }],
    ["wrong audience", { aud: "other-project" }],
    ["wrong issuer", { iss: "https://securetoken.google.com/other-project" }],
    ["empty subject", { sub: "" }],
    ["future auth time", { auth_time: 4_000_000_000 }],
  ];

  it.each(invalidClaims)("rejects %s", async (_name, claims) => {
    const res = await request(await signToken(claims));
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toBe("Bearer");
    expect(await res.json()).toMatchObject({ error: { code: "UNAUTHORIZED" } });
  });

  it("rejects a signature from an untrusted key", async () => {
    const other = await generateKeyPair("RS256");
    const res = await request(await signToken({}, other.privateKey));
    expect(res.status).toBe(401);
  });

  it("challenges a request without a token", async () => {
    const res = await request();
    expect(res.status).toBe(401);
  });

  it("distinguishes a verified signature with an unverified email", async () => {
    const res = await request(await signToken({ email_verified: false }));
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({
      error: { code: "EMAIL_NOT_VERIFIED" },
    });
  });

  it("keeps protected routes closed if Firebase is unconfigured", async () => {
    const token = await signToken();
    const res = await app.request(
      "https://worker.test",
      { headers: { Authorization: `Bearer ${token}` } },
      {},
    );
    expect(res.status).toBe(503);
  });
});
