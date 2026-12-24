import type { Client } from "@libsql/client";
import type { Env } from "./env";
import { createRateLimits } from "./lib/rate-limit";

/** Optional settings: unset and empty values both count as not configured. */
export function optional(value: string | undefined) {
  return value?.trim() ? value.trim() : undefined;
}

/** Builds the app's `c.env` from process environment variables. */
export function envFromProcess(
  db: Client,
  vars: Record<string, string | undefined> = process.env,
): Env {
  const projectNumber = optional(vars.APP_CHECK_PROJECT_NUMBER);
  if (projectNumber && !/^\d+$/.test(projectNumber)) {
    // With the project ID here, every request would be refused.
    throw new Error("APP_CHECK_PROJECT_NUMBER must be the project number.");
  }
  return {
    DB: db,
    RATE_LIMITS: createRateLimits(),
    CLIENT_IP_HEADER: optional(vars.CLIENT_IP_HEADER),
    APP_CHECK_PROJECT_NUMBER: projectNumber,
    FIREBASE_PROJECT_ID: optional(vars.FIREBASE_PROJECT_ID),
    REPORT_HIDE_THRESHOLD: optional(vars.REPORT_HIDE_THRESHOLD),
    TERMS_VERSION: optional(vars.TERMS_VERSION),
    AI_SUMMARIES: optional(vars.AI_SUMMARIES) === "true",
  };
}

export function databaseUrl(vars: Record<string, string | undefined>) {
  return optional(vars.DATABASE_URL) ?? "file:kritique-dev.db";
}
