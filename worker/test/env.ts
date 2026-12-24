import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyMigrations, openDatabase } from "../src/db/client";
import type { Env } from "../src/env";
import app from "../src/index";
import { createRateLimits } from "../src/lib/rate-limit";

// Vitest loads this module once per test file, so every file gets its own
// SQLite database, as each file had its own D1 database before.
const directory = mkdtempSync(join(tmpdir(), "kritique-test-"));

export const env: Env = {
  DB: await openDatabase(`file:${join(directory, "test.db")}`),
  // Tests make many calls as one user; test/rate-limit.test.ts sets its own.
  RATE_LIMITS: createRateLimits({ userReads: 1e6, userWrites: 1e6 }),
};

export const applyTestMigrations = () => applyMigrations(env.DB);

/** Sends a request through the whole app, with this file's database. */
export const fetchApp = (input: string | Request, init?: RequestInit) =>
  app.fetch(new Request(input, init), env);
