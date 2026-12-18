// Word lists for the profanity filter (worker/src/lib/profanity.ts), on top of
// obscenity's English dataset. Patterns use obscenity's syntax (`|` = word
// boundary, `[x]` = optional) and match text AFTER its transformers run:
// lower-cased, leetspeak resolved, and repeated letters collapsed (most letters
// to one; b, e, l, o, s, g keep up to two). So "kutta" is written `kuta`.

export type TermDefinition = {
  /** The word the patterns stand for. */
  word: string;
  patterns: readonly string[];
  /** Severe terms reject the text instead of masking it. */
  severe?: boolean;
};

/** A university's additions to the shared lists. */
export type TermAdditions = {
  terms?: readonly TermDefinition[];
  allowed?: readonly string[];
};

/**
 * obscenity English-dataset words whose match rejects the text: hateful slurs
 * and sexual violence. Everything else the dataset matches is masked.
 */
export const SEVERE_DATASET_WORDS: ReadonlySet<string> = new Set([
  "abeed",
  "abo",
  "africoon",
  "arabush",
  "boonga",
  "chingchong",
  "chink",
  "dyke",
  "fag",
  "kike",
  "nigger",
  "rape",
  "retard",
  "spastic",
  "tranny",
]);

/**
 * Clinical or neutral words removed from obscenity's dataset. Reviews of
 * medical, biology and law faculty (e.g. KIIT's medical school) use them
 * legitimately.
 */
export const NEUTRAL_DATASET_WORDS: ReadonlySet<string> = new Set([
  "anus",
  "bestiality",
  "ejaculate",
  "incest",
  "orgasm",
  "penis",
  "scat",
  "semen",
  "sex",
  "vagina",
]);

/**
 * Terms from the v1 English list (src/constants/profanity-dict-en.json) that
 * the dataset misses and that have no common innocent meaning. Ambiguous v1
 * entries (e.g. "boffin", "knob", "dike", "bbc", "feasting", "escort", "idiot",
 * "damn") are deliberately left out.
 */
export const ENGLISH_TERMS: readonly TermDefinition[] = [
  { word: "fuck", patterns: ["|fak|", "|phuck", "|phuk|"] },
  { word: "bitch", patterns: ["|biatch", "|btch|"] },
  { word: "cunt", patterns: ["|kunt|", "|kunts|", "|kuntz|"] },
  { word: "skank", patterns: ["|skank", "|skanck"] },
  { word: "bellend", patterns: ["|bellend"] },
  { word: "knobhead", patterns: ["|knobhead"] },
  { word: "twunt", patterns: ["|twunt"] },
  {
    word: "cock",
    patterns: [
      "|cockface",
      "|cockhead",
      "|cockmunch",
      "|cocknose",
      "|cockwomble",
    ],
  },
  { word: "cumbubble", patterns: ["|cumbubble"] },
  { word: "douchebag", patterns: ["|douchebag"] },
  { word: "fatass", patterns: ["|fatass"] },
  { word: "jizz", patterns: ["|jizbreath", "|jizcock", "|jizstain"] },
  { word: "nutsack", patterns: ["|nutsack", "|ballbag", "|ballsack"] },
  { word: "butthole", patterns: ["|buthole"] },
  { word: "asswipe", patterns: ["|asswipe", "wiseass|", "|jackass"] },
  { word: "tittywank", patterns: ["|titywank"] },
  { word: "todger", patterns: ["|todger"] },
  { word: "quim", patterns: ["|quim|"] },
  { word: "whore", patterns: ["|whoar"] },
  { word: "milf", patterns: ["|milf|"] },
  { word: "cunnilingus", patterns: ["|cunilingus", "|anilingus"] },
  { word: "ladyboy", patterns: ["|ladyboy"] },
  { word: "gook", patterns: ["|gook"], severe: true },
  { word: "wetback", patterns: ["|wetback"], severe: true },
  { word: "nigger", patterns: ["|nigr"], severe: true },
  { word: "shemale", patterns: ["|shemale"], severe: true },
  { word: "lesbo", patterns: ["|lesbo"], severe: true },
  {
    word: "carpet muncher",
    patterns: ["|carpetmuncher", "|carpet muncher"],
    severe: true,
  },
  { word: "rape", patterns: ["|raping"], severe: true },
];

/**
 * Romanized Hindi terms from the v1 Hindi list
 * (src/constants/profanity-dict-hi.json). v1 matched them anywhere inside a
 * word, which hit names and common words ("Gandhi", "Sundar", "grand",
 * "chutti", "jhatka"); here each is bounded. v1's `chot` ("injury") and
 * `chinar` (a tree and a name) are left out as too ambiguous.
 */
export const HINDI_TERMS: readonly TermDefinition[] = [
  {
    word: "chut",
    patterns: ["|chut|", "|chutiy", "|chutia", "|chootiy", "|chootia"],
  },
  { word: "lund", patterns: ["|lund|"] },
  { word: "loda", patterns: ["|loda|", "|lodu|", "|lauda|"] },
  { word: "bhosda", patterns: ["|bhosd", "|bhosad"] },
  {
    word: "chod",
    patterns: [
      "|madarchod",
      "|madarchot",
      "|behenchod",
      "|behenchot",
      "|bhenchod",
      "|bhenchot",
      "|bhanchod",
      "|chodu|",
    ],
  },
  { word: "chinal", patterns: ["|chinal|"] },
  { word: "muthal", patterns: ["|muthal"] },
  { word: "gand", patterns: ["|gand|", "|gandu"] },
  { word: "kutta", patterns: ["|kuta|", "|kute|", "|kutiya|"] },
  { word: "suar", patterns: ["|suar|", "|suwar|", "|soor|"] },
  { word: "jhat", patterns: ["|jhat|", "|jhatu|"] },
  { word: "randi", patterns: ["|randi|", "|randwa|"] },
  {
    word: "lavda",
    patterns: ["|lavda", "|lavde", "|lavdu", "|lawda", "|lawde"],
  },
  { word: "bur", patterns: ["|bur|"] },
];

/**
 * Words that contain a listed term but are innocent, such as names and place
 * names. A match fully inside one of these is ignored. Compared after
 * lower-casing.
 */
export const ALLOWED_TERMS: readonly string[] = [
  "shital",
  "cumming",
  "cum laude",
];

/**
 * Per-university additions, keyed by university slug. Filled in when a
 * university is onboarded with its own languages or local false positives.
 */
export const UNIVERSITY_TERMS: Readonly<Record<string, TermAdditions>> = {};
