import { beforeAll, describe, expect, it } from "vitest";
import { envFromProcess } from "../src/config";
import { createRateLimits } from "../src/lib/rate-limit";
import { clientAddress } from "../src/middleware/rate-limit";
import { checkResponse } from "./contract";
import { applyTestMigrations, env, fetchApp } from "./env";
import { call, type TestUser } from "./helpers";

const alice: TestUser = { uid: "uid-rl-a", email: "a@kiit.ac.in" };
const bob: TestUser = { uid: "uid-rl-b", email: "b@kiit.ac.in" };

beforeAll(async () => {
  await applyTestMigrations();
});

describe("limits per user", () => {
  it("refuses writes over the budget, per user, and leaves reads alone", async () => {
    const limited = { RATE_LIMITS: createRateLimits({ userWrites: 2 }) };
    const write = (user: TestUser) =>
      call(user, "put", "/v2/me", { env: limited });
    expect((await write(alice)).status).toBe(201);
    expect((await write(alice)).status).toBe(200);

    const refused = await write(alice);
    expect(refused.problems).toEqual([]);
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(Number(refused.headers.get("Retry-After"))).toBeLessThanOrEqual(60);
    expect(refused.body).toMatchObject({ error: { code: "RATE_LIMITED" } });

    expect((await write(bob)).status).toBe(201);
    const read = await call(alice, "get", "/v2/me", { env: limited });
    expect(read.status).toBe(200);
  });

  it("refuses reads over the budget", async () => {
    const limited = { RATE_LIMITS: createRateLimits({ userReads: 1 }) };
    const read = () => call(alice, "get", "/v2/faculty", { env: limited });
    expect((await read()).status).toBe(200);
    const refused = await read();
    expect(refused.problems).toEqual([]);
    expect(refused.status).toBe(429);
  });
});

describe("limits per address", () => {
  const get = async (path: string, address?: string) =>
    fetchApp(`https://api.test${path}`, {
      headers: address ? { "CF-Connecting-IP": address } : {},
    });
  const configure = (limits: Parameters<typeof createRateLimits>[0]) =>
    Object.assign(env, {
      CLIENT_IP_HEADER: "CF-Connecting-IP",
      RATE_LIMITS: createRateLimits(limits),
    });

  it("counts each address by itself, and never health checks", async () => {
    configure({ addressReads: 1 });
    const path = "/v2/universities";
    expect((await get(path, "203.0.113.1")).status).toBe(200);
    const refused = await get(path, "203.0.113.1");
    expect((await checkResponse(refused, "get", path)).problems).toEqual([]);
    expect(refused.status).toBe(429);
    expect((await get(path, "203.0.113.2")).status).toBe(200);
    expect((await get("/healthz", "203.0.113.1")).status).toBe(200);
  });

  it("doesn't lump callers together when the header is missing", async () => {
    configure({ addressReads: 0 });
    expect((await get("/v2/universities")).status).toBe(200);
    expect((await get("/v2/universities", "not-an-ip")).status).toBe(200);
    env.CLIENT_IP_HEADER = undefined;
    expect((await get("/v2/universities", "203.0.113.1")).status).toBe(200);
  });

  it("limits failed sign-ins without locking out others", async () => {
    configure({ failedSignIns: 2 });
    const statuses = [];
    for (let i = 0; i < 3; i += 1) {
      statuses.push((await get("/v2/me", "203.0.113.3")).status);
    }
    expect(statuses).toEqual([401, 401, 429]);
    const refused = await get("/v2/me", "203.0.113.3");
    expect((await checkResponse(refused, "get", "/v2/me")).problems).toEqual(
      [],
    );
    expect(refused.headers.has("WWW-Authenticate")).toBe(false);
    expect((await get("/v2/universities", "203.0.113.3")).status).toBe(200);
  });

  it.each([
    ["203.0.113.9", "203.0.113.9"],
    ["198.51.100.1, 203.0.113.9", "203.0.113.9"],
    ["2001:db8:1:2:3:4:5:6", "2001:db8:1:2"],
    ["2001:0db8:0001:0002::6", "2001:db8:1:2"],
    ["2001:db8::1", "2001:db8:0:0"],
    ["::1", "0:0:0:0"],
    ["::ffff:203.0.113.9", "0:0:0:0"],
    ["", undefined],
    ["203.0.113.9:443", undefined],
  ])("reads %j as %j", (value, expected) => {
    expect(clientAddress("X-Forwarded-For", () => value)).toBe(expected);
  });
});

it("refuses to start with a project ID as the App Check number", () => {
  const start = (APP_CHECK_PROJECT_NUMBER: string) =>
    envFromProcess(env.DB, { APP_CHECK_PROJECT_NUMBER });
  expect(() => start("kritique-prod")).toThrow("project number");
  expect(start("123456789012").APP_CHECK_PROJECT_NUMBER).toBe("123456789012");
  expect(start("").APP_CHECK_PROJECT_NUMBER).toBeUndefined();
});
