import { Hono } from "hono";

const app = new Hono();

app.get("/healthz", (c) => {
  const requestId =
    c.req.header("X-Request-Id") ||
    c.req.header("cf-ray") ||
    crypto.randomUUID();
  c.header("X-Request-Id", requestId);
  return c.json({ status: "ok" });
});

export default app;
