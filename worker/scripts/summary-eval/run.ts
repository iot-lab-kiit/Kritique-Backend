/**
 * Prints AI summaries of invented reviews for a person to judge (#69).
 *
 *   bun scripts/summary-eval/run.ts [--model <tag>] [--only <id prefix>]
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { ollamaModerator } from "../../src/lib/moderation";
import { ollamaSummarizer, SUMMARY_PARTS } from "../../src/lib/summary";

const { values } = parseArgs({
  options: { model: { type: "string" }, only: { type: "string" } },
});
const examples = JSON.parse(
  readFileSync(new URL("examples.json", import.meta.url), "utf8"),
) as { id: string; reviews: string[] }[];

const url = "http://127.0.0.1:11434";
const summarize = ollamaSummarizer(url, values);
const moderate = ollamaModerator(url);

for (const { id, reviews } of examples) {
  if (!id.startsWith(values.only ?? "")) continue;
  const start = performance.now();
  const summary = await summarize(reviews);
  const seconds = ((performance.now() - start) / 1000).toFixed(1);
  console.log(`\n## ${id} (${reviews.length} reviews, ${seconds} s)`);
  for (const part of SUMMARY_PARTS) console.log(`${part}: ${summary[part]}`);
  const shown = Object.values(summary).filter(Boolean).join(" ");
  if (shown) console.log(`check: ${(await moderate(shown)).decision}`);
}
