# CI gates

Two required checks, both aggregator jobs: `ci-ok` (`.github/workflows/ci.yml`) and `hygiene-ok` (`.github/workflows/pr-hygiene.yml`). Skipped jobs count as passing; failed or cancelled ones fail the check.

## `ci-ok`

| Job | Blocks? | What it checks |
|---|---|---|
| `changes` | – | Path filter. Docs-only PRs skip the code jobs. |
| `lint` | yes | `biome ci` (lint + format) on every file changed vs the base branch. |
| `typecheck` | yes | `tsc --noEmit` over `src/`, `test/` and the root `.ts` files. |
| `test` | yes | `bun test --coverage`. Tests run without network or DB (`test/preload.ts` supplies a throwaway Firebase key). |
| `docker` | yes | `docker build` must succeed, the image must boot against a throwaway MongoDB (`GET /` → 200 and still running a few seconds later), and Trivy fails the job on any fixable CRITICAL/HIGH finding in the image (OS or npm packages). Findings are listed in the job summary. |
| `audit` | yes | `bun audit --audit-level=high` must find no high or critical advisory in the installed tree. Summarized in the job summary. |
| `secrets` | yes | gitleaks (pinned, SHA-256 verified) over the commits the PR or push adds. |
| `dependency-review` | yes | Fails a PR that adds a dependency with a known high or critical vulnerability. |
| `worker` | yes | v2 API in `worker/`: `biome ci`, `tsc --noEmit` and `vitest run` (Node, one temporary SQLite database per test file). Runs when `worker/` changes. |
| `worker-docker` | yes | Builds `worker/Dockerfile`, boots it on an empty volume (`/healthz` → 200, `/v2/universities` lists the seeded KIIT row), restarts it to prove migrations rerun cleanly, backs up and restores the database with `deploy/backup`, and runs Trivy as for `docker`. Runs when `worker/` changes. |

`audit` catches advisories published after a dependency was added; `dependency-review` catches vulnerable dependencies when a PR adds them. Both Dockerfiles run `apt-get upgrade` on their base image (`oven/bun:1` for v1, `node:26-slim` for v2) so Debian security fixes the upstream image hasn't picked up yet don't fail Trivy. If a new advisory has no fix yet, Trivy ignores it (`--ignore-unfixed`); a fixable one must be upgraded before merging.

## `hygiene-ok`

| Job | What it checks |
|---|---|
| `pr-title` | Conventional commit title. |
| `pr-links` | Branch `type/<issue#>-slug` and body `Closes #N`. A maintainer can add the `no-issue` label for repo chores. Dependabot is exempt. |
| `no-ai-coauthor` | No AI co-author trailers or "generated with" lines in commits or the PR body. |

`codeql.yml` (javascript-typescript, security-and-quality) runs on PRs that touch `.ts` files, on `main` and weekly.

## Admin setup (requires repo admin)

```bash
REPO=iot-lab-kiit/Kritique-Backend

gh label create no-issue -R $REPO --color cfd3d7 --description "Repo chore with no tracking issue" --force

gh api -X PUT repos/$REPO/environments/staging
gh api -X PUT repos/$REPO/environments/production --input - <<'JSON'
{ "reviewers": [{ "type": "User", "id": 76417029 }] }
JSON

gh api -X POST repos/$REPO/rulesets --input - <<'JSON'
{
  "name": "main",
  "target": "branch",
  "enforcement": "active",
  "conditions": { "ref_name": { "include": ["~DEFAULT_BRANCH"], "exclude": [] } },
  "rules": [
    { "type": "deletion" },
    { "type": "non_fast_forward" },
    { "type": "pull_request", "parameters": {
        "required_approving_review_count": 1,
        "dismiss_stale_reviews_on_push": true,
        "require_code_owner_review": true,
        "require_last_push_approval": false,
        "required_review_thread_resolution": true,
        "allowed_merge_methods": ["squash"]
    } },
    { "type": "required_status_checks", "parameters": {
        "strict_required_status_checks_policy": true,
        "required_status_checks": [ { "context": "ci-ok" }, { "context": "hygiene-ok" } ]
    } }
  ]
}
JSON

gh api -X PATCH repos/$REPO -F allow_merge_commit=false -F allow_rebase_merge=false \
  -F allow_squash_merge=true -f squash_merge_commit_title=PR_TITLE \
  -f squash_merge_commit_message=PR_BODY -F delete_branch_on_merge=true
```

CD secrets (later, BC1): `TS_OAUTH_CLIENT_ID` and `TS_OAUTH_SECRET` (Tailscale), `DEPLOY_SSH_KEY` and `DEPLOY_HOST` (forced-command deploy user). Images go to GHCR with `GITHUB_TOKEN`.
