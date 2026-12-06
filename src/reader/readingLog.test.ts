import { describe, expect, it } from "vitest";
import {
  IDLE_LIMIT_MS,
  RESTART_BELOW,
  STOPPED,
  localDay,
  observePosition,
  operate,
  pause,
  resume,
  startTracking,
  type Clock,
  type FinishTracker,
} from "./readingLog";
import { IDLE_LIMIT_MS as PACE_LIMIT } from "./readingPace";

const SECOND = 1000;
const MINUTE = 60_000;

describe("reading time", () => {
  it("uses the same limit as the pace the reader learns (a page left over 10 minutes was not read)", () => {
    expect(IDLE_LIMIT_MS).toBe(10 * MINUTE);
    expect(IDLE_LIMIT_MS).toBe(PACE_LIMIT);
  });

  it("counts the time between operations while they keep coming", () => {
    let clock: Clock = resume(0);
    let total = 0;
    for (const at of [20 * SECOND, 45 * SECOND, 3 * MINUTE]) {
      const result = operate(clock, at);
      clock = result.clock;
      total += result.ms;
    }
    expect(total).toBe(3 * MINUTE);
  });

  it("counts a gap of exactly the limit, and nothing for a longer one (the reader walked away)", () => {
    expect(operate(resume(0), IDLE_LIMIT_MS).ms).toBe(IDLE_LIMIT_MS);
    expect(operate(resume(0), IDLE_LIMIT_MS + 1).ms).toBe(0);
    // 長い休みの後は、そこから数え直す
    const back = operate(resume(0), 2 * 60 * MINUTE);
    expect(operate(back.clock, 2 * 60 * MINUTE + 30 * SECOND).ms).toBe(30 * SECOND);
  });

  it("starts counting at the first operation after a stop, without counting the time before it", () => {
    const first = operate(STOPPED, 5 * MINUTE);
    expect(first.ms).toBe(0);
    expect(operate(first.clock, 5 * MINUTE + 10 * SECOND).ms).toBe(10 * SECOND);
  });

  it("counts up to the moment the window goes behind, and not the time it stayed behind", () => {
    const stopped = pause(resume(0), 40 * SECOND);
    expect(stopped.ms).toBe(40 * SECOND);
    expect(stopped.clock).toEqual(STOPPED);
    // 戻った時刻から数える
    const back = resume(30 * MINUTE);
    expect(operate(back, 30 * MINUTE + 5 * SECOND).ms).toBe(5 * SECOND);
    // 止まっているものをもう一度止めても、二重に数えない
    expect(pause(stopped.clock, 90 * SECOND).ms).toBe(0);
  });

  it("does not count when the window was left alone past the limit and then closed", () => {
    expect(pause(resume(0), IDLE_LIMIT_MS + SECOND).ms).toBe(0);
  });

  it("does not count a clock that went backwards or is not a number", () => {
    expect(operate(resume(10 * SECOND), 5 * SECOND).ms).toBe(0);
    expect(operate(resume(0), Number.NaN).ms).toBe(0);
    expect(pause(resume(Number.NaN), 5).ms).toBe(0);
  });
});

describe("the local day", () => {
  it("is the date the reader saw, in this device's time zone, at that moment", () => {
    expect(localDay(new Date(2026, 0, 1, 0, 0, 0, 0))).toBe("2026-01-01");
    expect(localDay(new Date(2026, 0, 1, 23, 59, 59, 999))).toBe("2026-01-01");
    expect(localDay(new Date(2026, 0, 2, 0, 0, 0, 0))).toBe("2026-01-02");
    expect(localDay(new Date(2024, 1, 29, 12))).toBe("2024-02-29");
    expect(localDay(new Date(2026, 11, 31, 23, 59))).toBe("2026-12-31");
    expect(localDay(new Date(2026, 8, 5))).toBe("2026-09-05");
  });
});

describe("finishing a book", () => {
  /** (progress, finished, day?) の列を順に見て、数えた位置の番号を返す */
  function run(start: FinishTracker, steps: [number, boolean, string?][]) {
    let tracker = start;
    const counted: number[] = [];
    steps.forEach(([progress, finished, day], index) => {
      const result = observePosition(tracker, progress, finished, day);
      tracker = result.tracker;
      if (result.counted) counted.push(index);
    });
    return { tracker, counted };
  }

  it("counts the first time the last page is reached", () => {
    const { counted, tracker } = run(startTracking(null), [[0, false], [0.5, false], [0.99, false], [1, true, "2026-03-10"]]);
    expect(counted).toEqual([3]);
    expect(tracker).toEqual({ finishes: 1, lastFinishDay: "2026-03-10", restarted: false, atEnd: true });
  });

  it("counts a read-through once however often the last pages are flipped back and forth", () => {
    const { counted } = run(startTracking(null), [
      [0.9, false],
      [1, true],
      [0.98, false],
      [1, true],
      [0.97, false],
      [0.6, false],
      [1, true],
    ]);
    expect(counted).toEqual([1]);
  });

  it("counts again after the book is read again from the first half", () => {
    const { counted } = run(startTracking(null), [
      [1, true],
      [0.2, false],
      [0.7, false],
      [1, true],
      [0.99, false],
      [1, true],
      [0.1, false],
      [1, true],
    ]);
    expect(counted).toEqual([0, 3, 7]);
  });

  it("treats exactly the middle as still the same read-through", () => {
    expect(RESTART_BELOW).toBe(0.5);
    const { counted } = run(startTracking({ finishes: 1, restarted: false }), [[0.5, false], [1, true]]);
    expect(counted).toEqual([]);
    const again = run(startTracking({ finishes: 1, restarted: false }), [[0.4999, false], [1, true]]);
    expect(again.counted).toEqual([1]);
  });

  it("remembers across sessions whether the book was read again from the first half", () => {
    // 閉じる前に前半へ戻っていた: 開き直して最後へ着けば、新しい 1 回
    const restarted = run(startTracking({ finishes: 2, restarted: true }), [[0.8, false], [1, true]]);
    expect(restarted.counted).toEqual([1]);
    // 戻っていなかった: 開き直して最後のページを行き来しても数えない
    const same = run(startTracking({ finishes: 2, restarted: false }), [[0.98, false], [1, true]]);
    expect(same.counted).toEqual([]);
  });

  it("does not ask to remember 'restarted' for a book that was never finished", () => {
    const { tracker } = run(startTracking(null), [[0, false], [0.2, false]]);
    expect(tracker.restarted).toBe(false);
  });

  it("does not count a book that is opened already at its end only once more", () => {
    // 開いたとき最後のページにいて (記録に読み終えた回がある)、そのままなら増えない
    const { counted } = run(startTracking({ finishes: 1, restarted: false }), [[1, true], [1, true]]);
    expect(counted).toEqual([]);
  });

  it("counts at most once per day even when returning to the first half and reaching the end again", () => {
    const { counted, tracker } = run(startTracking(null), [
      [1, true, "2026-03-10"],
      [0.1, false, "2026-03-10"],
      [1, true, "2026-03-10"],
      // 翌日に前半へ戻らず末尾を行き来しても増えない
      [0.95, false, "2026-03-11"],
      [1, true, "2026-03-11"],
      // 翌日に前半から読み直して末尾へ着けば新しい 1 回として数える
      [0.2, false, "2026-03-11"],
      [1, true, "2026-03-11"],
    ]);
    expect(counted).toEqual([0, 6]);
    expect(tracker).toEqual({ finishes: 2, lastFinishDay: "2026-03-11", restarted: false, atEnd: true });
  });
});
