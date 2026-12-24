# Kritique Backend

Backend API for Kritique, the teacher review app. The repository holds two versions:

| | Where | Built with | Docs |
|---|---|---|---|
| **v2**, all new work | [`worker/`](worker/README.md) | Hono on Node, SQLite through libSQL, Firebase sign-in, Docker | [Endpoints](docs/api.md), [spec](openapi/v2.yaml) |
| **v1**, until the [cutover](docs/cutover.md) | repository root | Express, MongoDB, Firebase Admin | [Setup and endpoints](docs/v1.md) |

## Start v2

With Node 26 and the Bun version in `.bun-version`:

```sh
cd worker
bun install --frozen-lockfile
bun run seed     # optional: demo faculty and reviews
bun run dev
curl -i http://127.0.0.1:8787/v2/universities
```

Settings, Docker, tests and how to add a route are in [worker/README.md](worker/README.md).

## What v2 does

[docs/api.md](docs/api.md) lists every endpoint.

- **Account:** sign-in by university email, terms, account deletion
- **Faculty:** list, search, details with an AI summary, likes and dislikes, suggesting a missing teacher
- **Reviews and replies:** write, edit, delete, upvote and downvote, with an AI check for abusive text
- **Bookmarks**, **reports**, **blocked users** and **app feedback**
- **Admin:** approve or reject suggested teachers

## OpenAPI v2 and Prism mock

[The OpenAPI v2 contract](openapi/v2.yaml) defines the v2 API for app developers.
Run the mock from the repository root with Bun installed. Prism serves synthetic examples without Firebase or a database.

```sh
bunx @stoplight/prism-cli@5.16.0 mock openapi/v2.yaml
```

Point a desktop or iOS Simulator client at `http://127.0.0.1:4010/v2`, or an Android Emulator at
`http://10.0.2.2:4010/v2` with the mock listening on the host interface (`-h 0.0.0.0`).
Send a dummy bearer token for protected routes. Prism checks request shape and returns static fixtures.
Votes, writes and pagination do not change mock state.

```sh
# Public endpoint
curl -i http://127.0.0.1:4010/v2/universities

# First page and end-of-list fixtures
PRISM_TOKEN=prism-demo
curl -i -H "Authorization: Bearer ${PRISM_TOKEN}" http://127.0.0.1:4010/v2/faculty
curl -i -H "Authorization: Bearer ${PRISM_TOKEN}" -H 'Prefer: example=lastPage' \
  'http://127.0.0.1:4010/v2/faculty?cursor=demo-next'

# Simulate an App Check rejection with a valid mock bearer header
curl -i -H "Authorization: Bearer ${PRISM_TOKEN}" -H 'Prefer: code=403, example=appCheckFailed' \
  http://127.0.0.1:4010/v2/me
```

Use `Prefer: code=429` to simulate throttling and inspect `Retry-After`.
For a duplicate review, send a valid `POST /v2/reviews` with `Prefer: code=409`.
Prism's own validation diagnostics can use a different shape. Select a documented error with
`Prefer` and a valid request to exercise the app's error decoder.

Run the same lint as CI from the repository root.

```sh
bunx @stoplight/spectral-cli@6.17.1 lint --ruleset openapi/.spectral.yaml --fail-severity warn openapi/v2.yaml
```

Update the OpenAPI contract before implementing v2 endpoint changes, include synthetic example
payloads for app and backend review, and list new endpoints in [docs/api.md](docs/api.md).

## Docs

| Page | About |
|---|---|
| [docs/api.md](docs/api.md) | Every v2 endpoint, its input and errors |
| [docs/v1.md](docs/v1.md) | The v1 API |
| [docs/moderation-model.md](docs/moderation-model.md) | The AI check of reviews and replies |
| [docs/ai-summaries.md](docs/ai-summaries.md) | AI summaries of a teacher's reviews |
| [docs/staging.md](docs/staging.md) | The staging server |
| [docs/production.md](docs/production.md) | The production server |
| [docs/cutover.md](docs/cutover.md) | Moving from v1 to v2 |
| [docs/ci.md](docs/ci.md) | Checks on every pull request |
| [CONTRIBUTING.md](CONTRIBUTING.md) | How to work on this repository |
