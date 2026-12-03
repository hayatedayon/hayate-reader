import { describe, expect, it } from "vitest";
import {
  MAX_HIGHLIGHTS,
  addHighlight,
  highlightAt,
  highlightNote,
  highlightsIn,
  inReadingOrder,
  newHighlightId,
  removeHighlight,
  setHighlightColor,
  setHighlightNote,
  type Highlight,
} from "./highlights";

const highlight = (chapterIndex: number, start: number, end: number, id = `h${chapterIndex}-${start}`): Highlight => ({
  id,
  chapterIndex,
  start,
  end,
  text: "吾輩は猫である",
  label: "",
  color: "yellow",
  page: 1,
  progress: 0,
  createdAt: "2026-01-01T00:00:00.000Z",
});

describe("addHighlight", () => {
  it("keeps the list in reading order", () => {
    const next = addHighlight([highlight(2, 0, 5), highlight(0, 10, 20)], highlight(0, 3, 6));
    expect(next.map((h) => [h.chapterIndex, h.start])).toEqual([
      [0, 3],
      [0, 10],
      [2, 0],
    ]);
  });

  it("only recolours the very same words", () => {
    const before = [highlight(1, 3, 9, "a")];
    const next = addHighlight(before, { ...highlight(1, 3, 9, "b"), color: "blue" });
    expect(next).toHaveLength(1);
    expect(next[0]).toMatchObject({ id: "a", color: "blue" });
  });

  it("leaves the list alone for an empty passage or a full list", () => {
    const before = [highlight(0, 0, 1)];
    expect(addHighlight(before, highlight(0, 5, 5))).toBe(before);
    const full = Array.from({ length: MAX_HIGHLIGHTS }, (_, i) => highlight(0, i * 2, i * 2 + 1));
    expect(addHighlight(full, highlight(1, 0, 3))).toBe(full);
  });

  it("keeps the words trimmed and bounded", () => {
    const next = addHighlight([], { ...highlight(0, 0, 3), text: `  ${"猫".repeat(3000)}  ` });
    expect(Array.from(next[0].text)).toHaveLength(2000);
  });
});

describe("editing a highlight", () => {
  it("writes and removes a note without touching the others", () => {
    const before = [highlight(0, 0, 3, "a"), highlight(0, 5, 8, "b")];
    const written = setHighlightNote(before, "b", " 大事\r\n");
    expect(written[1].note).toBe(" 大事");
    expect(written[0]).toBe(before[0]);
    expect(setHighlightNote(written, "b", " 大事")).toBe(written);
    expect("note" in setHighlightNote(written, "b", "")[1]).toBe(false);
    expect(highlightNote(written[1])).toBe(" 大事");
    expect(highlightNote(before[0])).toBe("");
  });

  it("changes the colour and removes", () => {
    const before = [highlight(0, 0, 3, "a")];
    expect(setHighlightColor(before, "a", "yellow")).toBe(before);
    expect(setHighlightColor(before, "a", "pink")[0].color).toBe("pink");
    expect(removeHighlight(before, "a")).toEqual([]);
  });
});

describe("finding highlights", () => {
  it("finds the one over a character, the shorter where two overlap", () => {
    const list = [highlight(0, 0, 20, "long"), highlight(0, 5, 8, "short"), highlight(1, 0, 20, "other")];
    expect(highlightAt(list, 0, 6)?.id).toBe("short");
    expect(highlightAt(list, 0, 12)?.id).toBe("long");
    expect(highlightAt(list, 0, 20)).toBeUndefined();
    expect(highlightsIn(list, 1).map((h) => h.id)).toEqual(["other"]);
  });

  it("orders by chapter, then by where the passage starts", () => {
    const list = inReadingOrder([highlight(1, 0, 2), highlight(0, 9, 10), highlight(0, 2, 4)]);
    expect(list.map((h) => h.id)).toEqual(["h0-2", "h0-9", "h1-0"]);
  });

  it("makes ids Hayate Library can hand back", () => {
    expect(newHighlightId(1700000000000, 0.123456789)).toMatch(/^hl-[0-9a-z]+-[0-9a-z]+$/);
  });
});
