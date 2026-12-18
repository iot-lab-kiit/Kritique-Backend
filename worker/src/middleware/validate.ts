import { zValidator } from "@hono/zod-validator";
import type { Context, ValidationTargets } from "hono";
import { z } from "zod";
import { apiError, type WorkerEnv } from "./error";

const MESSAGES: Record<keyof ValidationTargets, string> = {
  json: "Check the request fields.",
  form: "Check the request fields.",
  query: "Check the query parameters.",
  param: "Check the request path.",
  header: "Check the request headers.",
  cookie: "Check the request cookies.",
};

function valueAt(input: unknown, path: readonly PropertyKey[]): unknown {
  let value = input;
  for (const key of path) {
    if (value === null || typeof value !== "object") return undefined;
    value = (value as Record<PropertyKey, unknown>)[key];
  }
  return value;
}

function reason(issue: z.core.$ZodIssue, input: unknown): string {
  switch (issue.code) {
    case "invalid_type":
      return valueAt(input, issue.path) === undefined ? "REQUIRED" : "INVALID";
    case "too_small":
      return issue.origin === "string" ? "TOO_SHORT" : "OUT_OF_RANGE";
    case "too_big":
      return issue.origin === "string" ? "TOO_LONG" : "OUT_OF_RANGE";
    default:
      return "INVALID";
  }
}

/**
 * Maps zod issues to the error envelope's `fields`: dotted paths to reasons
 * (`REQUIRED`, `INVALID`, `TOO_SHORT`, `TOO_LONG`, `OUT_OF_RANGE`,
 * `UNKNOWN_FIELD`). The first issue per field wins.
 */
export function validationFields(
  issues: readonly z.core.$ZodIssue[],
  input: unknown,
): Record<string, string> {
  const fields: Record<string, string> = {};
  const add = (path: readonly PropertyKey[], value: string) => {
    const key = path.map(String).join(".") || "body";
    fields[key] ??= value;
  };
  for (const issue of issues) {
    if (issue.code === "unrecognized_keys") {
      for (const key of issue.keys) add([...issue.path, key], "UNKNOWN_FIELD");
    } else {
      add(issue.path, reason(issue, input));
    }
  }
  return fields;
}

/**
 * zod validation for one request part. Failures answer 400 VALIDATION_FAILED
 * with per-field reasons; every route validates through this, never through a
 * bare zValidator (whose default 400 body exposes zod internals).
 */
export function validate<
  Target extends keyof ValidationTargets,
  Schema extends z.ZodType,
>(target: Target, schema: Schema) {
  return zValidator(target, schema, (result, c) => {
    if (!result.success) {
      return apiError(
        c as Context<WorkerEnv>,
        400,
        "VALIDATION_FAILED",
        MESSAGES[target],
        validationFields(result.error.issues, result.data),
      );
    }
  });
}

// OpaqueId in openapi/v2.yaml; migrated rows keep Mongo ObjectIds.
export const opaqueId = z.string().min(1).max(128);
