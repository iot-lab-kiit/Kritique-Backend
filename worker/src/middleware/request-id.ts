import { createMiddleware } from "hono/factory";
import type { WorkerEnv } from "./error";

export const requestId = createMiddleware<WorkerEnv>(async (c, next) => {
  const id =
    c.req.header("X-Request-Id") ||
    c.req.header("cf-ray") ||
    crypto.randomUUID();
  c.set("requestId", id);
  await next();
  c.header("X-Request-Id", id);
});
