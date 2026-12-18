import { and, eq, type SQL, sql } from "drizzle-orm";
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

// Hides content written by users the viewer has blocked.
export function notBlocked(viewerId: string | null, author: SQLiteColumn) {
  return viewerId
    ? sql`${author} not in (select blocked_user_id from blocks where user_id = ${viewerId})`
    : undefined;
}
