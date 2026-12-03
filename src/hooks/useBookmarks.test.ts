// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_BOOKMARKS, type Bookmark } from "../reader/bookmarks";
import { initialBookState, type BookState } from "../reader/types";
import type { EpubBookInfo } from "../types/epub";
import { act, cleanup, renderHook } from "../testing/render";
import { useBookmarks, type BookmarkContext } from "./useBookmarks";

const spine = [0, 1, 2].map((i) => ({ id: `c${i}`, href: `text/c${i}.xhtml`, linear: true, properties: [] }));
const toc = [
  { id: "t0", label: "第一章", href: "text/c0.xhtml", children: [] },
  { id: "t2", label: "第三章", href: "text/c2.xhtml", children: [] },
];
const book: BookState = {
  ...initialBookState,
  bookInfo: { spine, toc, total_chapters: 3 } as unknown as EpubBookInfo,
  toc,
};

function setup(saved: Bookmark[] = []) {
  const save = vi.fn<(bookmarks: Bookmark[]) => void>();
  const onFull = vi.fn();
  const ctx: { current: BookmarkContext } = {
    current: {
      book,
      position: { chapterIndex: 0, page: 1, totalPages: 4, textRange: { start: 80, end: 160 } },
      iframes: [],
      pageCounts: [4, 6, 2],
      insets: { top: 32, right: 32, bottom: 32, left: 32 },
    },
  };
  const { result } = renderHook(() => useBookmarks(ctx, save, onFull));
  if (saved.length > 0) act(() => result.current.restore(saved, toc, spine));
  const at = (chapterIndex: number, page: number) => {
    ctx.current.position = { chapterIndex, page, totalPages: 4, textRange: { start: page * 80, end: page * 80 + 80 } };
  };
  return { ctx, save, onFull, result, at };
}

function saved(id: string, chapterIndex: number, pageInChapter: number): Bookmark {
  return { id, chapterIndex, pageInChapter, label: "", excerpt: "", page: 0, progress: 0, createdAt: "2026-01-01T00:00:00Z" };
}

afterEach(cleanup);

describe("useBookmarks", () => {
  it("marks the page being read, with where it is, and takes the mark off again", () => {
    const { save, result } = setup();
    act(() => result.current.toggle());
    const [mark] = result.current.bookmarks;
    expect(mark).toMatchObject({
      chapterIndex: 0,
      pageInChapter: 1,
      chapterProgress: 0.25,
      chapterTextOffset: 80,
      label: "第一章",
      // 本全体の 12 ページのうち 2 ページ目
      page: 2,
    });
    expect(mark.id).toMatch(/^bm-[a-z0-9]+-[a-z0-9]+$/);
    expect(save).toHaveBeenLastCalledWith([mark]);

    act(() => result.current.toggle());
    expect(result.current.bookmarks).toEqual([]);
    expect(save).toHaveBeenLastCalledWith([]);
  });

  it("keeps the marks in reading order", () => {
    const { result, at } = setup();
    at(2, 0);
    act(() => result.current.toggle());
    at(0, 3);
    act(() => result.current.toggle());
    expect(result.current.bookmarks.map((b) => [b.chapterIndex, b.pageInChapter])).toEqual([
      [0, 3],
      [2, 0],
    ]);
  });

  it("writes a note on a page, which marks it, but an empty note marks nothing", () => {
    const { save, result } = setup();
    act(() => result.current.saveNote("   "));
    expect(result.current.bookmarks).toEqual([]);
    expect(save).not.toHaveBeenCalled();

    act(() => result.current.saveNote("書き出しが有名"));
    const [mark] = result.current.bookmarks;
    expect(mark.note).toBe("書き出しが有名");

    act(() => result.current.saveNote("書き直した", mark.id));
    expect(result.current.bookmarks[0].note).toBe("書き直した");
    act(() => result.current.remove(mark.id));
    expect(result.current.bookmarks).toEqual([]);
  });

  it("does not drop a mark to make room, and says the list is full", () => {
    const full = Array.from({ length: MAX_BOOKMARKS }, (_, i) => saved(`bm-${i}`, 1, i));
    const { save, onFull, result } = setup(full);
    act(() => result.current.toggle());
    expect(onFull).toHaveBeenCalledTimes(1);
    expect(result.current.bookmarks).toHaveLength(MAX_BOOKMARKS);
    act(() => result.current.saveNote("入らないメモ"));
    expect(onFull).toHaveBeenCalledTimes(2);
    expect(save).not.toHaveBeenCalled();
  });

  it("starts from the saved marks, named by this book's contents, without writing them", () => {
    const { save, result } = setup([saved("b", 2, 0), saved("a", 0, 2)]);
    expect(result.current.bookmarks.map((b) => [b.id, b.label])).toEqual([
      ["a", "第一章"],
      ["b", "第三章"],
    ]);
    expect(save).not.toHaveBeenCalled();
    act(() => result.current.clear());
    expect(result.current.bookmarks).toEqual([]);
  });

  it("does nothing before a book is open", () => {
    const { ctx, save, result } = setup();
    ctx.current.book = initialBookState;
    act(() => result.current.toggle());
    act(() => result.current.saveNote("メモ"));
    expect(result.current.bookmarks).toEqual([]);
    expect(save).not.toHaveBeenCalled();
  });
});
