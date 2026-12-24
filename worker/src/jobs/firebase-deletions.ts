import { setTimeout as sleep } from "node:timers/promises";
import { asc, eq, lte } from "drizzle-orm";
import type { Db } from "../db/client";
import { firebaseDeletions, users } from "../db/schema";
import type { FirebaseUserDeleter } from "../lib/firebase-users";

const POLL_MS = 60_000;

/** 1 minute, doubling up to 1 hour. Never gives up: we promised to delete it. */
const retryDelayMs = (attempts: number) =>
  Math.min(60_000 * 2 ** attempts, 3_600_000);

const log = (level: string, event: string, fields: object) =>
  console.log(JSON.stringify({ level, event, ...fields }));

/**
 * Deletes the Firebase sign-in record (name, email, photo) of the next deleted
 * account; false when none is due.
 */
export async function deleteNextFirebaseUser(
  db: Db,
  deleteUser: FirebaseUserDeleter,
  now = new Date(),
): Promise<boolean> {
  const [row] = await db
    .select({ job: firebaseDeletions, userId: users.id })
    .from(firebaseDeletions)
    .leftJoin(users, eq(users.firebaseUid, firebaseDeletions.uid))
    .where(lte(firebaseDeletions.runAt, now.toISOString()))
    .orderBy(asc(firebaseDeletions.runAt))
    .limit(1);
  if (!row) return false;
  const { job, userId } = row;
  const isJob = eq(firebaseDeletions.uid, job.uid);
  try {
    // They signed up again meanwhile, so the record is in use.
    if (!userId) await deleteUser(job.uid);
    await db.delete(firebaseDeletions).where(isJob);
  } catch (error) {
    const attempts = job.attempts + 1;
    const runAt = new Date(now.getTime() + retryDelayMs(job.attempts));
    await db
      .update(firebaseDeletions)
      .set({ attempts, runAt: runAt.toISOString() })
      .where(isJob);
    log("error", "firebase_deletion_failed", {
      attempts,
      error: String(error),
    });
  }
  return true;
}

export async function runFirebaseDeletions(
  db: Db,
  deleteUser: FirebaseUserDeleter,
) {
  for (;;) {
    let worked = false;
    try {
      worked = await deleteNextFirebaseUser(db, deleteUser);
    } catch (error) {
      log("error", "firebase_deletion_loop_failed", { error: String(error) });
    }
    if (!worked) await sleep(POLL_MS);
  }
}
