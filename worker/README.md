# Kritique v2 Worker

From `worker/` with Node 26 and the repository's Bun version:

```sh
bun install --frozen-lockfile
bun run dev
curl -i http://127.0.0.1:8787/healthz
```

Local development uses emulated D1, KV, Queues, R2 and rate limits. Workers AI is configured for
staging and production only. Cloudflare resource IDs in `wrangler.jsonc` are placeholders pending
[#31](https://github.com/iot-lab-kiit/Kritique-Backend/issues/31). Set `FIREBASE_PROJECT_ID` in
`.dev.vars` when exercising protected routes locally, or provision it per deployed environment.
The health route does not require Firebase configuration.

## Database and checks

Define tables in `src/db/schema.ts` and run `bun run db:generate` to generate SQL and snapshots in
`migrations/`. Apply generated migrations with `bunx wrangler d1 migrations apply DB --local`.
The migrations create the initial schema and seed KIIT with its email domain. After applying
them, the public university picker can call the local Worker without credentials.

```sh
curl -i http://127.0.0.1:8787/v2/universities
```

```sh
bun run lint
bun run typecheck
bun run test
```

Vitest runs inside the Workers runtime against local D1. The authentication tests use synthetic
signing keys and an in-process JWKS response.
