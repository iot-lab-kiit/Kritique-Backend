import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { notFound, onError, type WorkerEnv } from "../src/middleware/error";
import { requestId } from "../src/middleware/request-id";
import { validate } from "../src/middleware/validate";
import { checkSchema } from "./contract";

const app = new Hono<WorkerEnv>();
app.use("*", requestId);
app.onError(onError);
app.notFound(notFound);
app.post(
  "/items",
  validate(
    "json",
    z.strictObject({
      name: z.string().min(2).max(5),
      count: z.number().int().min(1).max(3),
      tags: z.array(z.string()).optional(),
    }),
  ),
  (c) => c.json(c.req.valid("json"), 201),
);
app.get("/fail", () => {
  throw new Error("feedback: some private review text");
});

const uuid = "4b94176a-966d-4eb7-8085-d60df1eb7eb3";

function post(body: string, contentType = "application/json") {
  return app.request("https://foundation.test/items", {
    method: "POST",
    headers: { "Content-Type": contentType, "X-Request-Id": uuid },
    body,
  });
}

async function errorBody(res: Response) {
  const body = await res.json();
  expect(checkSchema("Error", body)).toEqual([]);
  return body as {
    error: { code: string; requestId: string; fields?: object };
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("request validation", () => {
  it("passes valid input to the handler", async () => {
    const res = await post(JSON.stringify({ name: "abc", count: 2 }));
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ name: "abc", count: 2 });
  });

  it.each([
    [{}, { name: "REQUIRED", count: "REQUIRED" }],
    [
      { name: "a", count: 9, extra: true },
      { name: "TOO_SHORT", count: "OUT_OF_RANGE", extra: "UNKNOWN_FIELD" },
    ],
    [
      { name: "abcdef", count: 0 },
      { name: "TOO_LONG", count: "OUT_OF_RANGE" },
    ],
    [
      { name: 5, count: 1.5 },
      { name: "INVALID", count: "INVALID" },
    ],
    [{ name: "abc", count: 1, tags: [1] }, { "tags.0": "INVALID" }],
  ])("reports %j as %j", async (input, fields) => {
    const res = await post(JSON.stringify(input));
    expect(res.status).toBe(400);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await errorBody(res)).toEqual({
      error: {
        code: "VALIDATION_FAILED",
        message: "Check the request fields.",
        requestId: uuid,
        fields,
      },
    });
  });

  it("treats a non-JSON body as missing fields", async () => {
    const res = await post("name=abc", "text/plain");
    expect(res.status).toBe(400);
    expect((await errorBody(res)).error.fields).toEqual({
      name: "REQUIRED",
      count: "REQUIRED",
    });
  });

  it("answers malformed JSON with the validation envelope", async () => {
    const res = await post("{");
    expect(res.status).toBe(400);
    expect((await errorBody(res)).error).toEqual({
      code: "VALIDATION_FAILED",
      message: "The request body could not be read.",
      requestId: uuid,
    });
  });
});

describe("error handling", () => {
  it("hides unexpected errors and logs only their type", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await app.request("https://foundation.test/fail", {
      headers: { "X-Request-Id": uuid },
    });
    expect(res.status).toBe(500);
    expect((await errorBody(res)).error).toEqual({
      code: "INTERNAL_ERROR",
      message: "The request could not be completed.",
      requestId: uuid,
    });
    expect(log).toHaveBeenCalledTimes(1);
    const logged = String(log.mock.calls[0][0]);
    expect(JSON.parse(logged)).toEqual({
      level: "error",
      requestId: uuid,
      method: "GET",
      route: "/fail",
      error: "Error",
    });
    expect(logged).not.toContain("private review text");
  });

  it("answers unknown routes with NOT_FOUND", async () => {
    const res = await app.request("https://foundation.test/missing");
    expect(res.status).toBe(404);
    expect((await errorBody(res)).error.code).toBe("NOT_FOUND");
  });
});

describe("request IDs", () => {
  it("echoes a client UUID in the header and the error body", async () => {
    const res = await app.request("https://foundation.test/missing", {
      headers: { "X-Request-Id": uuid },
    });
    expect(res.headers.get("X-Request-Id")).toBe(uuid);
    expect((await errorBody(res)).error.requestId).toBe(uuid);
  });

  it("replaces a client ID that isn't a UUID", async () => {
    const res = await app.request("https://foundation.test/missing", {
      headers: { "X-Request-Id": "<script>alert(1)</script>" },
    });
    const id = res.headers.get("X-Request-Id") ?? "";
    expect(id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect((await errorBody(res)).error.requestId).toBe(id);
  });
});
