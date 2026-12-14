# Contributing to Kritique-Backend

Several people work on this repo at once. These rules keep them from building the same thing or editing the same files in parallel. CI enforces most of them. Every gate is listed in [docs/ci.md](docs/ci.md).

## 1. Pick an issue

- Filter [open issues](https://github.com/iot-lab-kiit/Kritique-Backend/issues) by **`status:ready`**. Avoid `status:blocked`.
- Labels:
  - **`area:*`**: `api`, `db`, `infra`, `security`, `moderation`, `admin`, `data`.
  - **`P0`/`P1`/`P2`**: priority.
  - **`size:S`/`M`/`L`**: effort.
- **Claim it:** assign yourself and comment "taking this". Unassign yourself if you stop.
- Stay inside the issue's **Touches** list. Ask on the issue before editing other files.
- **API contract first:** any endpoint change updates the OpenAPI spec in the same PR. App devs build against that spec.

## 2. Branch, commit, PR

We work trunk-based: short-lived branches off `main`, merged back by squash.

```bash
git switch main && git pull
git switch -c feat/42-short-slug         # type/<issue#>-slug
git config core.hooksPath .githooks      # once per clone: local no-AI-attribution check
```

- **PR title:** a conventional commit (`feat: add review votes endpoint`). Lowercase subject, no trailing period.
- **PR description:** must include `Closes #42`.
- **Commits:** no AI co-author trailers or "generated with" lines.
- **Scope:** one issue per PR. Keep it small.

## 3. Run the gates locally

[Bun](https://bun.sh) version as in `.bun-version`.

```bash
bun install
bun run typecheck
bun test
bunx biome check --write <files you touched>
```

Biome lints and formats **every file your PR touches**, in full. Legacy files weren't reformatted wholesale, so touching one means cleaning it.

## 4. Review and merge

- `ci-ok` and `hygiene-ok` must be green, with one approval. Merges are squash only.
- Merging to `main` will deploy to staging once CD lands. Keep `main` deployable.
- Never commit `.env`, service-account JSON or tokens. gitleaks scans every commit.
