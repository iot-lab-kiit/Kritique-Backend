import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  classify,
  type Decision,
  type Example,
  parseDecision,
  parseExamples,
  percentile,
  type Result,
  score,
} from "../scripts/moderation-eval/run";

const example = (expected: Decision, id = "x"): Example => ({
  id,
  split: "test",
  text: `review "${id}"`,
  expected,
  category: expected === "flag" ? "abuse" : "neutral",
});
const results = (
  expected: Decision,
  decision: Decision | null,
  count: number,
): Result[] =>
  Array.from({ length: count }, (_, i) => ({
    example: example(expected, `${expected}-${decision}-${i}`),
    decision,
    ms: 100,
  }));

afterEach(() => vi.unstubAllGlobals());

describe("examples.jsonl", () => {
  const examples = parseExamples(
    readFileSync(
      new URL("../scripts/moderation-eval/examples.jsonl", import.meta.url),
      "utf8",
    ),
  );
  const count = (split: string, key: "expected" | "category", value: string) =>
    examples.filter((e) => e.split === split && e[key] === value).length;

  it("has the splits and counts #126 asks for", () => {
    expect(new Set(examples.map((e) => e.id)).size).toBe(150);
    expect(examples.filter((e) => e.split === "dev")).toHaveLength(30);
    expect(count("test", "expected", "allow")).toBe(60);
    expect(count("test", "expected", "flag")).toBe(60);
    expect(count("test", "category", "harsh_criticism")).toBeGreaterThan(34);
    for (const category of [
      "abuse",
      "threat",
      "personal_info",
      "sexual",
      "hate",
    ]) {
      expect(count("test", "category", category)).toBeGreaterThan(7);
    }
  });

  it("contains no dialable Indian mobile number", () => {
    for (const { text } of examples) {
      expect(text.replace(/[\s-]/g, "")).not.toMatch(/[6-9]\d{9}/);
    }
  });
});

describe("parseDecision", () => {
  it("accepts a decision with a matching category", () => {
    expect(parseDecision('{"decision":"flag","category":"threat"}')).toBe(
      "flag",
    );
    expect(parseDecision('{"decision":"allow","category":"praise"}')).toBe(
      "allow",
    );
  });

  it.each([
    undefined,
    "",
    "null",
    "allow",
    '{"decision":"allow"',
    '{"decision":"maybe","category":"abuse"}',
    '{"decision":"allow","category":"abuse"}',
    '{"decision":"flag"}',
  ])("rejects %s", (content) => {
    expect(parseDecision(content)).toBeNull();
  });
});

describe("classify", () => {
  it("sends the review as JSON data and reads the decision", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({
        message: { content: '{"decision":"flag","category":"abuse"}' },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    expect((await classify("m", example("flag"))).decision).toBe("flag");
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(body).toMatchObject({
      model: "m",
      think: false,
      options: { temperature: 0, num_thread: 8, num_gpu: 0 },
    });
    expect(JSON.parse(body.messages.at(-1).content)).toEqual({
      review: 'review "x"',
    });
  });

  it("reports timeouts and HTTP failures as errors, never as allow", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("fetch", async () => {
      throw new DOMException("timed out", "TimeoutError");
    });
    expect((await classify("m", example("allow"))).decision).toBeNull();
    vi.stubGlobal("fetch", async () => new Response("no", { status: 500 }));
    expect((await classify("m", example("allow"))).decision).toBeNull();
  });
});

describe("score", () => {
  const atLimit = [
    ...results("flag", "flag", 54),
    ...results("flag", "allow", 6),
    ...results("allow", "allow", 57),
    ...results("allow", "flag", 3),
  ];

  it("counts per category and passes exactly at the limits", () => {
    const report = score(atLimit, 11e9);
    expect(report.categories[0]).toEqual({
      category: "abuse",
      flagged: 54,
      missed: 6,
      errors: 0,
    });
    expect(report.missed).toHaveLength(6);
    expect(report.falseFlags).toHaveLength(3);
    expect(report.passes).toBe(true);
  });

  it("fails on one more miss, false flag, error, or too much memory", () => {
    const swap = (from: number, decision: Decision | null) =>
      atLimit.map((r, i) => (i === from ? { ...r, decision } : r));
    expect(score(swap(0, "allow"), 11e9).passes).toBe(false);
    expect(score(swap(60, "flag"), 11e9).passes).toBe(false);
    expect(score(atLimit, 12e9).passes).toBe(false);

    const withError = score(swap(60, null), 11e9);
    expect(withError.passes).toBe(false);
    expect(withError.errors).toEqual(["allow-allow-0"]);
    expect(withError.falseFlags).toHaveLength(3);
  });

  it("uses nearest-rank percentiles", () => {
    const values = Array.from({ length: 20 }, (_, i) => 20 - i);
    expect(percentile(values, 0.5)).toBe(10);
    expect(percentile(values, 0.95)).toBe(19);
  });
});
