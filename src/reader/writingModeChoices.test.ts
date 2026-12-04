import { describe, expect, it } from "vitest";
import { choiceKey } from "./writingModeChoices";

describe("writing mode choices", () => {
  it("knows a book by its fingerprint, or by its path without one", () => {
    expect(choiceKey("v1:10:abc", "/books/a.epub")).toBe("v1:10:abc");
    expect(choiceKey("", "/books/a.epub")).toBe("path:/books/a.epub");
  });
});
