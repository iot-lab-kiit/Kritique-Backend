# Cutover: v1 (Express + MongoDB) → v2 (Hono on Node + libSQL)

This moves every KIIT user, faculty member, review, vote, reaction and bookmark from MongoDB into the v2 libSQL database, then moves the app from v1 to v2. It ends with the v1 service shut down and the v1 code deleted. The tool is `worker/scripts/migrate-from-mongo.ts` (#71, #103).

The script's `apply` and `verify` steps connect with `DATABASE_URL` (plus `DATABASE_AUTH_TOKEN` for a remote libSQL database), exactly like the server. A `file:` URL means a local SQLite file.

## What the migration does

| v1 (Mongo) | v2 (libSQL) | Notes |
|---|---|---|
| `users` | `users` | Ids keep their ObjectId hex strings. All users are attached to `kiit`. Emails are lower-cased, and photo URLs that aren't http(s) become null. **Duplicate Firebase `uid`s** (v1 doesn't enforce uniqueness) merge into the earliest account, and their content moves with them. |
| `faculties` | `faculty` | `department` is null, since v1 has none. Aggregates are recomputed from the migrated reviews, never copied. |
| `reviews` | `reviews` | Imported as `published`, because v1 shows every review whatever its `status`. v1 stored raw text, so the v2 profanity filter runs: mild profanity gets a masked copy, and **severe language makes the review `hidden`** pending moderation. Old category ratings go into `legacy_*`. The four star ratings stay empty, and [older reviews are filled in when read](api.md#reviews). When one user has two reviews of the same faculty member, the most recently updated one is kept. |
| `reviewvotes` | `votes` | `up`/`down` become `1`/`-1`, and the latest vote per user and review wins. Review vote counts are recomputed from these rows. |
| `facultyreactions` | `faculty_reactions` | The latest per user and faculty wins. Likes and dislikes are recomputed. |
| `users.bookmark[]` | `bookmarks` | Duplicates and unknown faculty ids are dropped. v1 recorded no time, so `created_at` is the import time. |

Everything skipped, merged or hidden is listed with its reason in `report.json`. `v1FacultyDrift` lists faculty whose stored v1 counters already disagreed with v1's own review documents. v2 uses the recomputed values.

Each SQL file in `out/sql/` is one transaction, so a failing file rolls back as a whole. Every statement is an upsert, so applying the same plan again changes nothing. `apply` refuses a database that already has users unless you pass `--resume`: use it only to finish an interrupted apply of the same plan, never on a database that v2 has been serving (upserts would revert edits made there).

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

Start from an empty database that has the schema and the KIIT seed. `bun run migrate` creates both (the server also does on start).

**Local rehearsal first.** It needs nothing but this laptop:

```sh
export DATABASE_URL=file:$HOME/kritique-migration/rehearsal.db
bun run migrate
bun scripts/migrate-from-mongo.ts apply  --out ~/kritique-migration/out
bun scripts/migrate-from-mongo.ts verify --out ~/kritique-migration/out
```

**Staging (Docker Compose on the VPS, #106, `docs/staging.md`).** Staging keeps SQLite as a file on the container's `/data` volume, which the script can't reach from here. Build the file locally, then put it in place:

1. Run the local rehearsal above into a fresh file, for example `staging.db`, and check that `verify` passes. When the script exits, the file has no `-wal` or `-shm` companion. Copy it only in that state.
2. Copy it to the VPS, into `/opt/kritique-staging/backups/` (the `backups` folder is mounted in the stack).
3. Load it with the restore commands in `docs/staging.md` step 6, using the uncompressed file (`cp /backups/staging.db /data/kritique.db` in place of the `gunzip` line). They stop v2, replace the database, fix its owner, and start v2 again.
4. v2 applies any newer migrations on start. Then delete `backups/staging.db`: the backup job copies that folder off-box, and the file holds personal data.

**Remote libSQL.** If staging uses a remote libSQL database instead, set `DATABASE_URL` and `DATABASE_AUTH_TOKEN` and run `bun run migrate`, `apply` and `verify` directly against it.

`verify` checks row counts and every faculty member's review total and average against values computed independently from the export. It writes `out/verification-<time>.md`, which is the report to attach to #71, and exits non-zero on any mismatch. Then point a debug build of the app at staging (`V2_BASE_URL` in `local.properties`) and check sign-in, faculty lists, reviews, history and bookmarks for a few real accounts.

## 4. Cutover

Announce the window at least a day ahead, for example in the college groups. The released app has no way to show a banner.

1. **v1 read-only.** Point Render's `MONGO_URI` at a MongoDB user with the `read` role only, then redeploy. Reads keep working and writes fail. Nothing written to v1 after this point can be lost.
2. **Final snapshot and migration.** Repeat steps 1–2 on the now-frozen data. Then run `bun run migrate`, `apply` and `verify` against a fresh local file, as in the rehearsal. Don't continue unless `verify` passes. Then load that file into production (`docs/production.md` section 4).
3. **Release.** Ship the app build that talks to v2. Keep the old version allowed at first.
4. **Watch for a day.** Check the v2 service logs and error rates, and test real sign-ins.
5. **Force update.** Apps already released have no Remote Config, so v1 has to turn them away. On Render, set `APP_VERSION` to the new version and `ENFORCE_APP_VERSION` to `true`. Every request from the old app then gets "New Update Found! Please update the app.", and the app's own Play update prompt offers the new version. The v2 app doesn't call v1, so it isn't affected. Remote Config (IoT-Teacher-Review-App#175) covers later updates.
6. **Shut down v1.** Once v1 traffic has stopped: take a last backup, suspend the Render service, then delete it and the v1 code in a separate PR. Keep the final Mongo archive (encrypted, off this laptop too) until a production restore has been tested (`docs/production.md`).

## 5. Rollback plan

| When | Trigger | Action | Data impact |
|---|---|---|---|
| Before step 3 (release) | `verify` fails, or the staging app check fails | Stop. Restore the writable `MONGO_URI` on Render. Fix the cause and repeat later. | None. v2 has served nobody. |
| Steps 3–4 (old app still allowed) | v2 errors, wrong data, or sign-in failures | Restore the writable `MONGO_URI` on Render. Pull the v2 build from rollout (Play staged rollout halt). Announce. | Writes made to v2 since release aren't in v1. Export them from the v2 database (`sqlite3 kritique.db .dump`, or the libSQL host's export) and apply them to Mongo by hand before reopening v1, or accept losing them. Keep this window short. |
| After step 5 (force update) | Serious v2 problem | Fix forward on v2. For data damage, restore the v2 database from its latest backup (`docs/production.md` section 3). | Up to the restore point. |

The Mongo archive from step 4.2 is the last v1 state. Keep it until v1 is deleted and a production restore (`docs/production.md`) is proven.
