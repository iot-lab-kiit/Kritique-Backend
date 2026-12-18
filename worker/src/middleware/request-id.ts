import { createMiddleware } from "hono/factory";
import type { WorkerEnv } from "./error";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// A client may send a UUID (openapi/v2.yaml `RequestId`); anything else is
// replaced so arbitrary text never reaches response headers, bodies or logs.
export const requestId = createMiddleware<WorkerEnv>(async (c, next) => {
  const fromClient = c.req.header("X-Request-Id");
  const id =
    (fromClient && UUID.test(fromClient) && fromClient) ||
    c.req.header("cf-ray") ||
    crypto.randomUUID();
  c.set("requestId", id);
  await next();
  c.header("X-Request-Id", id);
});
