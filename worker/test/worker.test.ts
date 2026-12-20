import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createDb } from "../src/db/client";
import { env, fetchApp } from "./env";

describe("server runtime", () => {
  it("serves public health and the request ID", async () => {
    const res = await fetchApp("https://worker.test/healthz", {
      headers: { "X-Request-Id": "4b94176a-966d-4eb7-8085-d60df1eb7eb3" },
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("X-Request-Id")).toBe(
      "4b94176a-966d-4eb7-8085-d60df1eb7eb3",
    );
    expect(await res.json()).toEqual({ status: "ok" });
  });

  it("executes Drizzle SQL on the configured libSQL database", async () => {
    const db = createDb(env.DB);
    expect(await db.get(sql`select 1 as available`)).toEqual({ available: 1 });
  });
});
