// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BookAnnotations, Bookmark } from "../reader/annotations";
import { cleanup, renderHook } from "../testing/render";

const saveAnnotations = vi.fn<(entry: BookAnnotations) => Promise<void>>();
vi.mock("../api", () => ({ saveAnnotations: (entry: BookAnnotations) => saveAnnotations(entry) }));

const { useAnnotations } = await import("./useAnnotations");

const book = { path: "/books/猫.epub", identifier: "urn:uuid:1", fingerprint: "v1-10-abc", title: "猫", author: "漱石" };

function bookmark(id: string): Bookmark {
  return { id, chapterIndex: 0, pageInChapter: 0, label: "", excerpt: "", page: 1, progress: 0, createdAt: "2026-01-01T00:00:00Z" };
}

/** 書き込みが済むまで待つ (行列の Promise を回す) */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  cleanup();
  saveAnnotations.mockReset();
});

describe("useAnnotations", () => {
  it("writes one change after another, in the order they were made", async () => {
    const written: string[][] = [];
    let release!: () => void;
    // 最初の書き込みは遅いディスク
    saveAnnotations.mockImplementationOnce(async (entry) => {
      await new Promise<void>((resolve) => (release = resolve));
      written.push(entry.bookmarks.map((b) => b.id));
    });
    saveAnnotations.mockImplementation(async (entry) => {
      written.push(entry.bookmarks.map((b) => b.id));
    });
    const { result } = renderHook(() => useAnnotations(vi.fn()));
    result.current.open(book, null);
    result.current.saveBookmarks([bookmark("a")]);
    result.current.saveBookmarks([bookmark("a"), bookmark("b")]);
    await settle();
    expect(written).toEqual([]);
    release();
    await settle();
    expect(written).toEqual([["a"], ["a", "b"]]);
  });

  it("settles when the writes in the queue are done", async () => {
    let release!: () => void;
    saveAnnotations.mockImplementationOnce(() => new Promise<void>((resolve) => (release = resolve)));
    saveAnnotations.mockResolvedValue();
    const { result } = renderHook(() => useAnnotations(vi.fn()));
    await result.current.settle();
    result.current.open(book, null);
    result.current.saveBookmarks([bookmark("a")]);
    result.current.saveBookmarks([bookmark("a"), bookmark("b")]);
    let settled = false;
    const settling = result.current.settle().then(() => (settled = true));
    await settle();
    expect(settled).toBe(false);
    release();
    await settling;
    expect(saveAnnotations).toHaveBeenCalledTimes(2);
  });

  it("remembers what was taken off, so another computer does not bring it back", async () => {
    saveAnnotations.mockResolvedValue();
    const { result } = renderHook(() => useAnnotations(vi.fn()));
    result.current.open(book, null);
    result.current.saveBookmarks([bookmark("a")]);
    result.current.saveBookmarks([]);
    await settle();
    const last = saveAnnotations.mock.calls.at(-1)![0];
    expect(last.bookmarks).toEqual([]);
    expect(last.deleted.map((d) => d.id)).toEqual(["a"]);
    expect(last.updatedAt).not.toBe("");
  });

  it("says so when a change could not be written", async () => {
    saveAnnotations.mockRejectedValue({ code: "annotationsFull" });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const onSaveFailed = vi.fn();
    const { result } = renderHook(() => useAnnotations(onSaveFailed));
    result.current.open(book, null);
    result.current.saveHighlights([]);
    await settle();
    expect(onSaveFailed).toHaveBeenCalledWith({ code: "annotationsFull" });
  });

  it("writes the record at once under the new path of a book that was moved", async () => {
    saveAnnotations.mockResolvedValue();
    const { result } = renderHook(() => useAnnotations(vi.fn()));
    const saved = { ...book, path: "/old/猫.epub", updatedAt: "2026-01-01T00:00:00Z", bookmarks: [bookmark("a")], highlights: [], deleted: [] };
    const record = result.current.open(book, saved);
    expect(record.path).toBe(book.path);
    await settle();
    expect(saveAnnotations).toHaveBeenCalledTimes(1);
    expect(saveAnnotations.mock.calls[0][0].path).toBe(book.path);

    // 同じ場所で見つけた本は書き直さない
    saveAnnotations.mockClear();
    result.current.open(book, { ...saved, path: book.path });
    await settle();
    expect(saveAnnotations).not.toHaveBeenCalled();
  });

  it("writes nothing for a book that is closed", async () => {
    const { result } = renderHook(() => useAnnotations(vi.fn()));
    result.current.saveBookmarks([bookmark("a")]);
    result.current.open(book, null);
    result.current.close();
    result.current.saveHighlights([]);
    await settle();
    expect(saveAnnotations).not.toHaveBeenCalled();
  });
});

describe("unsaved annotations", () => {
  it("keeps the changes for retry and reports the same failure only until a successful save", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    saveAnnotations.mockRejectedValue({ code: "recordsNewerVersion" });
    const failed = vi.fn();
    const { result, rerender } = renderHook(() => useAnnotations(failed));
    result.current.open(book, null);
    result.current.saveBookmarks([bookmark("a")]);
    await result.current.settle();
    rerender();
    expect(result.current.unsaved).toBe(true);
    result.current.saveBookmarks([bookmark("a"), bookmark("b")]);
    await result.current.settle();
    expect(failed).toHaveBeenCalledTimes(1);
    saveAnnotations.mockResolvedValue();
    result.current.retry();
    await result.current.settle();
    rerender();
    expect(result.current.unsaved).toBe(false);
    expect(saveAnnotations.mock.calls.at(-1)![0].bookmarks.map((b) => b.id)).toEqual(["a", "b"]);
    saveAnnotations.mockRejectedValue({ code: "recordsNewerVersion" });
    result.current.saveBookmarks([bookmark("a")]);
    await result.current.settle();
    expect(failed).toHaveBeenCalledTimes(2);
  });

  it("does not mark a different book as unsaved when the previous book's write fails late", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let reject!: (reason: unknown) => void;
    saveAnnotations.mockImplementationOnce(() => new Promise<void>((_, no) => { reject = no; }));
    const { result, rerender } = renderHook(() => useAnnotations(vi.fn()));
    result.current.open(book, null);
    result.current.saveBookmarks([bookmark("a")]);
    await settle();
    result.current.open({ ...book, path: "/other.epub" }, null);
    reject({ code: "annotationsNotWritable" });
    await result.current.settle();
    rerender();
    expect(result.current.unsaved).toBe(false);
  });
});
