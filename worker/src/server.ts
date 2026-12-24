import { serve } from "@hono/node-server";
import { databaseUrl, envFromProcess, optional } from "./config";
import { applyMigrations, createDb, openDatabase } from "./db/client";
import { createApp } from "./index";
import { runFirebaseDeletions } from "./jobs/firebase-deletions";
import { runModeration } from "./jobs/moderation";
import { runNotifications } from "./jobs/notify";
import { runReputation } from "./jobs/reputation";
import { createSummaryJob } from "./jobs/summaries";
import { runTrending } from "./jobs/trending";
import { createFcm } from "./lib/fcm";
import { createFirebaseUserDeleter } from "./lib/firebase-users";
import { parseServiceAccount, type ServiceAccount } from "./lib/google-access";
import { ollamaModerator } from "./lib/moderation";
import { ollamaSummarizer } from "./lib/summary";

const vars = process.env;
const db = await openDatabase(databaseUrl(vars), vars.DATABASE_AUTH_TOKEN);
if (vars.MIGRATE_ON_START !== "false") {
  await applyMigrations(db, vars.MIGRATIONS_DIR || "migrations");
}

const env = envFromProcess(db, vars);
const app = createApp();
const server = serve(
  {
    fetch: (request) => app.fetch(request, env),
    port: Number(vars.PORT || 8787),
    hostname: vars.HOST || "0.0.0.0",
  },
  (info) =>
    console.log(
      JSON.stringify({ level: "info", event: "listening", port: info.port }),
    ),
);

// Without OLLAMA_URL, checks stay queued until a server that has it starts.
const ollamaUrl = optional(vars.OLLAMA_URL);
if (ollamaUrl) {
  // Longer than an answer needs, because the first one also loads the model.
  const options = { timeoutMs: 300_000 };
  const moderator = ollamaModerator(ollamaUrl, options);
  const summaries = env.AI_SUMMARIES
    ? createSummaryJob(
        createDb(db),
        ollamaSummarizer(ollamaUrl, options),
        moderator,
      )
    : undefined;
  void runModeration(createDb(db), moderator, summaries && (() => summaries()));
} else {
  console.log(JSON.stringify({ level: "warn", event: "moderation_off" }));
}

// The API works without notifications, so a bad key doesn't stop the server.
let googleKey: ServiceAccount | undefined;
let pushOff = "FCM_SERVICE_ACCOUNT_BASE64 is not set.";
try {
  const key = optional(vars.FCM_SERVICE_ACCOUNT_BASE64);
  if (key) googleKey = parseServiceAccount(key);
} catch (error) {
  pushOff = `FCM_SERVICE_ACCOUNT_BASE64: ${(error as Error).message}`;
}
if (!googleKey) {
  console.log(
    JSON.stringify({
      level: "warn",
      event: "notifications_off",
      reason: pushOff,
    }),
  );
}
void runNotifications(createDb(db), googleKey && createFcm(googleKey), {
  moderated: ollamaUrl !== undefined,
});

// Only on production. Staging signs in with the same Firebase project, so there
// it would remove the live app's sign-in too.
if (optional(vars.DELETE_FIREBASE_USERS) === "true" && googleKey) {
  void runFirebaseDeletions(createDb(db), createFirebaseUserDeleter(googleKey));
} else {
  console.log(
    JSON.stringify({ level: "warn", event: "firebase_deletion_off" }),
  );
}

void runReputation(createDb(db));
void runTrending(createDb(db));

function shutdown() {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
