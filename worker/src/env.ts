import type { Client } from "@libsql/client";
import type { RateLimits } from "./lib/rate-limit";

/** Services and configuration the app reads from Hono's `c.env`. */
export type Env = {
  DB: Client;
  RATE_LIMITS: RateLimits;
  /** Header with the caller's address, set by our proxy. */
  CLIENT_IP_HEADER?: string;
  /** Turns App Check on, for this Firebase project number. */
  APP_CHECK_PROJECT_NUMBER?: string;
  /** More certificates whose app builds may open our links, for testing. */
  ANDROID_TEST_CERTS?: string[];
  /** `<team ID>.<bundle ID>` of the iOS app that may open our links. */
  APPLE_APP_ID?: string;
  FIREBASE_PROJECT_ID?: string;
  REPORT_HIDE_THRESHOLD?: string;
  TERMS_VERSION?: string;
  /** Writes and shows AI summaries of reviews. */
  AI_SUMMARIES?: boolean;
};
