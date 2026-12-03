import { describe, expect, it } from "vitest";
import { rangesAhead, turnsThrough, type ViewRange } from "./prerender";

const reflow = (index: number): ViewRange => ({ start: index, count: 1, fixed: false });
const fixed = (index: number): ViewRange => ({ start: index, count: 1, fixed: true });

describe("turnsThrough", () => {
  it("counts a fixed-layout view as one turn", () => {
    expect(turnsThrough(fixed(0), 40)).toBe(1);
  });

  it("counts a chapter by half its pages, and one before it is counted", () => {
    expect(turnsThrough(reflow(0), 30)).toBe(15);
    expect(turnsThrough(reflow(0), 3)).toBe(2);
    expect(turnsThrough(reflow(0), 1)).toBe(1);
    expect(turnsThrough(reflow(0), 0)).toBe(1);
    expect(turnsThrough(reflow(0), undefined)).toBe(1);
  });
});

describe("rangesAhead", () => {
  const pages = (counts: (number | undefined)[]) => (range: ViewRange) => turnsThrough(range, counts[range.start]);

  it("prepares only the next chapter when it covers the turns wanted", () => {
    const counts = [40, 40, 40, 40, 40, 40];
    expect(rangesAhead({ start: 0, count: 1 }, 6, 1, 4, reflow, pages(counts))).toEqual([reflow(1)]);
  });

  it("keeps going through short chapters until the turns are covered", () => {
    // 扉、挿絵、次に長い章
    const counts = [40, 1, 1, 40, 40];
    expect(rangesAhead({ start: 0, count: 1 }, 5, 1, 4, reflow, pages(counts))).toEqual([
      reflow(1),
      reflow(2),
      reflow(3),
    ]);
  });

  it("prepares as many views as turns when nothing is counted yet, as for fixed pages", () => {
    expect(rangesAhead({ start: 2, count: 1 }, 10, 1, 4, reflow, pages([]))).toEqual([3, 4, 5, 6].map(reflow));
    expect(rangesAhead({ start: 2, count: 1 }, 10, 1, 4, fixed, () => 1)).toEqual([3, 4, 5, 6].map(fixed));
  });

  it("follows the direction of travel and stops at either end of the book", () => {
    expect(rangesAhead({ start: 2, count: 1 }, 10, -1, 4, reflow, pages([]))).toEqual([reflow(1), reflow(0)]);
    expect(rangesAhead({ start: 8, count: 2 }, 10, 1, 4, fixed, () => 1)).toEqual([]);
  });

  it("steps over a two-page spread as one view", () => {
    const spreadAt = (index: number): ViewRange => ({ start: index - (index % 2), count: 2, fixed: true });
    expect(rangesAhead({ start: 0, count: 2 }, 8, 1, 2, spreadAt, () => 1)).toEqual([
      { start: 2, count: 2, fixed: true },
      { start: 4, count: 2, fixed: true },
    ]);
  });
});
