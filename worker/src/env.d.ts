declare namespace Cloudflare {
  interface Exports {
    default: Fetcher;
  }

  interface Env {
    DB: D1Database;
    CACHE: KVNamespace;
    MODERATION_QUEUE: Queue;
    NOTIFICATIONS_QUEUE: Queue;
    IMPORTS_QUEUE: Queue;
    AI?: Ai;
    FILES: R2Bucket;
    API_RATE_LIMITER: RateLimit;
    FIREBASE_PROJECT_ID?: string;
    REPORT_HIDE_THRESHOLD?: string;
    TERMS_VERSION?: string;
  }
}
