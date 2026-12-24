import { describe, expect, it } from "vitest";
import { checkText, createTextChecker } from "../src/lib/profanity";

// The corpus contains offensive words on purpose: it is what the filter must catch.

describe("profanity filter", () => {
  it.each([
    ["fuuuuck", "f***"],
    ["fvck", "f***"],
    ["sh1t teacher", "s*** teacher"],
    ["SHIT", "S***"],
    ["b1tch", "b****"],
    ["f u c k this", "f * * * this"],
    ["f-u-c-k you", "f-*-*-* you"],
    ["phuck", "p****"],
    ["biatch", "b*****"],
    ["chutiya", "c*****a"],
    ["ch00tiya", "c******a"],
    ["c h u t i y a", "c * * * * * *"],
    ["bhosdike", "b****ike"],
    ["madarchod", "m********"],
    ["bhenchod", "b*******"],
    ["gaandu", "g****"],
    ["kutta", "k***"],
    ["randi", "r****"],
    ["lavde", "l****"],
    ["bhadwa", "b*****"],
    ["BHADVE", "B*****"],
    ["bkl", "b**"],
    ["b k l", "b * *"],
    ["bsdk", "b***"],
    ["mkc", "m**"],
    ["mc", "m*"],
    ["haraami", "h*****"],
    ["haram khor", "h*********"],
    ["kutti", "k***"],
    ["bakchodi", "b******i"],
    ["madar chod", "m*********"],
    ["maa chod", "m******"],
    ["behen ke lode", "b***********e"],
    ["laude", "l****"],
    ["raand", "r***"],
  ])("masks the obfuscated spelling %j", (text, masked) => {
    expect(checkText(text)).toEqual({ action: "mask", masked });
  });

  it("masks spaced runs and ordinary matches in the same text", () => {
    expect(checkText("fuuuuck and f u c k")).toEqual({
      action: "mask",
      masked: "f*** and f * * *",
    });
    expect(checkText("f u c k and fuuuuck")).toEqual({
      action: "mask",
      masked: "f * * * and f***",
    });
  });

  it.each([
    "n1gger",
    "f@ggot",
    "retard",
    "gook",
    "wetback",
    "shemale",
    "he raped her",
    "raping",
    "r a p e",
    "r.a.p.e",
  ])("rejects the severe term %j", (text) => {
    expect(checkText(text)).toEqual({ action: "reject" });
  });

  it.each([
    // Names and places that contain a listed term
    "Prof. Gandhi grades fairly",
    "Sundar",
    "Sudhakar",
    "Shital ma'am is great",
    "Sheetal",
    "Randhir",
    "Anand",
    "Kunti",
    "Lodha",
    "Kuttappa",
    "Chinar",
    "Cumming",
    "Dickens",
    "Cockburn",
    "Hancock",
    "Scunthorpe",
    "Middlesex",
    "Bhubaneswar",
    "Burla",
    // Academic and clinical vocabulary
    "magna cum laude",
    "the penis and vagina lecture",
    "semen analysis",
    "sex education",
    "analysis and assessment",
    "a skilled therapist",
    "circumstance",
    "document",
    "sextant",
    "a real boffin",
    // Hinglish words close to a listed term
    "chutti ke baad",
    "chutney",
    "jhatka",
    "chhod do yaar",
    "class chod do",
    "marks chod diye",
    "skip it bc he reads the slides",
    "saala exam",
    "the mother lode of notes",
    "Lodi Gardens",
    "red chuda",
    "Kamini ma'am",
    "Bhadwal sir",
    "Randhawa",
    "McCarthy",
    "Harshit",
    "Akshit",
    "Rakshit",
    "Hrishit",
    "Dikshit",
    "Sanal",
    "Soor",
    "Suar sir",
    "gande marks",
    "backlog",
    // Words that only join into a term without spaces
    "go and see",
    "grand random brand",
    // Single letters that aren't a term
    "I got an A in DSA",
    "Sec A B C D",
    "B.Tech C.S.E batch",
    "M. S. Dhoni",
  ])("allows %j", (text) => {
    expect(checkText(text)).toEqual({ action: "allow" });
  });

  it("adds a university's own terms and allowed words", () => {
    const check = createTextChecker({
      terms: [
        { word: "localterm", patterns: ["|localterm"] },
        { word: "localslur", patterns: ["|localslur"], severe: true },
      ],
      allowed: ["shitterton"],
    });
    expect(check("a localterm here")).toEqual({
      action: "mask",
      masked: "a l******** here",
    });
    expect(check("localslur")).toEqual({ action: "reject" });
    expect(check("Shitterton, Dorset")).toEqual({ action: "allow" });
    expect(checkText("Shitterton, Dorset")).toEqual({
      action: "mask",
      masked: "S***terton, Dorset",
    });
    expect(checkText("a localterm here")).toEqual({ action: "allow" });
  });

  it("uses the shared lists for unknown or inherited university slugs", () => {
    expect(checkText("shit", "not-onboarded")).toEqual({
      action: "mask",
      masked: "s***",
    });
    expect(checkText("shit", "constructor")).toEqual({
      action: "mask",
      masked: "s***",
    });
  });
});
