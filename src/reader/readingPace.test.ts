import { describe, expect, it } from "vitest";
import {
  DEFAULT_CHARS_PER_MINUTE,
  INITIAL_PACE,
  learnFromPage,
  minutesLeft,
  pagesLeftInBook,
  pagesLeftInChapter,
  parsePace,
  splitMinutes,
} from "./readingPace";

describe("learnFromPage", () => {
  it("moves the speed towards what the reader just did", () => {
    // 30 秒で 400 字は 1 分に 800 字
    const first = learnFromPage(INITIAL_PACE, 400, 30_000);
    expect(first.samples).toBe(1);
    // 最初のページは既定をそのまま置き換える
    expect(first.charsPerMinute).toBeCloseTo(800);
    const second = learnFromPage(first, 400, 60_000);
    expect(second.charsPerMinute).toBeLessThan(800);
    expect(second.charsPerMinute).toBeGreaterThan(400);
  });

  it("learns nothing from a page glanced at or left on screen", () => {
    expect(learnFromPage(INITIAL_PACE, 400, 500)).toBe(INITIAL_PACE);
    expect(learnFromPage(INITIAL_PACE, 400, 60 * 60_000)).toBe(INITIAL_PACE);
    // 3 秒で 400 字は流し読み
    expect(learnFromPage(INITIAL_PACE, 400, 3_000)).toBe(INITIAL_PACE);
    expect(learnFromPage(INITIAL_PACE, 0, 30_000)).toBe(INITIAL_PACE);
    expect(learnFromPage(INITIAL_PACE, Number.NaN, 30_000)).toBe(INITIAL_PACE);
  });
});

describe("parsePace", () => {
  it("keeps a pace that makes sense", () => {
    const pace = { charsPerMinute: 650, charsPerPage: 380, samples: 12 };
    expect(parsePace(pace)).toEqual(pace);
  });

  it("starts over from anything else", () => {
    expect(parsePace(null)).toBe(INITIAL_PACE);
    expect(parsePace({ charsPerMinute: "fast", charsPerPage: 380, samples: 1 })).toBe(INITIAL_PACE);
    expect(parsePace({ charsPerMinute: 1e9, charsPerPage: 380, samples: 1 })).toBe(INITIAL_PACE);
  });
});

describe("pages left", () => {
  it("counts the pages after the ones on screen", () => {
    expect(pagesLeftInChapter(0, 1, 10)).toBe(9);
    // 見開きは 2 ページを出す
    expect(pagesLeftInChapter(8, 2, 10)).toBe(0);
    expect(pagesLeftInChapter(9, 1, 10)).toBe(0);
    expect(pagesLeftInBook(99, 1, 100)).toBe(0);
    expect(pagesLeftInBook(10, 2, 100)).toBe(88);
  });
});

describe("minutesLeft", () => {
  it("uses the characters on the page on screen when it has text", () => {
    const pace = { ...INITIAL_PACE, charsPerMinute: 600 };
    expect(minutesLeft(30, pace, 300)).toBe(15);
  });

  it("falls back to the pages read before, and says a minute rather than nothing", () => {
    expect(minutesLeft(1, { ...INITIAL_PACE, charsPerPage: 10 }, null)).toBe(1);
    expect(minutesLeft(0, INITIAL_PACE, 400)).toBe(0);
    expect(minutesLeft(10, INITIAL_PACE, null)).toBe(Math.ceil((10 * INITIAL_PACE.charsPerPage) / DEFAULT_CHARS_PER_MINUTE));
  });
});

describe("splitMinutes", () => {
  it("splits minutes into hours and minutes", () => {
    expect(splitMinutes(135)).toEqual({ hours: 2, minutes: 15 });
    expect(splitMinutes(45)).toEqual({ hours: 0, minutes: 45 });
  });
});
