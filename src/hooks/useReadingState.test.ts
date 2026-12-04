// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SAVE_DELAY_MS, type BookReadingState, type ReadingPosition } from "../reader/readingState";
import { cleanup, renderHook } from "../testing/render";

const saveReadingState = vi.fn<(entry: BookReadingState) => Promise<void>>();
vi.mock("../api", () => ({ saveReadingState: (entry: BookReadingState) => saveReadingState(entry) }));

const { useReadingState } = await import("./useReadingState");

const book = { path: "/books/猫.epub", identifier: "urn:uuid:1", fingerprint: "v1-10-abc", title: "猫", author: "漱石" };
const at = (pageInChapter: number, chapterIndex = 0): ReadingPosition => ({
  chapterIndex,
  pageInChapter,
  chapterProgress: pageInChapter / 10,
  progress: (chapterIndex * 10 + pageInChapter) / 100,
  finished: false,
});
const written = () => saveReadingState.mock.calls.map(([entry]) => [entry.path, entry.chapterIndex, entry.pageInChapter]);

beforeEach(() => {
  vi.useFakeTimers();
  saveReadingState.mockReset();
  saveReadingState.mockResolvedValue();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useReadingState", () => {
  it("gathers the pages turned in a short while into one write", () => {
    const { result } = renderHook(() => useReadingState());
    result.current.openBook(book, null);
    for (let page = 1; page <= 20; page++) result.current.updatePosition(at(page));
    expect(saveReadingState).not.toHaveBeenCalled();
    vi.advanceTimersByTime(SAVE_DELAY_MS);
    expect(written()).toEqual([["/books/猫.epub", 0, 20]]);
  });

  it("does not write what did not change, or before a book is open", () => {
    const { result } = renderHook(() => useReadingState());
    result.current.updatePosition(at(3));
    result.current.openBook(book, { ...emptyState(), chapterIndex: 0, pageInChapter: 3, chapterProgress: 0.3, progress: 0.03 });
    result.current.updatePosition(at(3));
    vi.advanceTimersByTime(SAVE_DELAY_MS * 2);
    expect(saveReadingState).not.toHaveBeenCalled();
  });

  it("writes the last book's place at once when another book is opened, or the book is closed", () => {
    const { result } = renderHook(() => useReadingState());
    result.current.openBook(book, null);
    result.current.updatePosition(at(4));
    const other = { ...book, path: "/books/こころ.epub", title: "こころ" };
    result.current.openBook(other, null);
    expect(written()).toEqual([["/books/猫.epub", 0, 4]]);
    result.current.updatePosition(at(2, 1));
    result.current.closeBook();
    expect(written()).toEqual([
      ["/books/猫.epub", 0, 4],
      ["/books/こころ.epub", 1, 2],
    ]);
    vi.advanceTimersByTime(SAVE_DELAY_MS * 2);
    expect(saveReadingState).toHaveBeenCalledTimes(2);
  });

  it("writes before the window goes", () => {
    const { result } = renderHook(() => useReadingState());
    result.current.openBook(book, null);
    result.current.updatePosition(at(7));
    window.dispatchEvent(new Event("pagehide"));
    expect(written()).toEqual([["/books/猫.epub", 0, 7]]);
  });

  it("settles by writing what it holds and waiting for the write, so the window can close", async () => {
    let finish!: () => void;
    saveReadingState.mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)));
    const { result } = renderHook(() => useReadingState());
    result.current.openBook(book, null);
    result.current.updatePosition(at(7));
    // 貯める時間を待たずに書く
    let settled = false;
    const settling = result.current.settle().then(() => (settled = true));
    expect(written()).toEqual([["/books/猫.epub", 0, 7]]);
    await Promise.resolve();
    expect(settled).toBe(false);
    finish();
    await settling;
    expect(settled).toBe(true);
    // 書いたものを、時間が来てもう 1 度書かない
    vi.advanceTimersByTime(SAVE_DELAY_MS * 2);
    expect(saveReadingState).toHaveBeenCalledTimes(1);
  });

  it("settles at once when there is nothing to write, and when the write fails", async () => {
    const { result } = renderHook(() => useReadingState());
    await result.current.settle();
    expect(saveReadingState).not.toHaveBeenCalled();
    saveReadingState.mockRejectedValue({ code: "stateNotSaved" });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    result.current.openBook(book, null);
    result.current.updatePosition(at(2));
    await expect(result.current.settle()).resolves.toBeUndefined();
    expect(logged).toHaveBeenCalled();
  });

  it("keeps reading when the place cannot be written", async () => {
    saveReadingState.mockRejectedValue({ code: "stateNotSaved" });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const { result } = renderHook(() => useReadingState());
    result.current.openBook(book, null);
    result.current.updatePosition(at(1));
    vi.advanceTimersByTime(SAVE_DELAY_MS);
    await vi.waitFor(() => expect(logged).toHaveBeenCalled());
    result.current.updatePosition(at(2));
    vi.advanceTimersByTime(SAVE_DELAY_MS);
    expect(saveReadingState).toHaveBeenCalledTimes(2);
  });
});

function emptyState(): BookReadingState {
  return {
    path: book.path,
    identifier: book.identifier,
    fingerprint: book.fingerprint,
    title: book.title,
    author: book.author,
    chapterIndex: 0,
    pageInChapter: 0,
    progress: 0,
    finished: false,
    lastReadAt: "2026-01-01T00:00:00Z",
  } as BookReadingState;
}

describe("reading position failures", () => {
  it("reports a reason once, reports a different reason, and rearms after saving", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    saveReadingState.mockRejectedValue({ code: "recordsNewerVersion" });
    const failed = vi.fn();
    const { result } = renderHook(() => useReadingState(failed));
    result.current.openBook(book, null);
    for (let page = 1; page <= 3; page++) {
      result.current.updatePosition(at(page));
      await result.current.settle();
    }
    expect(failed).toHaveBeenCalledTimes(1);
    saveReadingState.mockRejectedValue({ code: "stateNotWritable" });
    result.current.updatePosition(at(4));
    await result.current.settle();
    expect(failed).toHaveBeenCalledTimes(2);
    // 同じ位置でも、前に断られた書き込みはもう一度試せる
    saveReadingState.mockResolvedValue();
    await result.current.settle();
    expect(saveReadingState).toHaveBeenCalledTimes(5);
    saveReadingState.mockRejectedValue({ code: "stateNotWritable" });
    result.current.updatePosition(at(5));
    await result.current.settle();
    expect(failed).toHaveBeenCalledTimes(3);
  });
});


describe("reading position write timing", () => {
  it("writes within half a second of the first change even while pages keep turning", async () => {
    expect(SAVE_DELAY_MS).toBe(500);
    const { result } = renderHook(() => useReadingState());
    result.current.openBook(book, null);
    result.current.updatePosition(at(1));
    await vi.advanceTimersByTimeAsync(300);
    result.current.updatePosition(at(2));
    await vi.advanceTimersByTimeAsync(199);
    expect(saveReadingState).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(written()).toEqual([[book.path, 0, 2]]);
    result.current.updatePosition(at(3));
    await vi.advanceTimersByTimeAsync(500);
    expect(written()).toEqual([[book.path, 0, 2], [book.path, 0, 3]]);
  });

  it("flushes on blur or becoming hidden, without writing unchanged data again", async () => {
    const { result } = renderHook(() => useReadingState());
    result.current.openBook(book, null);
    result.current.updatePosition(at(1));
    window.dispatchEvent(new Event("blur"));
    expect(written()).toEqual([[book.path, 0, 1]]);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(saveReadingState).toHaveBeenCalledTimes(1);
    result.current.updatePosition(at(2));
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(saveReadingState).toHaveBeenCalledTimes(1);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(written()).toEqual([[book.path, 0, 1], [book.path, 0, 2]]);
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    expect(saveReadingState).toHaveBeenCalledTimes(2);
  });
});
