import { describe, expect, it } from "vitest";
import { FALLBACK_LANGUAGE, LANGUAGES, MESSAGES, detectLanguage, normalizePreference, resolveLanguage } from "./core";

/** 文言の木の形。入れ子の鍵で、関数は引数の数にする */
function shape(value: unknown): unknown {
  if (typeof value === "function") return `function/${value.length}`;
  if (typeof value === "string") return "string";
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, shape(child)]));
  }
  return typeof value;
}

describe("messages", () => {
  it.each(LANGUAGES)("%s has the same keys as ja", (code) => {
    expect(shape(MESSAGES[code])).toEqual(shape(MESSAGES.ja));
  });

  it.each(LANGUAGES)("%s has no empty strings", (code) => {
    const strings: string[] = [];
    const collect = (value: unknown) => {
      if (typeof value === "string") strings.push(value);
      else if (value && typeof value === "object") Object.values(value).forEach(collect);
    };
    collect(MESSAGES[code]);
    expect(strings.filter((s) => s.trim() === "")).toEqual([]);
  });

  it("fills in values", () => {
    expect(MESSAGES.ja.position.approximatePages(120)).toBe("約120");
    expect(MESSAGES.en.position.approximatePages(120)).toBe("~120");
    expect(MESSAGES.en.themes.lowContrast("2.1")).toContain("2.1:1");
  });
});

describe("detectLanguage", () => {
  it.each([
    [["ja-JP", "en-US"], "ja"],
    [["JA"], "ja"],
    [["fr-FR", "en-GB"], "en"],
    [["de-DE"], FALLBACK_LANGUAGE],
    [[], FALLBACK_LANGUAGE],
  ])("picks the first supported language from %j", (candidates, expected) => {
    expect(detectLanguage(candidates)).toBe(expected);
  });
});

describe("language preference", () => {
  it("accepts only supported languages", () => {
    expect(normalizePreference("ja")).toBe("ja");
    expect(normalizePreference("fr")).toBe("auto");
    expect(normalizePreference(null)).toBe("auto");
  });

  it("follows the system only when set to auto", () => {
    expect(resolveLanguage("auto", ["ja-JP"])).toBe("ja");
    expect(resolveLanguage("en", ["ja-JP"])).toBe("en");
  });
});
