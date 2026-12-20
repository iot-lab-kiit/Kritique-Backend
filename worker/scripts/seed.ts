// Local demo data on top of the KIIT row the migrations seed. Safe to rerun.
// Usage: bun run seed (uses DATABASE_URL, default file:kritique-dev.db)
import { databaseUrl } from "../src/config";
import { applyMigrations, createDb, openDatabase } from "../src/db/client";
import { faculty, users } from "../src/db/schema";
import { insertReview } from "../src/routes/reviews";

const url = databaseUrl(process.env);
if (!url.startsWith("file:")) {
  throw new Error("Seed only runs against a local file: database.");
}
const client = await openDatabase(url);
await applyMigrations(client, process.env.MIGRATIONS_DIR || "migrations");
const db = createDb(client);
const universityId = "kiit";

const demoFaculty = [
  { id: "seed-faculty-1", name: "Demo Faculty One", department: "CSE" },
  { id: "seed-faculty-2", name: "Demo Faculty Two", department: "ECE" },
  {
    id: "seed-faculty-3",
    name: "Demo Faculty Three",
    department: "Mechanical",
  },
];
await db
  .insert(faculty)
  .values(demoFaculty.map((row) => ({ ...row, universityId })))
  .onConflictDoNothing();

const demoUsers = [
  { id: "seed-user-1", firebaseUid: "seed-firebase-1", anonName: "Finch" },
  { id: "seed-user-2", firebaseUid: "seed-firebase-2", anonName: "Sparrow" },
];
await db
  .insert(users)
  .values(
    demoUsers.map((row) => ({ ...row, universityId, name: "Demo Student" })),
  )
  .onConflictDoNothing();

const demoReviews = [
  {
    user: "seed-user-1",
    faculty: "seed-faculty-1",
    rating: 4.5,
    feedback: "Clear lectures and fair grading.",
  },
  {
    user: "seed-user-2",
    faculty: "seed-faculty-1",
    rating: 3.5,
    feedback: "Good content, fast pace.",
  },
  {
    user: "seed-user-1",
    faculty: "seed-faculty-2",
    rating: 4,
    feedback: "Helpful in lab sessions.",
  },
];
for (const [index, review] of demoReviews.entries()) {
  await insertReview(db, {
    id: `seed-review-${index + 1}`,
    universityId,
    userId: review.user,
    facultyId: review.faculty,
    rating: review.rating,
    feedback: review.feedback,
    status: "published",
  });
}

client.close();
console.log(
  `Seeded ${demoFaculty.length} faculty and ${demoReviews.length} reviews into ${url}`,
);
