// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { firstGlyphRect, glyphRect, glyphRects } from "./rects";

/** `getClientRects` と `getBoundingClientRect` を決めた範囲 (jsdom は組まないので) */
function rangeWith(rects: DOMRect[], bounding = new DOMRect(1, 2, 3, 4)): Range {
  const range = document.createRange();
  return Object.assign(range, {
    getClientRects: () => rects,
    getBoundingClientRect: () => bounding,
  });
}

// 前の段の末尾に置かれた幅 0 の箱と、本物の字形の箱
const stray = new DOMRect(687, 705, 0, 18);
const glyph = new DOMRect(32, 50, 15, 15);
const second = new DOMRect(32, 70, 15, 15);

describe("glyphRects", () => {
  it("drops the empty box that comes before the glyph", () => {
    expect(glyphRects(rangeWith([stray, glyph]))).toEqual([glyph]);
  });

  it("keeps the boxes as they are when none has both a width and a height", () => {
    expect(glyphRects(rangeWith([stray, new DOMRect(1, 1, 5, 0)]))).toEqual([stray, new DOMRect(1, 1, 5, 0)]);
    expect(glyphRects(rangeWith([]))).toEqual([]);
  });
});

describe("firstGlyphRect", () => {
  it("is the first box that has a width and a height", () => {
    expect(firstGlyphRect(rangeWith([stray, glyph, second]))).toEqual(glyph);
  });

  it("is the one box there is", () => {
    expect(firstGlyphRect(rangeWith([glyph]))).toEqual(glyph);
  });

  it("is the first box when only empty ones exist, as before", () => {
    expect(firstGlyphRect(rangeWith([stray]))).toEqual(stray);
  });

  it("is the bounding box when there are no boxes (display: none)", () => {
    expect(firstGlyphRect(rangeWith([]))).toEqual(new DOMRect(1, 2, 3, 4));
  });
});

describe("glyphRect", () => {
  it("encloses the glyph boxes without the empty one", () => {
    expect(glyphRect(rangeWith([stray, glyph]))).toEqual(glyph);
    expect(glyphRect(rangeWith([glyph, second]))).toEqual(new DOMRect(32, 50, 15, 35));
  });

  it("is the bounding box when no box has both a width and a height", () => {
    expect(glyphRect(rangeWith([stray]))).toEqual(new DOMRect(1, 2, 3, 4));
    expect(glyphRect(rangeWith([]))).toEqual(new DOMRect(1, 2, 3, 4));
  });
});
