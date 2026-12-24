import { serve } from "@hono/node-server";
import { databaseUrl, envFromProcess, optional } from "./config";
import { applyMigrations, createDb, openDatabase } from "./db/client";
import { createApp } from "./index";
import { runModeration } from "./jobs/moderation";
import { createSummaryJob } from "./jobs/summaries";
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

function shutdown() {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
