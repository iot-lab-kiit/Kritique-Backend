import { databaseUrl } from "./config";
import { applyMigrations, openDatabase } from "./db/client";

// Applies pending migrations and exits. Deploys can run this before starting a
// new version, with MIGRATE_ON_START=false on the server.
const db = await openDatabase(
  databaseUrl(process.env),
  process.env.DATABASE_AUTH_TOKEN,
);
await applyMigrations(db, process.env.MIGRATIONS_DIR || "migrations");
db.close();
console.log(JSON.stringify({ level: "info", event: "migrated" }));
