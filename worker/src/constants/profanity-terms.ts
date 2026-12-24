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
 *
 * Also left out, because each has a common innocent meaning: `chod` alone
 * (often "chhod", to leave), `bc` ("because"), `sala` (brother-in-law),
 * `lode`/`lodi`, `chuda`, `haram` and the names `Kamini` and `Soor`. Where one
 * of them is part of an abusive phrase, the phrase is listed instead.
 */
export const HINDI_TERMS: readonly TermDefinition[] = [
  {
    word: "chut",
    patterns: [
      "|chut|",
      "|choot|",
      "|chuth|",
      "|chutiy",
      "|chutia",
      "|chutyi",
      "|chuthiy",
      "|chootiy",
      "|chootia",
    ],
  },
  { word: "lund", patterns: ["|lund|"] },
  {
    word: "loda",
    patterns: [
      "|loda|",
      "|lodu|",
      "|lauda|",
      "|laude|",
      "|laudi|",
      "|bhen k? lod",
      "|behen k? lod",
    ],
  },
  { word: "bhosda", patterns: ["|bhosd", "|bhosad", "|bsdk", "|bhsdk"] },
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
      "|behanchod",
      "|benchod",
      "|betichod",
      "|madharchod",
      "|madhrchod",
      "|maderchod",
      "|madrachod",
      "|madrchod",
      "|madarchd",
      "|motherchod",
      "|kutachod",
      "|madar chod",
      "|madhar chod",
      "|mother chod",
      "|behen chod",
      "|bhen chod",
      "|beti chod",
      "|ma chod",
      "|ma chud",
      "|chodu|",
      "|chud|",
      "|mc|",
      "|mkc|",
      "|tmkc|",
      "|mkb|",
    ],
  },
  {
    word: "bakchod",
    patterns: ["|bakchod", "|backchod", "|bckchod", "|bkchod", "|bhackchod"],
  },
  { word: "bakland", patterns: ["|bkl|"] },
  {
    word: "bhadwa",
    patterns: [
      "|bhadwa|",
      "|bhadwe|",
      "|bhadwi|",
      "|bhadwo|",
      "|bhadva|",
      "|bhadve|",
      "|bhadvi|",
      "|bhadvo|",
    ],
  },
  { word: "dalla", patterns: ["|dalla|"] },
  {
    word: "harami",
    patterns: ["|harami", "|haramkhor", "|haram khor", "|haramzad"],
  },
  { word: "hijda", patterns: ["|hijda|", "|hijde|"] },
  { word: "kamina", patterns: ["|kamina|", "|kamine|"] },
  { word: "tatti", patterns: ["|tati|"] },
  { word: "chinal", patterns: ["|chinal|"] },
  { word: "muthal", patterns: ["|muthal"] },
  { word: "gand", patterns: ["|gand|", "|gandu", "|gandmar", "|gandmasti"] },
  {
    word: "kutta",
    patterns: ["|kuta|", "|kute|", "|kuti|", "|kuto|", "|kutiya|"],
  },
  { word: "suar", patterns: ["|suar|", "|suwar|"] },
  { word: "jhat", patterns: ["|jhat|", "|jhatu|", "|jhant|", "|jhantu|"] },
  {
    word: "randi",
    patterns: ["|randi|", "|randiwala|", "|randwa|", "|randwe|", "|rand|"],
  },
  {
    word: "lavda",
    patterns: [
      "|lavda",
      "|lavde",
      "|lavdu",
      "|lavdi|",
      "|lawda",
      "|lawde",
      "|lawdi|",
      "|lwda|",
      "|lwde|",
      "|lwdu|",
    ],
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
  "abhipshit",
  "akshit",
  "dikshit",
  "harshit",
  "ishit",
  "sanal",
  "mrutyunjay suar",
  "suar sir",
];

/**
 * Per-university additions, keyed by university slug. Filled in when a
 * university is onboarded with its own languages or local false positives.
 */
export const UNIVERSITY_TERMS: Readonly<Record<string, TermAdditions>> = {};
