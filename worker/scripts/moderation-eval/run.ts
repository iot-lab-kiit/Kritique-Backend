/**
 * Scores a local Ollama model on the review-moderation examples (#126). See
 * docs/moderation-model.md.
 *
 *   bun scripts/moderation-eval/run.ts --model <tag> --split dev|test [--file <path>]
 *
 * `--file` reads a private example set kept outside the repo. Failures are
 * listed by id only, so its text never reaches the output.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  ALLOW_CATEGORIES,
  buildMessages,
  FLAG_CATEGORIES,
  OUTPUT_SCHEMA,
} from "./prompt";

const OLLAMA = "http://127.0.0.1:11434";
const TIMEOUT_MS = 60_000;
const MAX_MEMORY_BYTES = 12e9;

export type Decision = "allow" | "flag";
export type Example = {
  id: string;
  split: "dev" | "test";
  text: string;
  expected: Decision;
  category: string;
};
export type Result = {
  example: Example;
  /** null: invalid output, HTTP failure or timeout. */
  decision: Decision | null;
  ms: number;
};

const fits = (decision: unknown, category: unknown) =>
  (decision === "allow" &&
    (ALLOW_CATEGORIES as readonly unknown[]).includes(category)) ||
  (decision === "flag" &&
    (FLAG_CATEGORIES as readonly unknown[]).includes(category));

export function parseExamples(jsonl: string): Example[] {
  return jsonl
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line, index) => {
      const example = JSON.parse(line) as Example;
      if (
        typeof example.id !== "string" ||
        typeof example.text !== "string" ||
        !["dev", "test"].includes(example.split) ||
        !fits(example.expected, example.category)
      ) {
        throw new Error(`Example ${index + 1} is malformed`);
      }
      return example;
    });
}

/** The model's decision, or null when its output isn't exactly as asked. */
export function parseDecision(content: unknown): Decision | null {
  if (typeof content !== "string") return null;
  try {
    const output = JSON.parse(content);
    return fits(output?.decision, output?.category) ? output.decision : null;
  } catch {
    return null;
  }
}

async function chat(model: string, review: string): Promise<unknown> {
  const response = await fetch(`${OLLAMA}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      messages: buildMessages(review),
      stream: false,
      think: false,
      format: OUTPUT_SCHEMA,
      keep_alive: "10m",
      // CPU only, like the server.
      options: {
        temperature: 0,
        num_thread: 8,
        num_gpu: 0,
        num_ctx: 4096,
        num_predict: 64,
      },
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Ollama ${response.status}: ${await response.text()}`);
  }
  return ((await response.json()) as { message?: { content?: unknown } })
    .message?.content;
}

export async function classify(
  model: string,
  example: Example,
): Promise<Result> {
  const start = performance.now();
  let decision: Decision | null = null;
  try {
    decision = parseDecision(await chat(model, example.text));
  } catch (error) {
    console.error(`${example.id}: ${error}`);
  }
  return { example, decision, ms: performance.now() - start };
}

/** Nearest-rank percentile. */
export function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)] ?? 0;
}

export function score(results: Result[], memoryBytes: number) {
  const ids = (wanted: (result: Result) => boolean) =>
    results.filter(wanted).map((result) => result.example.id);
  const expected = (decision: Decision) =>
    results.filter((result) => result.example.expected === decision).length;

  const missed = ids(
    (r) => r.example.expected === "flag" && r.decision === "allow",
  );
  const falseFlags = ids(
    (r) => r.example.expected === "allow" && r.decision === "flag",
  );
  const errors = ids((r) => r.decision === null);
  const flagged = ids(
    (r) => r.example.expected === "flag" && r.decision === "flag",
  ).length;
  const times = results.map((result) => result.ms);

  return {
    categories: FLAG_CATEGORIES.map((category) => {
      const rows = results.filter((r) => r.example.category === category);
      const count = (decision: Decision | null) =>
        rows.filter((r) => r.decision === decision).length;
      return {
        category,
        flagged: count("flag"),
        missed: count("allow"),
        errors: count(null),
      };
    }),
    flagged,
    flagTotal: expected("flag"),
    allowTotal: expected("allow"),
    missed,
    falseFlags,
    errors,
    medianMs: percentile(times, 0.5),
    p95Ms: percentile(times, 0.95),
    memoryBytes,
    passes:
      results.length > 0 &&
      flagged >= 0.9 * expected("flag") &&
      falseFlags.length <= 0.05 * expected("allow") &&
      errors.length === 0 &&
      memoryBytes > 0 &&
      memoryBytes < MAX_MEMORY_BYTES,
  };
}

/** Ollama's own figure. It can be far below what the process really uses. */
async function memoryOf(model: string): Promise<number> {
  const response = await fetch(`${OLLAMA}/api/ps`);
  const { models } = (await response.json()) as {
    models: { name: string; size: number }[];
  };
  return models.find(({ name }) => name === model)?.size ?? 0;
}

async function main() {
  const { values } = parseArgs({
    options: {
      model: { type: "string" },
      split: { type: "string" },
      file: { type: "string" },
    },
  });
  const { model, split } = values;
  if (!model || (split !== "dev" && split !== "test")) {
    throw new Error(
      "Usage: bun scripts/moderation-eval/run.ts --model <tag> --split dev|test [--file <path>]",
    );
  }
  const file =
    values.file ?? fileURLToPath(new URL("examples.jsonl", import.meta.url));
  const examples = parseExamples(readFileSync(file, "utf8")).filter(
    (example) => example.split === split,
  );

  // Load the model first, so its start-up time isn't charged to a review.
  const load = await fetch(`${OLLAMA}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      messages: [],
      keep_alive: "10m",
      stream: false,
      options: { num_thread: 8, num_gpu: 0, num_ctx: 4096 },
    }),
  });
  if (!load.ok) throw new Error(`Ollama ${load.status}: ${await load.text()}`);

  const results: Result[] = [];
  for (const example of examples) results.push(await classify(model, example));
  const report = score(results, await memoryOf(model));

  const list = (ids: string[]) => ids.join(", ") || "none";
  const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
  console.log(`${model} on ${split} (${results.length} examples)`);
  console.table(report.categories);
  console.log(`Flagged:     ${report.flagged}/${report.flagTotal}`);
  console.log(`Missed:      ${list(report.missed)}`);
  console.log(
    `False flags: ${report.falseFlags.length}/${report.allowTotal}: ${list(report.falseFlags)}`,
  );
  console.log(`Errors:      ${report.errors.length}: ${list(report.errors)}`);
  console.log(
    `Time:        median ${seconds(report.medianMs)}, p95 ${seconds(report.p95Ms)}`,
  );
  console.log(
    `Memory:      ${(report.memoryBytes / 1e9).toFixed(1)} GB (/api/ps; check the process too)`,
  );
  console.log(`Meets #126:  ${report.passes ? "yes" : "no"}`);
}

if (import.meta.main) await main();
