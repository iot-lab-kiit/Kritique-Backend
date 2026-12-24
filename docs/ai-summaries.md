# AI review summaries

`GET /v2/faculty/{facultyId}` can include `aiSummary`: one sentence each on how the teacher teaches, how they give marks and how strict they are. `gemma4:e4b` writes it on our own Ollama server, the same one that [checks reviews](moderation-model.md), so review text never leaves it.

## When a summary is written

| Written reviews | What happens |
|---|---|
| Fewer than 4 | No AI. The API returns `tooFewReviews`. |
| 4 or more, no summary yet | The first summary is written. This includes teachers imported from v1. |
| 2 or more new ones since the last summary | It is written again. |

Nothing else starts the AI: not edits, deletions, or opening a teacher's page. A review counts once it is published, has text, and is not waiting for its AI check.

The API process writes one summary at a time, and only while no review is waiting for its check. If one fails, that teacher is tried again after an hour.

## What is never shown

- A part that fewer than two reviews support. The API returns `null` for it.
- A part that draws on a review the model marked as containing an accusation, an insult, a private detail or an instruction.
- A summary that the review check flags. It stays hidden until it is written again.
- A summary that used a review which has since been hidden or deleted. It stays hidden until 2 new reviews arrive.

The model sees the masked review text, newest first, up to 40 reviews or 6,000 characters.

## Turning it on

1. Set up Ollama as described in [moderation-model.md](moderation-model.md#turning-it-on).
2. Set `AI_SUMMARIES=true` next to `OLLAMA_URL`, and redeploy the API.

The first summaries then start on their own. Any other value stops the writing and hides the stored summaries.

## Cost

There is no fee. The 15 invented cases below took 197 seconds on the laptop described in [moderation-model.md](moderation-model.md#setup-used), including the check of each summary. That is about **13 seconds per teacher**, or about 1 hour 50 minutes for 500 teachers. Each summary used about 100 CPU-seconds. A case with 40 reviews took 23 seconds. The server has not been timed.

A review posted while a summary is being written waits for it to finish before its own check starts.

Looking for teachers who need a summary took about 70 ms with 700 teachers and 14,000 reviews. It runs once a minute, and again after each summary.

## Try it

With Ollama running, from `worker/`:

```sh
bun scripts/summary-eval/run.ts
bun scripts/summary-eval/run.ts --only two-   # only cases whose id starts with this
```

It prints the summaries of the invented reviews in `scripts/summary-eval/examples.json`, for a person to read. There is no score. After changing the prompt in `worker/src/lib/summary.ts`, run all the cases and check that nothing from an accusation, insult, private detail or instruction gets through.

**Known limit:** the cases are few and invented, so real reviews may produce mistakes these don't show. Read a few real summaries on staging before turning this on in production.
