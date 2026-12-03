import { describe, expect, it } from "vitest";
import { chapterFraction, pageAtFraction, recordedPosition, resolvePosition } from "./chapterPosition";

describe("chapterFraction / pageAtFraction", () => {
  it("comes back to the same page in the same layout", () => {
    for (const total of [1, 2, 7, 10, 333]) {
      for (let page = 0; page < total; page++) {
        expect(pageAtFraction(chapterFraction(page, total), total)).toBe(page);
      }
    }
  });

  it("finds the page holding the same text in another layout", () => {
    // ページが 2 倍 (大きいフォント): 10 ページ中 5 ページ目は、20 ページ中 10 ページ目と
    // 同じ所から始まる
    expect(pageAtFraction(chapterFraction(5, 10), 20)).toBe(10);
    // ページが半分: 20 ページ中 7 ページ目は、10 ページ中 3 ページ目の中から始まる
    expect(pageAtFraction(chapterFraction(7, 20), 10)).toBe(3);
  });

  it("stays inside the chapter", () => {
    expect(pageAtFraction(1, 10)).toBe(9);
    expect(pageAtFraction(-0.5, 10)).toBe(0);
    expect(pageAtFraction(Number.NaN, 10)).toBe(0);
    expect(chapterFraction(3, 1)).toBe(0);
    expect(chapterFraction(12, 10)).toBe(1);
  });
});

describe("resolvePosition / recordedPosition", () => {
  it("leaves a page number as it is", () => {
    expect(resolvePosition(4, 10)).toBe(4);
    expect(resolvePosition(-1, 10)).toBe(-1);
  });

  it("turns a fraction into a page of the layout", () => {
    expect(resolvePosition({ fraction: 0.5 }, 30)).toBe(15);
  });

  it("prefers the fraction a newer record carries", () => {
    expect(recordedPosition({ pageInChapter: 4, chapterProgress: 0.25 })).toEqual({ fraction: 0.25 });
    expect(recordedPosition({ pageInChapter: 4 })).toBe(4);
  });

  it("prefers the character the page started with over both", () => {
    expect(recordedPosition({ pageInChapter: 4, chapterProgress: 0.25, chapterTextOffset: 1200 })).toEqual({
      fraction: 0.25,
      textOffset: 1200,
    });
    expect(recordedPosition({ pageInChapter: 4, chapterTextOffset: -3 })).toBe(4);
  });
});
