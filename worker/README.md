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

## Adding a route

- Implement the operation as written in `../openapi/v2.yaml` (change the spec first).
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
