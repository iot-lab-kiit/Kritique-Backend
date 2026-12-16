import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import app from "../app";
import { TOKEN_REQUIRED } from "../src/constants/statusCode";

let server: Server;
let base: string;

beforeAll(() => {
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.close();
});

describe("app", () => {
  test("unknown route returns the API banner", async () => {
    const res = await fetch(`${base}/does-not-exist`);
    expect(res.status).toBe(200);
    expect((await res.json()).message).toContain("Teacher Review");
  });

  test.each(["/faculties", "/reviews/abc", "/bookmark"])(
    "%s rejects a request without a token",
    async (path) => {
      const body = await (await fetch(`${base}${path}`)).json();
      expect(body.status).toBe(TOKEN_REQUIRED.CODE);
      expect(body.data).toBeNull();
    },
  );

  test("CORS returns an allow-origin header only for configured origins", async () => {
    const allowed = await fetch(base, {
      headers: { Origin: "https://app.example" },
    });
    const denied = await fetch(base, {
      headers: { Origin: "https://other.example" },
    });
    expect(allowed.headers.get("access-control-allow-origin")).toBe(
      "https://app.example",
    );
    expect(denied.headers.get("access-control-allow-origin")).toBeNull();
  });

  test("rate-limits sign-in before Firebase and keeps the read budget separate", async () => {
    const signIn = () => fetch(`${base}/authenticate`, { method: "POST" });
    for (let i = 0; i < 30; i++) {
      const res = await signIn();
      expect(res.status).toBe(200);
      expect((await res.json()).status).toBe(TOKEN_REQUIRED.CODE);
    }
    const limited = await signIn();
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    const faculty = await fetch(`${base}/faculties`);
    expect((await faculty.json()).status).toBe(TOKEN_REQUIRED.CODE);
  });
});
