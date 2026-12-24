import { databaseUrl } from "./config";
import { createDb, openDatabase } from "./db/client";
import {
  deleteAccount,
  deleteReviews,
  findByEmail,
} from "./lib/delete-account";

// For deletion requests sent by email (docs/production.md). Shows what it found
// and deletes only with --yes:
//   node dist/delete-account.js student@kiit.ac.in [--with-reviews] [--yes]
const [email, ...flags] = process.argv.slice(2);
const known = ["--yes", "--with-reviews"];
if (!email?.includes("@") || flags.some((flag) => !known.includes(flag))) {
  console.error(
    "Usage: node dist/delete-account.js <email> [--with-reviews] [--yes]",
  );
  process.exit(2);
}
const withReviews = flags.includes("--with-reviews");

const client = await openDatabase(
  databaseUrl(process.env),
  process.env.DATABASE_AUTH_TOKEN,
);
const db = createDb(client);
const found = await findByEmail(db, email);
console.log(
  `Accounts: ${found.userIds.length}. Replies to delete: ${found.replies}. Reviews to ${withReviews ? "delete" : "keep without an author"}: ${found.reviews}.`,
);
if (found.userIds.length > 0 && flags.includes("--yes")) {
  for (const userId of found.userIds) {
    if (withReviews) await deleteReviews(db, userId);
    await deleteAccount(db, userId);
  }
  console.log("Deleted.");
} else if (found.userIds.length > 0) {
  console.log("Nothing was deleted. Add --yes to delete.");
}
client.close();
