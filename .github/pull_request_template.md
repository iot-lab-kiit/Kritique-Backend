## What and why

<!-- One issue per PR. Keep it to the files the issue lists under "Touches". -->

Closes #

## How I tested it

<!-- Requests you ran, tests you added. -->

## Definition of done

- [ ] Branch is `type/<issue#>-slug` and the title is a conventional commit (`feat: ...`, `fix: ...`)
- [ ] `bun run typecheck && bun test` pass and `bunx biome check --write` is clean for touched files
- [ ] New behaviour has a test; no test was weakened or deleted to go green
- [ ] API changes are reflected in the OpenAPI spec in this same PR
- [ ] No secrets or `.env` committed
- [ ] No AI attribution in any commit or in this description
