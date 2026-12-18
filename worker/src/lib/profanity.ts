import {
  asteriskCensorStrategy,
  DataSet,
  englishDataset,
  englishRecommendedTransformers,
  keepStartCensorStrategy,
  type MatchPayload,
  parseRawPattern,
  RegExpMatcher,
  TextCensor,
} from "obscenity";
import {
  ALLOWED_TERMS,
  ENGLISH_TERMS,
  HINDI_TERMS,
  NEUTRAL_DATASET_WORDS,
  SEVERE_DATASET_WORDS,
  type TermAdditions,
  type TermDefinition,
  UNIVERSITY_TERMS,
} from "../constants/profanity-terms";

/**
 * Outcome of checking user text (reviews, replies, faculty suggestions):
 * - `allow`: nothing matched; serve the text as is.
 * - `mask`: store the original, serve `masked` (matched words keep their first
 *   letter).
 * - `reject`: a severe term (hateful slur or sexual violence) matched; respond
 *   `422 CONTENT_REJECTED` and store nothing.
 */
export type TextCheck =
  | { action: "allow" }
  | { action: "mask"; masked: string }
  | { action: "reject" };

type Metadata = { originalWord: string; severe?: boolean };

const censor = new TextCensor().setStrategy(
  keepStartCensorStrategy(asteriskCensorStrategy()),
);

// Three or more single characters separated by spaces or punctuation, such as
// "f u c k" or "r.a.p.e". obscenity doesn't skip separators (doing so globally
// joins innocent words), so these runs are joined and checked on their own.
const SPACED_RUN =
  /(?<![\p{L}\p{N}])[\p{L}\p{N}@$!](?:[\s._*-]+[\p{L}\p{N}@$!]){2,}(?![\p{L}\p{N}])/gu;
const SEPARATOR = /[\s._*-]+/g;
const RUN_CHARACTER = /[\p{L}\p{N}@$!]/gu;

function addTerms(
  dataset: DataSet<Metadata>,
  terms: readonly TermDefinition[],
) {
  for (const term of terms) {
    dataset.addPhrase((phrase) => {
      phrase.setMetadata({ originalWord: term.word, severe: term.severe });
      for (const raw of term.patterns) phrase.addPattern(parseRawPattern(raw));
      return phrase;
    });
  }
}

/** Hides a spaced run's characters after the first; keeps its length. */
function maskRun(run: string): string {
  let seenFirst = false;
  return run.replace(RUN_CHARACTER, (character) => {
    if (seenFirst) return "*";
    seenFirst = true;
    return character;
  });
}

/** Builds a checker for the shared lists plus `additions`. Expensive; reuse. */
export function createTextChecker(
  additions: TermAdditions = {},
): (text: string) => TextCheck {
  const dataset = new DataSet<Metadata>();
  // The English dataset's phrases carry only `originalWord`; their severity
  // comes from SEVERE_DATASET_WORDS.
  dataset.addAll(englishDataset as DataSet<Metadata>);
  dataset.removePhrasesIf((phrase) =>
    NEUTRAL_DATASET_WORDS.has(phrase.metadata?.originalWord ?? ""),
  );
  addTerms(dataset, ENGLISH_TERMS);
  addTerms(dataset, HINDI_TERMS);
  addTerms(dataset, additions.terms ?? []);

  const built = dataset.build();
  const matcher = new RegExpMatcher({
    ...built,
    whitelistedTerms: [
      ...(built.whitelistedTerms ?? []),
      ...ALLOWED_TERMS,
      ...(additions.allowed ?? []),
    ],
    ...englishRecommendedTransformers,
  });

  const hasSevere = (matches: MatchPayload[]) =>
    matches.some((match) => {
      const metadata =
        dataset.getPayloadWithPhraseMetadata(match).phraseMetadata;
      if (!metadata) return false;
      return (
        metadata.severe === true ||
        SEVERE_DATASET_WORDS.has(metadata.originalWord)
      );
    });

  return (text) => {
    const matches = matcher.getAllMatches(text, true);
    if (hasSevere(matches)) return { action: "reject" };

    const runs: { start: number; end: number }[] = [];
    for (const run of text.matchAll(SPACED_RUN)) {
      const joined = matcher.getAllMatches(run[0].replace(SEPARATOR, ""), true);
      if (joined.length === 0) continue;
      if (hasSevere(joined)) return { action: "reject" };
      runs.push({ start: run.index, end: run.index + run[0].length });
    }
    if (matches.length === 0 && runs.length === 0) return { action: "allow" };

    // Mask runs first: that keeps the text's length, so the matcher's offsets
    // into the original text stay valid for the censor (which may shorten what
    // it replaces).
    let masked = text;
    for (const { start, end } of runs) {
      masked =
        masked.slice(0, start) +
        maskRun(masked.slice(start, end)) +
        masked.slice(end);
    }
    if (matches.length > 0) masked = censor.applyTo(masked, matches);
    return { action: "mask", masked };
  };
}

// One compiled checker per university per isolate.
const checkers = new Map<string, (text: string) => TextCheck>();

/** Checks text against the shared lists plus the university's additions. */
export function checkText(text: string, universitySlug = ""): TextCheck {
  let checker = checkers.get(universitySlug);
  if (!checker) {
    checker = createTextChecker(
      Object.hasOwn(UNIVERSITY_TERMS, universitySlug)
        ? UNIVERSITY_TERMS[universitySlug]
        : undefined,
    );
    checkers.set(universitySlug, checker);
  }
  return checker(text);
}
