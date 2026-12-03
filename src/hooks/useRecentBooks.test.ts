// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RecentBook } from "../api";
import { act, cleanup, renderHook } from "../testing/render";

const api = {
  listRecentBooks: vi.fn<() => Promise<RecentBook[]>>(),
  pullRecentBooks: vi.fn<() => Promise<boolean>>(),
  forgetRecentBook: vi.fn<(path: string, forgottenAt: string) => Promise<void>>(),
};
vi.mock("../api", () => ({
  listRecentBooks: () => api.listRecentBooks(),
  pullRecentBooks: () => api.pullRecentBooks(),
  forgetRecentBook: (path: string, at: string) => api.forgetRecentBook(path, at),
}));

const { useRecentBooks } = await import("./useRecentBooks");

const book = (path: string, lastReadAt = "2026-09-01T00:00:00.000Z"): RecentBook => ({
  path,
  title: path,
  author: "",
  authors: [],
  progress: 0.5,
  finished: false,
  lastReadAt,
  missing: false,
});

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  api.forgetRecentBook.mockResolvedValue();
});

afterEach(cleanup);

describe("useRecentBooks", () => {
  it("shows this computer's list at once, then again once other computers were caught up with", async () => {
    let pulled!: (changed: boolean) => void;
    api.listRecentBooks.mockResolvedValueOnce([book("/a.epub")]).mockResolvedValueOnce([book("/b.epub"), book("/a.epub")]);
    api.pullRecentBooks.mockReturnValue(new Promise((resolve) => (pulled = resolve)));
    const { result } = renderHook(() => useRecentBooks(true));
    await act(async () => {});
    expect(result.current.books.map((b) => b.path)).toEqual(["/a.epub"]);
    await act(async () => pulled(true));
    await vi.waitFor(() => expect(result.current.books.map((b) => b.path)).toEqual(["/b.epub", "/a.epub"]));
  });

  it("does not list again when nothing came from other computers, nor at all while a book is open", async () => {
    api.listRecentBooks.mockResolvedValue([book("/a.epub")]);
    api.pullRecentBooks.mockResolvedValue(false);
    renderHook(() => useRecentBooks(true));
    await act(async () => {});
    expect(api.listRecentBooks).toHaveBeenCalledTimes(1);
    cleanup();
    api.listRecentBooks.mockClear();
    renderHook(() => useRecentBooks(false));
    await act(async () => {});
    expect(api.listRecentBooks).not.toHaveBeenCalled();
  });

  it("shows an empty list when the list cannot be read", async () => {
    api.listRecentBooks.mockRejectedValue(new Error("unreadable"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { result } = renderHook(() => useRecentBooks(true));
    await act(async () => {});
    expect(result.current.books).toEqual([]);
    expect(api.pullRecentBooks).not.toHaveBeenCalled();
  });

  it("forgets a book at once, stamped after it was last read even on a clock that runs ahead", async () => {
    const future = new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString();
    api.listRecentBooks.mockResolvedValue([book("/a.epub", future), book("/b.epub")]);
    api.pullRecentBooks.mockResolvedValue(false);
    const { result } = renderHook(() => useRecentBooks(true));
    await act(async () => {});
    await act(() => result.current.forget("/a.epub"));
    expect(result.current.books.map((b) => b.path)).toEqual(["/b.epub"]);
    const [path, forgottenAt] = api.forgetRecentBook.mock.calls[0];
    expect(path).toBe("/a.epub");
    expect(forgottenAt > future).toBe(true);
  });
});
