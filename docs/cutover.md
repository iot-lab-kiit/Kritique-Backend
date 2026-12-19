# Cutover: v1 (Express + MongoDB on Render) → v2 (Workers + D1)

This moves every KIIT user, faculty member, review, vote, reaction and bookmark from MongoDB to D1, then moves the app from v1 to v2. It ends with Render shut down and the v1 code deleted. The tool is `worker/scripts/migrate-from-mongo.ts` (#71).

## What the migration does

| v1 (Mongo) | v2 (D1) | Notes |
|---|---|---|
| `users` | `users` | Ids keep their ObjectId hex strings. All users are attached to `kiit`. Emails are lower-cased, and photo URLs that aren't http(s) become null. **Duplicate Firebase `uid`s** (v1 doesn't enforce uniqueness) merge into the earliest account, and their content moves with them. |
| `faculties` | `faculty` | `department` is null, since v1 has none. Aggregates are recomputed from the migrated reviews, never copied. |
| `reviews` | `reviews` | Imported as `published`, because v1 shows every review whatever its `status`. v1 stored raw text, so the v2 profanity filter runs: mild profanity gets a masked copy, and **severe language makes the review `hidden`** pending moderation. Old category ratings go into `legacy_*`. When one user has two reviews of the same faculty member, the most recently updated one is kept. |
| `reviewvotes` | `votes` | `up`/`down` become `1`/`-1`, and the latest vote per user and review wins. Review vote counts are recomputed from these rows. |
| `facultyreactions` | `faculty_reactions` | The latest per user and faculty wins. Likes and dislikes are recomputed. |
| `users.bookmark[]` | `bookmarks` | Duplicates and unknown faculty ids are dropped. v1 recorded no time, so `created_at` is the import time. |

Everything skipped, merged or hidden is listed with its reason in `report.json`. `v1FacultyDrift` lists faculty whose stored v1 counters already disagreed with v1's own review documents. v2 uses the recomputed values.

Every statement is an upsert, so applying the same plan again changes nothing. After a failed chunk, re-run `apply`.

## 1. Snapshot production

Run the backup first. It verifies that the archive restores:

```sh
bash ~/kritique-backup/backup.sh        # reads MONGO_URI from ~/kritique-backup/mongo.env
```

Export each collection from that archive. The archive is restored into a throwaway local Mongo, so production is only read once, by the backup:

```sh
ARCHIVE=kritique-v1-<stamp>.archive.gz     # from the backup step
mkdir -p ~/kritique-migration/in
docker run -d --rm --name k-export -v ~/kritique-backup:/backup:ro -v ~/kritique-migration/in:/out mongo:8.0
docker exec k-export mongorestore --gzip --archive=/backup/$ARCHIVE --quiet
DB=$(docker exec k-export mongosh --quiet --eval 'db.adminCommand({listDatabases:1}).databases.map(d=>d.name).filter(n=>!["admin","config","local"].includes(n))[0]')
for c in users faculties reviews reviewvotes facultyreactions; do
  docker exec k-export mongoexport --db "$DB" --collection $c --jsonFormat=canonical --out /out/$c.json --quiet
done
docker stop k-export
```

Keep `~/kritique-migration` out of the repo. It contains personal data (names, emails, review text).

## 2. Plan

```sh
cd worker
bun scripts/migrate-from-mongo.ts plan --in ~/kritique-migration/in --out ~/kritique-migration/out
```

Read `out/report.json` before going further. Check `skipped`, `mergedUsers`, `hiddenForLanguage` and `v1FacultyDrift`. Look closely at anything unexpected; for example, many orphaned reviews would mean a broken export.

## 3. Dry run on staging (required before the cutover date)

The target database needs the schema and the KIIT seed (`migrations/0001_seed_kiit.sql`).

```sh
bunx wrangler d1 migrations apply DB --remote --env staging
bun scripts/migrate-from-mongo.ts apply  --out ~/kritique-migration/out --target staging
bun scripts/migrate-from-mongo.ts verify --out ~/kritique-migration/out --target staging
```

`verify` checks row counts and every faculty member's review total and average against values computed independently from the export. It writes `out/verification-staging.md`, which is the report to attach to #71, and exits non-zero on any mismatch. Then point a debug build of the app at staging and check sign-in, faculty lists, reviews, history and bookmarks for a few real accounts.

Running against `--target local` (after `bunx wrangler d1 migrations apply DB --local`) does the same on the local D1.

## 4. Cutover

Announce the window in the app (Remote Config banner) at least a day ahead.

1. **v1 read-only.** Point Render's `MONGO_URI` at a MongoDB user with the `read` role only, then redeploy. Reads keep working and writes fail. Nothing written to v1 after this point can be lost.
2. **Final snapshot and migration.** Repeat steps 1–2 on the now-frozen data. Then run `apply` and `verify` with `--target production` into the empty production D1. Don't continue unless `verify` passes.
3. **Release.** Ship the app build that talks to v2. Keep the old version allowed at first.
4. **Watch for a day.** Check Workers logs and error rates, and test real sign-ins.
5. **Force update.** Raise the Remote Config minimum version so the remaining v1 clients update.
6. **Shut down v1.** Once v1 traffic has stopped: take a last backup, suspend the Render service, then delete it and the v1 code in a separate PR. Keep the final Mongo archive (encrypted, off this laptop too) until the backup policy in #44 covers D1.

## 5. Rollback plan

| When | Trigger | Action | Data impact |
|---|---|---|---|
| Before step 3 (release) | `verify` fails, or the staging app check fails | Stop. Restore the writable `MONGO_URI` on Render. Fix the cause and repeat later. | None. v2 has served nobody. |
| Steps 3–4 (old app still allowed) | v2 errors, wrong data, or sign-in failures | Restore the writable `MONGO_URI` on Render. Pull the v2 build from rollout (Play staged rollout halt). Announce. | Writes made to v2 since release aren't in v1. Export them from D1 (`wrangler d1 export`) and apply them to Mongo by hand before reopening v1, or accept losing them. Keep this window short. |
| After step 5 (force update) | Serious v2 problem | Fix forward on v2. For data damage, restore D1 with Time Travel (`wrangler d1 time-travel restore DB --env production --timestamp <before>`). | Up to the restore point. |

The Mongo archive from step 4.2 is the last v1 state. Keep it until v1 is deleted and the D1 backups (#44) are proven.
