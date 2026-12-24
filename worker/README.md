# Kritique v2 API

Hono on Node with SQLite through libSQL, shipped as a Docker image. Dev and staging run on the
team VPS with Docker Compose (`deploy/compose.staging.yaml`, see `docs/staging.md`); production
runs there too, as its own Dokploy service (`deploy/compose.production.yaml`, see
`docs/production.md`).

## Local development

From `worker/` with Node 26 and the repository's Bun version:

```sh
bun install --frozen-lockfile
bun run seed     # optional: demo faculty and reviews
bun run dev      # migrations apply on start, then the server reloads on change
curl -i http://127.0.0.1:8787/healthz
curl -i http://127.0.0.1:8787/v2/universities
```

The local database is the file `kritique-dev.db` (git-ignored). Bun loads a `.env` file in
`worker/` if present. Set `FIREBASE_PROJECT_ID` there to exercise protected routes. The health and
university routes don't need it. `bun run mock` serves `../openapi/v2.yaml` with Prism instead of
the real server.

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `DATABASE_URL` | `file:kritique-dev.db` (image: `file:/data/kritique.db`) | `file:` for a local SQLite file, or a remote libSQL URL |
| `DATABASE_AUTH_TOKEN` | unset | Token for a remote libSQL database |
| `PORT` / `HOST` | `8787` (image: `8080`) / `0.0.0.0` | Listen address |
| `MIGRATE_ON_START` | `true` | Set `false` when the deploy runs `node dist/migrate.js` first |
| `MIGRATIONS_DIR` | `migrations` (image: `/app/migrations`) | Folder with the SQL migrations |
| `FIREBASE_PROJECT_ID` | unset | Required for protected routes (`503` without it) |
| `TERMS_VERSION`, `REPORT_HIDE_THRESHOLD` | unset | Optional policy settings |
| `CLIENT_IP_HEADER` | unset | Header with the caller's address, for limits per address: `CF-Connecting-IP` behind Cloudflare, `X-Forwarded-For` behind Caddy |
| `APP_CHECK_PROJECT_NUMBER` | unset | Turns on App Check for this Firebase project **number** (not ID). Set it only after an app version that sends App Check tokens has replaced the old ones, or older apps stop working |
| `OLLAMA_URL` | unset | Ollama server for the AI check, e.g. `http://127.0.0.1:11434` (`docs/moderation-model.md`). Without it, checks wait in the queue |
| `AI_SUMMARIES` | unset | `true` writes and shows AI summaries of reviews (`docs/ai-summaries.md`). Needs `OLLAMA_URL` |
| `FCM_SERVICE_ACCOUNT_BASE64` | unset | Secret. Turns on push notifications: the base64 of a service account key (below) |
| `DELETE_FIREBASE_USERS` | unset | `true` also deletes the Firebase sign-in (name, email, photo) of deleted accounts, with the key above. Production only: staging shares the Firebase project with the live app. While off, the deletions wait |
| `ANDROID_TEST_CERT_SHA256` | unset | Staging only. Fingerprints of debug keys whose builds may open shared links, separated by commas. Get yours with `./gradlew signingReport` in the app repo |
| `APPLE_APP_ID` | unset | `<team ID>.<bundle ID>` of the iOS app. Without it, `apple-app-site-association` answers `404` |

Empty values count as unset. Rate limits live in process memory, so they apply per container. The
budgets are in `src/lib/rate-limit.ts`.

Without `CLIENT_IP_HEADER`, only signed-in users are limited, because every caller would share the
proxy's address. Name a header the proxy always overwrites, or callers can fake their address.

### Push notifications

1. In Google Cloud, in the **same project the app uses for Firebase**, enable the Firebase Cloud
   Messaging API. Create a service account with the role **Firebase Cloud Messaging API Admin**,
   then create a JSON key for it.
   On production, also give it the role **Firebase Authentication Admin**, which deleting accounts
   needs. Never on staging.
2. Copy the key as one line: `base64 < key.json | tr -d '\n'`. On a Mac, add `| pbcopy`.
3. Put it in `FCM_SERVICE_ACCOUNT_BASE64` where the server gets its settings (Dokploy: **Environment**),
   deploy, and delete the file. Never commit it or paste it in an issue or chat.

The log shows `notifications_off` with the reason when it is missing or unreadable, and
`notification_failed` when Google refuses a push. `firebase_deletion_failed` means the key
can't delete sign-ins, usually because of the missing role. Those deletions are tried again until they work. Without the key, queued notifications are dropped
after a day.

## Docker

```sh
docker build -t kritique-v2 .
docker run -d -p 8080:8080 -v kritique-data:/data -e FIREBASE_PROJECT_ID=... kritique-v2
```

The image runs as the non-root `node` user, applies pending migrations on start, keeps the SQLite
file on the `/data` volume, and has a `HEALTHCHECK` on `/healthz`. Mount `/data` on persistent
storage (a named Docker volume). With a remote libSQL database, set `DATABASE_URL` and
`DATABASE_AUTH_TOKEN` and no volume is needed. CI boots the image and scans it with Trivy.

## Database and checks

Define tables in `src/db/schema.ts` and run `bun run db:generate` to generate SQL and snapshots in
`migrations/`. The server applies them on start (`bun run migrate` applies them without starting
it). The migrations create the initial schema and seed KIIT with its email domain.

```sh
bun run lint
bun run typecheck
bun run test
```

Vitest runs on Node, with a fresh SQLite database per test file. The authentication tests use
synthetic signing keys and an in-process JWKS response.

## Adding a route

- Implement the operation as written in `../openapi/v2.yaml` (change the spec first), and list it in
  `../docs/api.md`. A test fails if it is missing there.
- Rate limits apply to every `/v2` route by themselves. Add nothing per route.
- Public operations (`security: []`) are registered in `src/index.ts` above the
  `app.use("/v2/*", firebaseAuth)` line; everything else goes below it and can read
  `c.get("firebaseUser")`.
- Protected routes also get `c.get("university")`, resolved from the verified email domain (an
  unsupported domain is `403 UNIVERSITY_NOT_SUPPORTED`), and `c.get("account")`, which is null
  until `PUT /v2/me` provisions it.
- Filter every query on university content with `scoped(table, university.id, ...)` from
  `src/db/scope.ts`. Rows from another university must look absent (`404`).
- Validate every body, query and path with `validate(target, schema)` from
  `src/middleware/validate.ts`. It answers `400 VALIDATION_FAILED` with per-field reasons. A bare
  `zValidator` would leak zod's error object instead.
- Return errors with `apiError(c, status, CODE, message, fields?)` from `src/middleware/error.ts`.
  Unexpected exceptions become `500 INTERNAL_ERROR`, and only the error's type is logged.
- Check responses against the spec with `checkResponse(res, method, path)` from
  `test/contract.ts`; `test/contract.test.ts` shows the pattern.
