import { serve } from "@hono/node-server";
import { databaseUrl, envFromProcess } from "./config";
import { applyMigrations, openDatabase } from "./db/client";
import { createApp } from "./index";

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

function shutdown() {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
