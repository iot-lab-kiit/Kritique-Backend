import type { Context, ErrorHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

export type WorkerEnv = {
  Bindings: Cloudflare.Env;
  Variables: { requestId: string };
};

export function apiError(
  c: Context<WorkerEnv>,
  status: ContentfulStatusCode,
  code: string,
  message: string,
  fields?: Record<string, string>,
) {
  c.header("Cache-Control", "no-store");
  return c.json(
    {
      error: {
        code,
        message,
        requestId: c.get("requestId"),
        ...(fields && { fields }),
      },
    },
    status,
  );
}

export const onError: ErrorHandler<WorkerEnv> = (_error, c) =>
  apiError(c, 500, "INTERNAL_ERROR", "The request could not be completed.");
