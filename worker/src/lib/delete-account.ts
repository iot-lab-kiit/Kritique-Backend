import { sql } from "drizzle-orm";
import type { createDb } from "../db/client";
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
    db.run(sql`delete from users where id = ${userId}`),
  ]);
}
