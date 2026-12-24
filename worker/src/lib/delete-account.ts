import { eq, inArray, sql } from "drizzle-orm";
import type { createDb } from "../db/client";
import { replies, reviews, users } from "../db/schema";
import { refreshFacultyStats } from "../routes/reviews";
import { removeVoterFromKarma } from "./reputation";

type Db = ReturnType<typeof createDb>;

// Reviews stay, so faculty ratings don't move. Each one is handed to its own
// blank author row, which leaves them unlinkable to the student and to each
// other. Everything else the student owns goes with their row (FK cascade),
// after the counts it fed are recomputed without them. One transaction.
export async function deleteAccount(db: Db, userId: string) {
  const blankAuthor = sql`'deleted-' || r.id`;
  await db.batch([
    db.run(sql`
      insert into users (id, university_id, firebase_uid, name, anon_name)
      select ${blankAuthor}, r.university_id, 'deleted:' || r.id,
        'Deleted student', 'Deleted student'
      from reviews r where r.user_id = ${userId}`),
    // Whoever blocked this student keeps not seeing their reviews.
    db.run(sql`
      insert into blocks (university_id, user_id, blocked_user_id)
      select r.university_id, b.user_id, ${blankAuthor}
      from reviews r join blocks b on b.blocked_user_id = r.user_id
      where r.user_id = ${userId}`),
    db.run(sql`
      update reviews set user_id = 'deleted-' || id
      where user_id = ${userId}`),
    db.run(sql`
      update reviews set
        upvotes = (select count(*) from votes v
          where v.review_id = reviews.id and v.value = 1
          and v.user_id <> ${userId}),
        downvotes = (select count(*) from votes v
          where v.review_id = reviews.id and v.value = -1
          and v.user_id <> ${userId})
      where id in (select review_id from votes where user_id = ${userId})`),
    db.run(sql`
      update reviews set
        reply_count = (select count(*) from replies p
          where p.review_id = reviews.id and p.status = 'published'
          and p.user_id <> ${userId})
      where id in (select review_id from replies where user_id = ${userId})`),
    db.run(sql`
      update faculty set
        likes = (select count(*) from faculty_reactions f
          where f.faculty_id = faculty.id and f.type = 'like'
          and f.user_id <> ${userId}),
        dislikes = (select count(*) from faculty_reactions f
          where f.faculty_id = faculty.id and f.type = 'dislike'
          and f.user_id <> ${userId})
      where id in
        (select faculty_id from faculty_reactions where user_id = ${userId})`),
    removeVoterFromKarma(db, userId),
    db.run(sql`
      insert into firebase_deletions (uid)
      select firebase_uid from users where id = ${userId}
      on conflict do nothing`),
    db.run(sql`delete from users where id = ${userId}`),
  ]);
}

/**
 * Accounts with this email, and what they wrote. Someone whose sign-in was
 * recreated can have more than one.
 */
export async function findByEmail(db: Db, email: string) {
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(sql`lower(${users.email})`, email.trim().toLowerCase()));
  const userIds = rows.map(({ id }) => id);
  return {
    userIds,
    reviews: await db.$count(reviews, inArray(reviews.userId, userIds)),
    replies: await db.$count(replies, inArray(replies.userId, userIds)),
  };
}

/** Deletes a student's reviews, for those who ask for it with their account. */
export async function deleteReviews(db: Db, userId: string) {
  const written = await db
    .select({
      universityId: reviews.universityId,
      facultyId: reviews.facultyId,
    })
    .from(reviews)
    .where(eq(reviews.userId, userId));
  await db.batch([
    db.delete(reviews).where(eq(reviews.userId, userId)),
    ...written.map(({ universityId, facultyId }) =>
      refreshFacultyStats(db, universityId, facultyId),
    ),
  ]);
}
