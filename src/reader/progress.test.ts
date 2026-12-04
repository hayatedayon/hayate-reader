import { describe, expect, it } from "vitest";
import { computeBookPosition, estimatePagesPerChapter, locateBookPage } from "./progress";

describe("estimatePagesPerChapter", () => {
  it("averages the measured chapters", () => {
    expect(estimatePagesPerChapter([2, undefined, 5])).toBe(4);
  });

  it("assumes at least one page", () => {
    expect(estimatePagesPerChapter([])).toBe(1);
    expect(estimatePagesPerChapter([undefined, undefined])).toBe(1);
    expect(estimatePagesPerChapter([0])).toBe(1);
  });
});

describe("computeBookPosition", () => {
  it("adds up the chapters before the current one", () => {
    expect(computeBookPosition([3, 4, 5], 3, 1, 2)).toEqual({
      currentPage: 5,
      totalPages: 12,
      isPageCountComplete: true,
    });
  });

  it("fills the unmeasured chapters with the average and says it is not settled", () => {
    // 測ったのは 2 と 6 -> 真ん中の章は 4 と見積もる
    expect(computeBookPosition([2, undefined, 6], 3, 2, 1)).toEqual({
      currentPage: 7,
      totalPages: 12,
      isPageCountComplete: false,
    });
  });

  it("never points past the last page, and is complete only with a book", () => {
    expect(computeBookPosition([1], 1, 0, 9).currentPage).toBe(0);
    expect(computeBookPosition([], 0, 0, 0)).toEqual({
      currentPage: 0,
      totalPages: 0,
      isPageCountComplete: false,
    });
  });
});

describe("locateBookPage", () => {
  it("finds the chapter holding a book-wide page", () => {
    const counts = [3, 4, 5];
    expect(locateBookPage(counts, 3, 0)).toEqual({ chapterIndex: 0, page: 0 });
    expect(locateBookPage(counts, 3, 2)).toEqual({ chapterIndex: 0, page: 2 });
    expect(locateBookPage(counts, 3, 3)).toEqual({ chapterIndex: 1, page: 0 });
    expect(locateBookPage(counts, 3, 11)).toEqual({ chapterIndex: 2, page: 4 });
  });

  it("uses the estimate for chapters not measured yet", () => {
    // 測ったのは 2 と 6 -> 見積もりは 4 なので、1 章はページ 2..5 にわたる
    expect(locateBookPage([2, undefined, 6], 3, 4)).toEqual({ chapterIndex: 1, page: 2 });
  });

  it("clamps a page past the end to the last page of the last chapter", () => {
    expect(locateBookPage([3, 4], 2, 99)).toEqual({ chapterIndex: 1, page: -1 });
    expect(locateBookPage([3, 4], 2, -5)).toEqual({ chapterIndex: 0, page: 0 });
  });

  it("has nowhere to go in a book with no chapters", () => {
    expect(locateBookPage([], 0, 0)).toBeNull();
  });
});
