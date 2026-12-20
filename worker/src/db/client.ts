import { type Client, createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { migrate } from "drizzle-orm/libsql/migrator";
import * as schema from "./schema";

function connect(client: Client) {
  return drizzle(client, { schema });
}

export type Db = ReturnType<typeof connect>;

const handles = new WeakMap<Client, Db>();

/** The Drizzle handle for a libSQL client, created once per client. */
export function createDb(client: Client): Db {
  let db = handles.get(client);
  if (!db) {
    db = connect(client);
    handles.set(client, db);
  }
  return db;
}

/**
 * Opens a libSQL database: a `file:` URL for a local SQLite file, or a remote
 * libSQL URL with its auth token. libSQL enforces foreign keys by default.
 */
export async function openDatabase(url: string, authToken?: string) {
  const client = createClient({ url, authToken });
  // WAL lets reads run while a write is in progress. The setting is stored in
  // the database file, so it only applies to local files.
  if (url.startsWith("file:")) await client.execute("PRAGMA journal_mode=WAL");
  return client;
}

/** Applies the SQL files in `migrations/` that this database hasn't run yet. */
export async function applyMigrations(
  client: Client,
  migrationsFolder = "migrations",
) {
  await migrate(createDb(client), { migrationsFolder });
}
