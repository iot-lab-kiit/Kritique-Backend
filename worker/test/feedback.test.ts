import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../src/db/client";
import { feedback } from "../src/db/schema";
import { call, type TestUser } from "./helpers";

const db = createDb(env.DB);
const student: TestUser = { uid: "uid-fb", email: "fb@kiit.ac.in" };
const body = {
  category: "bug",
  message: "The review list doesn't refresh after posting.",
  appVersion: "3.0.0",
  device: "Pixel 8, Android 16",
};

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  await call(student, "put", "/v2/me");
});

const submit = (
  user: TestUser,
  payload: unknown,
  extra: Partial<Cloudflare.Env> = {},
) => call(user, "post", "/v2/feedback", { body: payload, env: extra });

describe("submitFeedback", () => {
  it("stores feedback for the caller's university and returns a receipt", async () => {
    const res = await submit(student, body);
    expect(res.problems).toEqual([]);
    expect(res.status).toBe(201);
    const { id } = res.body as { id: string };
    const [row] = await db.select().from(feedback).where(eq(feedback.id, id));
    expect(row).toMatchObject({ ...body, universityId: "kiit" });
  });

  it("validates the fields", async () => {
    const res = await submit(student, { ...body, message: " ", extra: 1 });
    expect(res.problems).toEqual([]);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      error: { fields: { message: "TOO_SHORT", extra: "UNKNOWN_FIELD" } },
    });
  });

  it("needs a provisioned account", async () => {
    const res = await submit(
      { uid: "uid-none", email: "none@kiit.ac.in" },
      body,
    );
    expect(res.problems).toEqual([]);
    expect(res.status).toBe(403);
  });

  it("answers 429 with Retry-After when the rate limit is spent", async () => {
    const res = await submit(student, body, {
      API_RATE_LIMITER: { limit: async () => ({ success: false }) },
    });
    expect(res.problems).toEqual([]);
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("60");
    expect(res.body).toMatchObject({ error: { code: "RATE_LIMITED" } });
  });
});
