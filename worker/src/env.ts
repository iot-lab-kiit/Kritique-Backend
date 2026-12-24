import type { Client } from "@libsql/client";
import type { RateLimiter } from "./lib/rate-limit";

/** Services and configuration the app reads from Hono's `c.env`. */
export type Env = {
  DB: Client;
  API_RATE_LIMITER: RateLimiter;
  FIREBASE_PROJECT_ID?: string;
  REPORT_HIDE_THRESHOLD?: string;
  TERMS_VERSION?: string;
  /** Writes and shows AI summaries of reviews. */
  AI_SUMMARIES?: boolean;
};
