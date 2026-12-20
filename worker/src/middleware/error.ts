import type { Context, ErrorHandler, NotFoundHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import { routePath } from "hono/route";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { Env } from "../env";

export type WorkerEnv = {
  Bindings: Env;
  Variables: { requestId: string };
};

/** Anything that sets the request ID can build the error envelope. */
type RequestIdEnv = { Variables: { requestId: string } };

/** Responds with the v2 error envelope (openapi/v2.yaml `Error`). */
export function apiError<E extends RequestIdEnv>(
  c: Context<E>,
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
        requestId: (c as unknown as Context<RequestIdEnv>).get("requestId"),
        ...(fields && { fields }),
      },
    },
    status,
  );
}

export const onError: ErrorHandler<WorkerEnv> = (error, c) => {
  // Hono raises HTTPException(400) for a malformed JSON body or an ambiguous
  // Content-Type before any validator runs.
  if (error instanceof HTTPException && error.status === 400) {
    return apiError(
      c,
      400,
      "VALIDATION_FAILED",
      "The request body could not be read.",
    );
  }
  // Log only the error's type: libSQL and Drizzle messages can carry bound user
  // data, which must never reach logs (constitution 4.2).
  console.error(
    JSON.stringify({
      level: "error",
      requestId: c.get("requestId"),
      method: c.req.method,
      route: routePath(c),
      error: error.name,
    }),
  );
  return apiError(
    c,
    500,
    "INTERNAL_ERROR",
    "The request could not be completed.",
  );
};

export const notFound: NotFoundHandler<WorkerEnv> = (c) =>
  apiError(c, 404, "NOT_FOUND", "Resource not found.");
