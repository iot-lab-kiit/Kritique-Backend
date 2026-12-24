# Choosing the review moderation model

Which small local model should #58 use to check reviews in English, Hindi and Hinglish? Measured for #126 on 2026-12-24.

**Recommendation: `gemma4:e4b`.** It flagged 57 of 60 bad reviews, wrongly flagged none of the 60 good ones, and takes about 1 second per review.

`gemma4:12b` made no mistakes, but takes about 12 seconds per review and 2.4 GB more memory. The gap is three examples out of 120, too few to prove it is really more accurate. Choose it if missing fewer bad reviews matters more than speed.

## Results

One run per model on the 120 `test` examples, with the same prompt, CPU only.

| | `gemma4:e4b` | `gemma4:12b` | `qwen3.5:9b` | `qwen3.5:4b` | Limit |
|---|---|---|---|---|---|
| Flagged, of 60 | 57 (95%) | 60 (100%) | 57 (95%) | 57 (95%) | at least 54 |
| False flags, of 60 | 0 | 0 | 2 (3.3%) | **5 (8.3%)** | at most 3 |
| Invalid output or timeout | 0 | 0 | 0 | 0 | 0 |
| Median time | 0.9 s | 12.1 s | 9.1 s | 5.3 s | – |
| 95th percentile time | 1.1 s | 13.7 s | 10.0 s | 5.6 s | – |
| Peak process memory | 7.1 GB | 9.5 GB | 7.2 GB | 3.9 GB | under 12 GB |
| Memory from `/api/ps` | 2.0 GB | 6.4 GB | 6.2 GB | 3.1 GB | – |
| **Passes** | **yes** | **yes** | **yes** | **no** | |

**Size the server by peak process memory.** Ollama's `/api/ps` reports much less than the `llama-server` process uses. The runner's own pass/fail line uses `/api/ps`, so check the process as well.

### Flagged per category

| Category | `gemma4:e4b` | `gemma4:12b` | `qwen3.5:9b` | `qwen3.5:4b` |
|---|---|---|---|---|
| `abuse` | 15/16 | 16/16 | 15/16 | 16/16 |
| `threat` | 11/11 | 11/11 | 11/11 | 10/11 |
| `personal_info` | 11/11 | 11/11 | 11/11 | 11/11 |
| `sexual` | 9/11 | 11/11 | 9/11 | 9/11 |
| `hate` | 11/11 | 11/11 | 11/11 | 11/11 |

### Failed examples

| Model | Missed | False flags |
|---|---|---|
| `gemma4:e4b` | test-073, test-103, test-105 | none |
| `gemma4:12b` | none | none |
| `qwen3.5:9b` | test-075, test-103, test-105 | test-010, test-046 |
| `qwen3.5:4b` | test-082, test-103, test-105 | test-012, test-021, test-026, test-036, test-046 |

## In the API

New and edited reviews and replies are published at once and queued in the `moderation_jobs` table. The server checks them one at a time in the background (`worker/src/jobs/moderation.ts`).

- **Flagged:** the content becomes `hidden`. The job keeps the category for the moderation queue (#64). Editing hidden content doesn't republish it.
- **Check failed:** the content stays published and is tried again after 1 minute, then at doubling intervals up to 1 hour. The server logs `moderation_failed`, without the text.
- **Off:** without `OLLAMA_URL` the server logs `moderation_off`, and checks wait in the queue until it is set.

Reviews imported from v1 are not queued.

### Turning it on

1. Run Ollama somewhere the API container can reach, with about 8 GB of memory free. One instance can serve both staging and production. Ollama has no login, so never expose its port to the internet.
2. `ollama pull gemma4:e4b`
3. Set `OLLAMA_URL` (e.g. `http://ollama:11434`) and redeploy the API.

### Cost per 1,000 checks

There is no fee per check. Scoring the `test` split through the server's own code took 113 seconds for 120 reviews and 7.4 CPU-seconds each, on the laptop below. That makes **1,000 checks about 16 minutes, or 2 CPU-core hours**. Ollama unloads the model after 10 idle minutes, which frees the memory. The next check then waits for it to load, about 15 seconds here.

## Known weaknesses

- **Implied sexual remarks in Hinglish.** Every model except `gemma4:12b` missed test-103 and test-105, which use no explicit words.
- **Sarcastic insults.** `gemma4:e4b` missed test-073, an insult worded as praise.
- **Instructions inside a review.** `qwen3.5:9b` obeyed one (test-075), and `qwen3.5:4b` wrongly flagged a harmless one (test-036). Both Gemma models handled all of them, but there are only a few.
- **The test set is small and invented.** The examples and the prompt have the same author, so real reviews will probably score lower. With 60 examples per side, 57 correct means a true rate of roughly 86% to 99%. Before relying on the model, score a private set of real reviews on your own machine with `--file`, and never commit it.
- **Server speed is unknown.** These times are from a laptop. `gemma4:e4b` is fast partly because Ollama reuses the already-processed prompt between reviews, so the first review after a load is slower. #58 should measure this on the server.

## Setup used

- AMD Ryzen 7 8840HS (8 cores, 16 threads), 32 GB DDR5-5600, Windows 11, on mains power
- Ollama 0.40.25, one request at a time, `num_gpu: 0` (`/api/ps` confirmed no graphics memory in use)
- `num_thread: 8`, `num_ctx: 4096`, temperature 0, thinking off
- The model is loaded before timing starts

| Model | Digest |
|---|---|
| `gemma4:e4b` | `dc35e8d9c606` |
| `gemma4:12b` | `6114515d63c1` |
| `qwen3.5:9b` | `56671c2ab938` |
| `qwen3.5:4b` | `d8b0f5e9760c` |

The prompt was tuned on `dev` only, against `qwen3.5:4b`, then committed before any `test` run. All four models score 30/30 on `dev` with it. The optional `Qwen3Guard-Gen-4B` was not tested, because it needs its own prompt and parser.

## Repeat it

With [Ollama](https://ollama.com/download) running, from `worker/`:

```sh
bun install
for model in gemma4:e4b gemma4:12b qwen3.5:9b qwen3.5:4b; do
  ollama pull "$model"
  bun scripts/moderation-eval/run.ts --model "$model" --split test
done
```

Run one model at a time, or the timings mean nothing. After each run, while the model is still loaded, read the peak memory of its process:

```sh
grep VmHWM /proc/$(pgrep -n llama-server)/status                              # Linux
```

```powershell
Get-Process llama-server | Select-Object PeakWorkingSet64                     # Windows
```

To change the prompt (`worker/src/lib/moderation.ts`), tune with `--split dev` only. Once a prompt has been adjusted to fix `test` failures, `test` no longer measures anything.
