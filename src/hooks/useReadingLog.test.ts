// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReadingLogDelta } from "../api";
import { FLUSH_AFTER_MS } from "../reader/readingLog";
import { cleanup, renderHook } from "../testing/render";

const recordReading = vi.fn<(delta: ReadingLogDelta) => Promise<void>>();
vi.mock("../api", () => ({ recordReading: (delta: ReadingLogDelta) => recordReading(delta) }));

const { useReadingLog } = await import("./useReadingLog");

const book = { path: "/books/猫.epub", identifier: "urn:uuid:1", fingerprint: "v1:6:da01564fe7117561", title: "猫", author: "漱石" };
const SECOND = 1000;
const MINUTE = 60_000;
const START = new Date(2026, 2, 10, 12, 0, 0);

const press = () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft" }));
const after = (ms: number) => vi.advanceTimersByTime(ms);
const sent = () => recordReading.mock.calls.map(([delta]) => delta);
const totalSeconds = () => sent().reduce((sum, delta) => sum + delta.seconds, 0);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
  recordReading.mockReset();
  recordReading.mockResolvedValue();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useReadingLog: time", () => {
  it("counts the time between operations and writes it when the window goes behind", () => {
    const { result } = renderHook(() => useReadingLog());
    result.current.openBook(book, null);
    press();
    after(20 * SECOND);
    press();
    after(25 * SECOND);
    press();
    expect(recordReading).not.toHaveBeenCalled();
    window.dispatchEvent(new Event("blur"));
    expect(sent()).toEqual([
      expect.objectContaining({ fingerprint: book.fingerprint, title: "猫", day: "2026-03-10", seconds: 45, chars: 0 }),
    ]);
  });

  it("does not count time while nothing is done for longer than the limit", async () => {
    const { result } = renderHook(() => useReadingLog());
    result.current.openBook(book, null);
    press();
    after(30 * SECOND);
    press();
    after(11 * MINUTE);
    press();
    after(10 * SECOND);
    press();
    await result.current.settle();
    expect(totalSeconds()).toBe(40);
  });

  it("does not count while the window is behind, only from when it comes back", async () => {
    const { result } = renderHook(() => useReadingLog());
    result.current.openBook(book, null);
    press();
    after(20 * SECOND);
    window.dispatchEvent(new Event("blur"));
    after(5 * MINUTE);
    window.dispatchEvent(new Event("focus"));
    after(10 * SECOND);
    press();
    await result.current.settle();
    expect(totalSeconds()).toBe(30);
  });

  it("does not count while the document is hidden", async () => {
    const { result } = renderHook(() => useReadingLog());
    result.current.openBook(book, null);
    press();
    after(15 * SECOND);
    const visibility = vi.spyOn(document, "visibilityState", "get");
    visibility.mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(totalSeconds()).toBe(15);
    after(20 * MINUTE);
    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    visibility.mockRestore();
    press();
    await result.current.settle();
    expect(totalSeconds()).toBe(15);
  });

  it("writes what it holds when the book is closed or another is opened, and when the window closes", async () => {
    const { result } = renderHook(() => useReadingLog());
    result.current.openBook(book, null);
    press();
    after(10 * SECOND);
    press();
    result.current.openBook({ ...book, fingerprint: "v1:3:00000000000000bb", title: "こころ" }, null);
    expect(sent().map((delta) => [delta.title, delta.seconds])).toEqual([["猫", 10]]);
    press();
    after(7 * SECOND);
    press();
    await result.current.settle();
    expect(sent().map((delta) => [delta.title, delta.seconds])).toEqual([["猫", 10], ["こころ", 7]]);
    result.current.closeBook();
    expect(recordReading).toHaveBeenCalledTimes(2);
  });

  it("writes a minute's worth without waiting for the window to go, so a forced quit loses little", () => {
    const { result } = renderHook(() => useReadingLog());
    result.current.openBook(book, null);
    press();
    after(30 * SECOND);
    press();
    expect(recordReading).not.toHaveBeenCalled();
    after(FLUSH_AFTER_MS);
    expect(totalSeconds()).toBe(30);
  });

  it("splits time at midnight, each part on its own day", async () => {
    vi.setSystemTime(new Date(2026, 2, 10, 23, 59, 50));
    const { result } = renderHook(() => useReadingLog());
    result.current.openBook(book, null);
    press();
    after(5 * SECOND);
    press();
    after(10 * SECOND);
    press();
    await result.current.settle();
    expect(sent().map((delta) => [delta.day, delta.seconds])).toEqual([
      ["2026-03-10", 5],
      ["2026-03-11", 10],
    ]);
  });

  it("keeps the seconds a sub-second operation gap leaves over", async () => {
    const { result } = renderHook(() => useReadingLog());
    result.current.openBook(book, null);
    press();
    for (let i = 0; i < 10; i++) {
      after(400);
      press();
    }
    await result.current.settle();
    expect(totalSeconds()).toBe(4);
  });

  it("writes nothing for a book without a fingerprint, or before a book is open", async () => {
    const { result } = renderHook(() => useReadingLog());
    press();
    after(5 * SECOND);
    press();
    result.current.openBook({ ...book, fingerprint: "" }, null);
    press();
    after(5 * SECOND);
    press();
    await result.current.settle();
    expect(recordReading).not.toHaveBeenCalled();
  });

  it("counts the characters of the pages read", async () => {
    const { result } = renderHook(() => useReadingLog());
    result.current.openBook(book, null);
    result.current.pageRead(400);
    result.current.pageRead(350.7);
    result.current.pageRead(0);
    await result.current.settle();
    expect(sent()).toEqual([expect.objectContaining({ chars: 750, seconds: 0 })]);
  });

  it("keeps what could not be written and sends it with the next, and tells the reader once", async () => {
    const failed = vi.fn();
    recordReading.mockRejectedValueOnce({ code: "readingLogNotSaved" });
    const { result } = renderHook(() => useReadingLog(failed));
    result.current.openBook(book, null);
    press();
    after(10 * SECOND);
    press();
    await result.current.settle();
    expect(failed).toHaveBeenCalledTimes(1);
    press();
    after(5 * SECOND);
    press();
    await result.current.settle();
    expect(sent().map((delta) => delta.seconds)).toEqual([10, 10, 5]);
    expect(failed).toHaveBeenCalledTimes(1);
  });
});

describe("useReadingLog: finishing", () => {
  it("writes a finish at once, once per read-through", async () => {
    const { result } = renderHook(() => useReadingLog());
    result.current.openBook(book, null);
    result.current.observe(0.5, false);
    result.current.observe(1, true);
    expect(sent()).toHaveLength(1);
    expect(sent()[0].finishes).toEqual([{ at: START.toISOString(), day: "2026-03-10" }]);
    result.current.observe(0.97, false);
    result.current.observe(1, true);
    await result.current.settle();
    expect(sent()).toHaveLength(1);
  });

  it("writes that the book was read again from the first half, so it counts after the book is closed", async () => {
    const { result } = renderHook(() => useReadingLog());
    result.current.openBook(book, { finishes: 1, restarted: false });
    result.current.observe(0.1, false);
    await result.current.settle();
    expect(sent()).toEqual([expect.objectContaining({ restarted: true, finishes: [], seconds: 0 })]);
    result.current.openBook(book, { finishes: 1, restarted: true });
    result.current.observe(1, true);
    expect(sent()[1]).toEqual(expect.objectContaining({ restarted: false, finishes: [expect.anything()] }));
  });

  it("writes nothing for a book that is only opened and looked at", async () => {
    const { result } = renderHook(() => useReadingLog());
    result.current.openBook(book, null);
    result.current.observe(0, false);
    result.current.observe(0.01, false);
    await result.current.settle();
    expect(recordReading).not.toHaveBeenCalled();
  });

  it("records at most one finish per day even after reopening and jumping from the beginning to the end", async () => {
    const { result } = renderHook(() => useReadingLog());
    result.current.openBook(book, { finishes: 1, restarted: false, lastFinishDay: "2026-03-10" });
    result.current.observe(0, false);
    result.current.observe(1, true);
    await result.current.settle();
    expect(recordReading).not.toHaveBeenCalled();

    // 翌日になって前半から末尾へ着けば新しく 1 回記録する
    after(24 * 60 * 60 * 1000);
    result.current.observe(0.1, false);
    result.current.observe(1, true);
    await result.current.settle();
    expect(sent()).toHaveLength(1);
    expect(sent()[0].finishes).toEqual([expect.objectContaining({ day: "2026-03-11" })]);
  });
});
