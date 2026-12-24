const wordsOf = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/** Wrong letters allowed in a typed word. Short ones match too much. */
const allowedTypos = (word: string) =>
  word.length < 4 ? 0 : word.length < 8 ? 1 : 2;

/** One spelling for the ways an Indian name is commonly written. */
const sound = (word: string) =>
  word
    .replace(/oo/g, "u")
    .replace(/ee/g, "i")
    .replace(/w/g, "v")
    .replace(/ph/g, "f")
    .replace(/([bcdgjkpst])h/g, "$1")
    .replace(/(.)\1+/g, "$1")
    .replace(/y/g, "i");

/**
 * The fewest typos (a letter missing, added, wrong or swapped with the next)
 * between a typed word and the start of a name, so half-typed words match too.
 */
function typosToStart(typed: string, name: string) {
  let beforeLast: number[] = [];
  let last = Array.from({ length: name.length + 1 }, (_, j) => j);
  for (let i = 1; i <= typed.length; i++) {
    const row = [i];
    for (let j = 1; j <= name.length; j++) {
      row[j] = Math.min(
        last[j] + 1,
        row[j - 1] + 1,
        last[j - 1] + (typed[i - 1] === name[j - 1] ? 0 : 1),
      );
      if (
        i > 1 &&
        j > 1 &&
        typed[i - 1] === name[j - 2] &&
        typed[i - 2] === name[j - 1]
      ) {
        row[j] = Math.min(row[j], beforeLast[j - 2] + 1);
      }
    }
    beforeLast = last;
    last = row;
  }
  return Math.min(...last);
}

/**
 * A test for text where every word of the query appears, allowing small
 * spelling mistakes. A query without letters or digits matches nothing.
 */
export function misspelledMatcher(query: string) {
  const typed = [...new Set(wordsOf(query))].map((word) => ({
    word,
    typos: allowedTypos(word),
    sound: word.length < 4 ? undefined : sound(word),
  }));
  return (text: string) => {
    const words = wordsOf(text);
    return (
      typed.length > 0 &&
      typed.every((t) =>
        words.some(
          (word) =>
            typosToStart(t.word, word) <= t.typos ||
            (t.sound !== undefined && sound(word).startsWith(t.sound)),
        ),
      )
    );
  };
}
