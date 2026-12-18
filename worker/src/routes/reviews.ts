import type { createDb } from "../db/client";
import { reviews } from "../db/schema";

// Used at the review creation boundary. A targeted conflict is atomic and
// leaves other constraint errors visible to the central error handler.
export async function insertReview(
  db: ReturnType<typeof createDb>,
  input: typeof reviews.$inferInsert,
) {
  const [review] = await db
    .insert(reviews)
    .values(input)
    .onConflictDoNothing({ target: [reviews.userId, reviews.facultyId] })
    .returning();

  if (!review) {
    return {
      status: 409 as const,
      error: {
        code: "ALREADY_REVIEWED",
        message: "You already reviewed this faculty member.",
      },
    };
  }

  return { status: 201 as const, review };
}
