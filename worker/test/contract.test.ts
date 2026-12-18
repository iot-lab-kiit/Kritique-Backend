import { applyD1Migrations } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import {
  checkResponse,
  checkSchema,
  concretePath,
  operations,
} from "./contract";

const origin = "https://contract.test";
const fetchWorker = (path: string, init?: RequestInit) =>
  exports.default.fetch(origin + path, init);

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

describe("contract harness", () => {
  it("rejects bodies, statuses and headers the spec doesn't allow", async () => {
    expect(
      checkSchema("Error", { error: { code: "lower-case", message: "x" } }),
    ).not.toEqual([]);
    expect(checkSchema("Health", { status: "degraded" })).not.toEqual([]);
    expect(
      checkSchema("UniversityPage", { items: [], nextCursor: 7 }),
    ).not.toEqual([]);

    const undeclared = await checkResponse(
      new Response(null, { status: 418 }),
      "get",
      "/healthz",
    );
    expect(undeclared.problems).toEqual(["418 is not declared for getHealth"]);

    const noRequestId = await checkResponse(
      Response.json({ status: "ok" }),
      "get",
      "/healthz",
    );
    expect(noRequestId.problems).toEqual([
      "missing required header X-Request-Id",
    ]);
  });
});

describe("v2 contract", () => {
  const protectedOps = operations().filter((op) => !op.isPublic);

  it("covers the spec's protected operations", () => {
    expect(protectedOps.length).toBeGreaterThan(30);
  });

  it.each(protectedOps.map((op) => [op.operationId, op] as const))(
    "%s answers 401 with the error envelope when unauthenticated",
    async (_id, op) => {
      const res = await fetchWorker(concretePath(op.path), {
        method: op.method.toUpperCase(),
      });
      expect(res.status).toBe(401);
      expect(res.headers.get("WWW-Authenticate")).toBe("Bearer");
      const { problems, body } = await checkResponse(res, op.method, op.path);
      expect(problems).toEqual([]);
      expect(body).toMatchObject({ error: { code: "UNAUTHORIZED" } });
    },
  );

  it("getHealth", async () => {
    const res = await fetchWorker("/healthz");
    expect(res.status).toBe(200);
    expect((await checkResponse(res, "get", "/healthz")).problems).toEqual([]);
  });

  it("listUniversities: success page", async () => {
    const res = await fetchWorker("/v2/universities?limit=5");
    expect(res.status).toBe(200);
    expect(
      (await checkResponse(res, "get", "/v2/universities")).problems,
    ).toEqual([]);
  });

  it("listUniversities: invalid limit", async () => {
    const res = await fetchWorker("/v2/universities?limit=0");
    expect(res.status).toBe(400);
    const { problems, body } = await checkResponse(
      res,
      "get",
      "/v2/universities",
    );
    expect(problems).toEqual([]);
    expect(body).toMatchObject({
      error: { code: "VALIDATION_FAILED", fields: { limit: "OUT_OF_RANGE" } },
    });
  });

  it("answers unknown paths with the NOT_FOUND envelope", async () => {
    const res = await fetchWorker("/no-such-path");
    expect(res.status).toBe(404);
    expect(res.headers.get("X-Request-Id")).toBeTruthy();
    const body = await res.json();
    expect(checkSchema("Error", body)).toEqual([]);
    expect(body).toMatchObject({ error: { code: "NOT_FOUND" } });
  });

  it("requires authentication before revealing whether a /v2 path exists", async () => {
    const res = await fetchWorker("/v2/no-such-path");
    expect(res.status).toBe(401);
    expect(checkSchema("Error", await res.json())).toEqual([]);
  });
});
