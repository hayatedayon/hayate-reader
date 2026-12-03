import { describe, expect, it } from "vitest";
import {
  anchorAt,
  clampScrollZoom,
  currentPage,
  estimateRatio,
  mountWindow,
  pageAtOffset,
  pageHeights,
  pageTops,
  scrollStep,
  scrollTopForAnchor,
  visibleRange,
} from "./scrollLayout";

const SIZES = [
  { width: 1000, height: 1500 },
  { width: 1000, height: 1500 },
  { width: 1000, height: 3000 },
  undefined,
  { width: 2000, height: 1500 },
];

describe("estimateRatio", () => {
  it("is the middle of the heights over the widths of the pages that are known", () => {
    // 1.5・1.5・3・0.75 の中央値
    expect(estimateRatio(SIZES, { width: 1, height: 1 })).toBeCloseTo(1.5);
    expect(estimateRatio([{ width: 100, height: 200 }, { width: 100, height: 100 }], { width: 1, height: 1 })).toBeCloseTo(1.5);
  });

  it("falls back to the book's page, then to a paperback's, when nothing is known", () => {
    expect(estimateRatio([undefined, undefined], { width: 500, height: 1000 })).toBe(2);
    expect(estimateRatio([], { width: 0, height: 0 })).toBe(1.5);
  });
});

describe("heights and tops", () => {
  it("scales the known pages to the width and estimates the rest", () => {
    const heights = pageHeights(SIZES, 500, 1.5);
    expect(Array.from(heights)).toEqual([750, 750, 1500, 750, 375]);
    const tops = pageTops(heights);
    expect(Array.from(tops)).toEqual([0, 750, 1500, 3000, 3750, 4125]);
  });

  it("finds the page that holds a position, and keeps outside positions on the ends", () => {
    const tops = pageTops(pageHeights(SIZES, 500, 1.5));
    expect(pageAtOffset(tops, 0)).toBe(0);
    expect(pageAtOffset(tops, 749.9)).toBe(0);
    expect(pageAtOffset(tops, 750)).toBe(1);
    expect(pageAtOffset(tops, 3999)).toBe(4);
    expect(pageAtOffset(tops, -50)).toBe(0);
    expect(pageAtOffset(tops, 99999)).toBe(4);
    expect(pageAtOffset(new Float64Array(1), 10)).toBe(0);
  });

  it("lists the pages that touch the window, not the one that only meets its edge", () => {
    const tops = pageTops(pageHeights(SIZES, 500, 1.5));
    expect(visibleRange(tops, 600, 901)).toEqual({ first: 0, last: 2 });
    expect(visibleRange(tops, 600, 900)).toEqual({ first: 0, last: 1 });
    expect(visibleRange(tops, 750, 750)).toEqual({ first: 1, last: 1 });
  });
});

describe("currentPage", () => {
  const tops = pageTops(pageHeights(SIZES, 500, 1.5));

  it("is the page under the middle of the window", () => {
    expect(currentPage(tops, 600, 800)).toBe(1); // 中央 1000
    expect(currentPage(tops, 1400, 800)).toBe(2); // 中央 1800
  });

  it("is the first page at the top and the last page at the bottom, however short the last ones are", () => {
    expect(currentPage(tops, 0, 800)).toBe(0);
    expect(currentPage(tops, 4125 - 800, 800)).toBe(4);
    expect(currentPage(tops, 4125 - 801, 800)).toBe(3);
  });

  it("is page 0 for a book with no page", () => {
    expect(currentPage(new Float64Array(1), 0, 800)).toBe(0);
  });
});

describe("anchors", () => {
  it("keep the line the reader is on when a page above turns out taller than estimated", () => {
    const before = pageTops(pageHeights(SIZES, 500, 1.5));
    const scrollTop = 3300;
    const anchor = anchorAt(before, scrollTop, 800, 0.5);
    expect(anchor.page).toBe(3);
    // 3 ページ目は見積もりの 750 だったが、本当は 1000 だった
    const heights = pageHeights(SIZES, 500, 1.5);
    heights[2] = 2000;
    const after = pageTops(heights);
    const moved = scrollTopForAnchor(after, anchor, 800, 0.5);
    expect(moved - scrollTop).toBe(500);
    expect(anchorAt(after, moved, 800, 0.5)).toEqual(anchor);
  });

  it("put a page's top at the top of the window when asked", () => {
    const tops = pageTops(pageHeights(SIZES, 500, 1.5));
    expect(scrollTopForAnchor(tops, { page: 2, offset: 0 }, 800, 0)).toBe(1500);
    // 最後のページの上端は、本の終わりより下には置けない
    expect(scrollTopForAnchor(tops, { page: 4, offset: 0 }, 800, 0)).toBe(4125 - 800);
  });
});

describe("mountWindow", () => {
  it("loads the visible pages first, then the ones in the direction of reading, then the ones behind", () => {
    const { wanted } = mountWindow(10, 11, 100, 1);
    expect(wanted.slice(0, 2)).toEqual([10, 11]);
    expect(wanted).toEqual([10, 11, 12, 9, 13, 14]);
  });

  it("loads more behind when reading backwards", () => {
    const { wanted } = mountWindow(10, 10, 100, -1);
    expect(wanted).toEqual([10, 9, 11, 8, 7]);
  });

  it("keeps a wider range than it loads, so the pages at the edge are not loaded and dropped again and again", () => {
    const forward = mountWindow(10, 11, 100, 1);
    expect(forward.keepFrom).toBe(7);
    expect(forward.keepTo).toBe(16);
    expect(Math.min(...forward.wanted)).toBeGreaterThanOrEqual(forward.keepFrom);
    expect(Math.max(...forward.wanted)).toBeLessThanOrEqual(forward.keepTo);
  });

  it("stays inside the book", () => {
    expect(mountWindow(0, 0, 3, 1).wanted).toEqual([0, 1, 2]);
    expect(mountWindow(2, 2, 3, 1)).toMatchObject({ wanted: [2, 1], keepFrom: 0, keepTo: 2 });
    expect(mountWindow(0, 0, 1, -1).wanted).toEqual([0]);
  });
});

describe("steps", () => {
  it("move nine tenths of a window", () => {
    expect(scrollStep(800, 1)).toBe(720);
    expect(scrollStep(800, -1)).toBe(-720);
  });

  it("zoom stays between the window's width and four times it", () => {
    expect(clampScrollZoom(0.4)).toBe(1);
    expect(clampScrollZoom(2)).toBe(2);
    expect(clampScrollZoom(9)).toBe(4);
  });
});
