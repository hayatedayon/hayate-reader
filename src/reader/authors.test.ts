import { describe, expect, it } from "vitest";
import { authorsText } from "./authors";
import { MESSAGES } from "../i18n/core";
import creators from "../../shared-format/vectors/creators.json";

const ja = MESSAGES.ja.book;
const en = MESSAGES.en.book;

describe("authorsText", () => {
  it("lists every name in the order the book gives, separated like Hayate Library", () => {
    const authors = [
      { name: "フョードル・ドストエフスキー", role: "" },
      { name: "神西清訳", role: "" },
    ];
    expect(authorsText(authors, "フョードル・ドストエフスキー", ja)).toBe("フョードル・ドストエフスキー, 神西清訳");
  });

  it("adds the role of someone who is not the author, in the language of the screen", () => {
    const authors = [
      { name: "John Doe", role: "aut" },
      { name: "神西清", role: "trl" },
      { name: "Jane Roe", role: "ill" },
      { name: "Someone", role: "xyz" },
    ];
    expect(authorsText(authors, "John Doe", en)).toBe("John Doe, 神西清 (translator), Jane Roe (illustrator), Someone");
    expect(authorsText(authors, "John Doe", ja)).toBe("John Doe, 神西清（訳）, Jane Roe（絵）, Someone");
  });

  it("does not repeat a word the name already ends with", () => {
    expect(authorsText([{ name: "神西清訳", role: "trl" }], "", ja)).toBe("神西清訳");
  });

  it("falls back to the first author when the book gave no list, and skips empty names", () => {
    expect(authorsText([], "夏目漱石", ja)).toBe("夏目漱石");
    expect(authorsText(undefined, "夏目漱石", ja)).toBe("夏目漱石");
    expect(authorsText([{ name: "  ", role: "" }], "", ja)).toBe("");
    expect(authorsText([{ name: " ", role: "" }, { name: "A", role: "" }], "", ja)).toBe("A");
  });
});

// Hayate Library と共有する見本 (shared-format/vectors/creators.json)。表示の規則を、両方のアプリが同じ見本で確かめる
describe("authorsText follows the shared vectors", () => {
  for (const sample of creators.cases) {
    it(sample.name, () => {
      expect(authorsText(sample.authors, sample.author, ja)).toBe(sample.display.ja);
      expect(authorsText(sample.authors, sample.author, en)).toBe(sample.display.en);
    });
  }
});
