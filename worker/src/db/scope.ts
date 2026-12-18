import { and, eq, type SQL } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";

// Every query on university content goes through this, so the tenant filter
// can't be forgotten: `where(scoped(faculty, university.id, eq(...)))`.
export function scoped(
  table: { universityId: SQLiteColumn },
  universityId: string,
  ...conditions: (SQL | undefined)[]
) {
  return and(eq(table.universityId, universityId), ...conditions);
}
