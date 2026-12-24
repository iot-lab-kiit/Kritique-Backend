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
  const testCerts = optional(vars.ANDROID_TEST_CERT_SHA256)
    ?.split(",")
    .map((cert) => cert.trim().toUpperCase());
  if (
    testCerts?.some((cert) => !/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(cert))
  ) {
    throw new Error(
      "ANDROID_TEST_CERT_SHA256 must be SHA-256 fingerprints separated by commas.",
    );
  }
  const appleAppId = optional(vars.APPLE_APP_ID);
  if (appleAppId && !/^[A-Z0-9]{10}\.[A-Za-z0-9.-]+$/.test(appleAppId)) {
    throw new Error("APPLE_APP_ID must be <team ID>.<bundle ID>.");
  }
  return {
    DB: db,
    RATE_LIMITS: createRateLimits(),
    CLIENT_IP_HEADER: optional(vars.CLIENT_IP_HEADER),
    APP_CHECK_PROJECT_NUMBER: projectNumber,
    ANDROID_TEST_CERTS: testCerts,
    APPLE_APP_ID: appleAppId,
    FIREBASE_PROJECT_ID: optional(vars.FIREBASE_PROJECT_ID),
    REPORT_HIDE_THRESHOLD: optional(vars.REPORT_HIDE_THRESHOLD),
    TERMS_VERSION: optional(vars.TERMS_VERSION),
    AI_SUMMARIES: optional(vars.AI_SUMMARIES) === "true",
  };
}

export function databaseUrl(vars: Record<string, string | undefined>) {
  return optional(vars.DATABASE_URL) ?? "file:kritique-dev.db";
}
