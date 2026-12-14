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
});
