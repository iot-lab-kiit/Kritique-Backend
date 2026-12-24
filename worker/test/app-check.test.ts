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
import { createAppCheck } from "../src/middleware/app-check";
import type { WorkerEnv } from "../src/middleware/error";
import { requestId } from "../src/middleware/request-id";
import { applyTestMigrations } from "./env";
import { call } from "./helpers";

const project = "123456789012";
const kid = "demo-key";
let privateKey: CryptoKey;
let keysDown = false;
const app = new Hono<WorkerEnv>();

beforeAll(async () => {
  await applyTestMigrations();
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey;
  const key = { ...(await exportJWK(pair.publicKey)), kid, alg: "RS256" };
  const keys = () =>
    createRemoteJWKSet(new URL("https://jwks.example.test/keys"), {
      [customFetch]: async () => {
        if (keysDown) throw new TypeError("fetch failed");
        return Response.json({ keys: [key] });
      },
    });
  app.use(requestId);
  app.get("/", createAppCheck(keys()), (c) => c.text("ok"));
  app.get("/fresh", createAppCheck(keys()), (c) => c.text("ok"));
});

const sign = (claims: JWTPayload = {}, signingKey = privateKey, typ = "JWT") =>
  new SignJWT({
    iss: `https://firebaseappcheck.googleapis.com/${project}`,
    aud: [`projects/${project}`, "projects/kritique-test"],
    sub: "1:123456789012:android:demo",
    exp: Math.floor(Date.now() / 1000) + 600,
    ...claims,
  })
    .setProtectedHeader({ alg: "RS256", kid, typ })
    .sign(signingKey);

const request = (token?: string, number: string | undefined = project) =>
  app.request(
    "https://api.test/",
    token ? { headers: { "X-Firebase-AppCheck": token } } : undefined,
    { APP_CHECK_PROJECT_NUMBER: number },
  );

describe("App Check", () => {
  it("accepts a token for this project", async () => {
    expect((await request(await sign())).status).toBe(200);
  });

  it("is off without a project number", async () => {
    const res = await app.request("https://api.test/", undefined, {});
    expect(res.status).toBe(200);
  });

  it.each<[string, JWTPayload]>([
    ["expired", { exp: 1 }],
    ["another project's audience", { aud: ["projects/1"] }],
    [
      "another project's issuer",
      { iss: "https://firebaseappcheck.googleapis.com/1" },
    ],
    ["no subject", { sub: undefined }],
  ])("rejects a token with %s", async (_name, claims) => {
    const res = await request(await sign(claims));
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({
      error: { code: "APP_CHECK_FAILED" },
    });
  });

  it("rejects a missing, malformed or foreign token", async () => {
    const other = await generateKeyPair("RS256");
    for (const token of [
      undefined,
      "not-a-token",
      await sign({}, other.privateKey),
      await sign({}, privateKey, "other"),
    ]) {
      expect((await request(token)).status).toBe(403);
    }
  });

  it("answers 503 when Firebase's keys can't be loaded", async () => {
    keysDown = true;
    const res = await app.request(
      "https://api.test/fresh",
      { headers: { "X-Firebase-AppCheck": await sign() } },
      { APP_CHECK_PROJECT_NUMBER: project },
    );
    keysDown = false;
    expect(res.status).toBe(503);
  });

  it("guards signed-in routes but not public ones", async () => {
    const user = { uid: "uid-ac", email: "ac@kiit.ac.in" };
    const on = { APP_CHECK_PROJECT_NUMBER: project };
    const guarded = await call(user, "get", "/v2/faculty", { env: on });
    expect(guarded.problems).toEqual([]);
    expect(guarded.status).toBe(403);
    expect(guarded.body).toMatchObject({ error: { code: "APP_CHECK_FAILED" } });
    const open = await call(user, "get", "/v2/universities", { env: on });
    expect(open.status).toBe(200);
  });
});
