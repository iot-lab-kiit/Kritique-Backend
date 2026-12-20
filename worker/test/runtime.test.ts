import { describe, expect, it } from "vitest";
import { databaseUrl, envFromProcess } from "../src/config";
import { createMemoryRateLimiter } from "../src/lib/rate-limit";
import { env, fetchApp } from "./env";

describe("in-process rate limiter", () => {
  it("allows the budget per key and window, then resets", async () => {
    let time = 0;
    const limiter = createMemoryRateLimiter(
      { limit: 2, periodSeconds: 60 },
      () => time,
    );
    const hit = (key: string) =>
      limiter.limit({ key }).then(({ success }) => success);

    expect([await hit("a"), await hit("a"), await hit("a")]).toEqual([
      true,
      true,
      false,
    ]);
    expect(await hit("b")).toBe(true);
    time = 59_999;
    expect(await hit("a")).toBe(false);
    time = 60_000;
    expect(await hit("a")).toBe(true);
  });

  it("keeps a bounded number of keys", async () => {
    const limiter = createMemoryRateLimiter({ limit: 1, periodSeconds: 60 });
    for (let i = 0; i < 10_050; i += 1) await limiter.limit({ key: `k${i}` });
    // The oldest key was evicted, so it starts a fresh window.
    expect((await limiter.limit({ key: "k0" })).success).toBe(true);
    expect((await limiter.limit({ key: "k10049" })).success).toBe(false);
  });
});

describe("process configuration", () => {
  it("treats empty settings as unset and defaults to a local database", () => {
    const config = envFromProcess(env.DB, {
      FIREBASE_PROJECT_ID: " kritique-staging ",
      TERMS_VERSION: "",
      REPORT_HIDE_THRESHOLD: "   ",
    });
    expect(config.FIREBASE_PROJECT_ID).toBe("kritique-staging");
    expect(config.TERMS_VERSION).toBeUndefined();
    expect(config.REPORT_HIDE_THRESHOLD).toBeUndefined();
    expect(databaseUrl({})).toBe("file:kritique-dev.db");
    expect(databaseUrl({ DATABASE_URL: "libsql://db.example" })).toBe(
      "libsql://db.example",
    );
  });
});

describe("request IDs off Cloudflare", () => {
  it("ignores a client-supplied cf-ray header", async () => {
    const res = await fetchApp("https://api.test/healthz", {
      headers: { "cf-ray": "attacker<script>" },
    });
    expect(res.headers.get("X-Request-Id")).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
  });
});
