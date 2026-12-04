import { describe, expect, it } from "vitest";
import { chaptersToEvict } from "./useChapterLoader";

describe("chaptersToEvict", () => {
  const sizes = (entries: [number, number][]) => new Map(entries);

  it("lets nothing go while the cache is within its budget", () => {
    expect(chaptersToEvict(sizes([[0, 10], [50, 10]]), 0, 2, 100)).toEqual([]);
  });

  it("lets the chapters farthest from the reading position go first, and only as many as needed", () => {
    const cached = sizes([
      [0, 40],
      [10, 40],
      [11, 40],
      [30, 40],
      [2, 40],
    ]);
    // 10 章を読んでいる: いちばん遠いのは 30、次に 0、次に 2
    expect(chaptersToEvict(cached, 10, 1, 120)).toEqual([30, 0]);
  });

  it("never lets a chapter near the reading position go, even past the budget", () => {
    const cached = sizes([
      [9, 100],
      [10, 100],
      [11, 100],
    ]);
    expect(chaptersToEvict(cached, 10, 1, 50)).toEqual([]);
  });
});
