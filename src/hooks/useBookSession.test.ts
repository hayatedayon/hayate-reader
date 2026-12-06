// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initialBookState, type BookState } from "../reader/types";
import { act, cleanup as cleanupRender, renderHook } from "../testing/render";
import type { BookSessionContext } from "./useBookSession";
import type { ChapterContent, EpubBookInfo } from "../types/epub";

const api = {
  beginBookClient: vi.fn<() => Promise<number>>(),
  openBook: vi.fn<(path: string, requestSeq?: number, clientId?: number) => Promise<EpubBookInfo>>(),
  closeBook: vi.fn<(path: string, openId?: number, requestSeq?: number, clientId?: number) => Promise<void>>(),
  getChapter: vi.fn<(path: string, index: number) => Promise<ChapterContent>>(),
  openBookRecords: vi.fn(),
};

vi.mock("../api", () => ({
  beginBookClient: () => api.beginBookClient(),
  openBook: (path: string, requestSeq?: number, clientId?: number) => api.openBook(path, requestSeq, clientId),
  closeBook: (path: string, openId?: number, requestSeq?: number, clientId?: number) =>
    api.closeBook(path, openId, requestSeq, clientId),
  getChapter: (path: string, index: number) => api.getChapter(path, index),
  openBookRecords: (opened: unknown) => api.openBookRecords(opened),
}));

vi.mock("../bookSettings", () => ({
  loadBookSettings: vi.fn(async () => ({
    writingMode: null,
    reversePageDirection: false,
    spreadShift: false,
    fixedView: null,
  })),
}));

const { useBookSession } = await import("./useBookSession");

function makeBookInfo(title: string, openId = 1): EpubBookInfo {
  return {
    metadata: {
      title,
      author: "Author",
      authors: [{ name: "Author", role: "" }],
      language: "ja",
      publisher: "",
      description: "",
      direction: "ltr",
      writing_mode: "horizontal-tb",
      identifier: `id-${title}`,
      modified: "",
      layout: "Reflowable",
      spread: "Auto",
      flow: "Paginated",
      viewport_width: null,
      viewport_height: null,
      cover_id: null,
    },
    toc: [],
    spine: [{ id: "c0", href: "c0.xhtml", linear: true, properties: [] }],
    total_chapters: 1,
    validation_messages: [],
    fingerprint: `fp-${title}`,
    open_id: openId,
  };
}

function makeContext(initialPath: string): {
  ctxRef: { current: BookSessionContext };
  setBook: ReturnType<typeof vi.fn<(state: BookState) => void>>;
} {
  let book: BookState = {
    ...initialBookState,
    bookPath: initialPath,
    title: initialPath,
    bookInfo: initialPath ? makeBookInfo(initialPath) : null,
  };
  const setBook = vi.fn<(state: BookState) => void>((next) => {
    book = next;
  });
  const ctx: BookSessionContext = {
    get book() {
      return book;
    },
    setBook,
    setPosition: vi.fn(),
    iframes: [],
    setIframes: vi.fn(),
    setNavState: vi.fn(),
    setLoadingState: vi.fn(),
    setChapterError: vi.fn(),
    showLocation: vi.fn(async () => {}),
    invalidateLocation: vi.fn(),
    reading: { openBook: vi.fn(), closeBook: vi.fn() },
    readingLog: { openBook: vi.fn(), closeBook: vi.fn() },
    annotations: {
      open: vi.fn((opened) => ({
        path: opened.path,
        identifier: opened.identifier,
        fingerprint: opened.fingerprint,
        title: opened.title,
        author: opened.author,
        authors: opened.authors,
        updatedAt: "",
        bookmarks: [],
        highlights: [],
        deleted: [],
      })),
      close: vi.fn(),
    },
    restoreBookmarks: vi.fn(),
    restoreHighlights: vi.fn(),
    clearBookmarks: vi.fn(),
    clearHighlights: vi.fn(),
    resetHistory: vi.fn(),
    resetViews: vi.fn(),
    resetPageZoom: vi.fn(),
    resetScroll: vi.fn(),
    resetLoader: vi.fn(),
    cacheChapter: vi.fn(),
    resetPageCounts: vi.fn(),
  };
  return { ctxRef: { current: ctx }, setBook };
}

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  api.beginBookClient.mockResolvedValue(1);
  api.closeBook.mockResolvedValue();
  api.openBook.mockImplementation(async (path) => makeBookInfo(path));
  api.getChapter.mockResolvedValue({
    id: "c0",
    href: "c0.xhtml",
    content: "<p>hello</p>",
  });
  api.openBookRecords.mockResolvedValue({ state: null, annotations: null, readingLog: null });
});

afterEach(cleanupRender);

describe("useBookSession", () => {
  it("does not reset a newly opened book when an earlier cleanup finishes later", async () => {
    let finishCloseOld!: () => void;
    api.closeBook.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishCloseOld = resolve;
        })
    );
    const { ctxRef, setBook } = makeContext("/old.epub");
    const { result } = renderHook(() => useBookSession(ctxRef));
    await act(async () => {});

    const seqBeforeClose = result.current.getSessionSeq();
    let cleanupDone!: Promise<boolean>;
    await act(async () => {
      cleanupDone = result.current.cleanup(seqBeforeClose);
    });

    // 閉じている最中に別の本を開く
    await act(async () => {
      await result.current.loadBook("/new.epub");
    });
    expect(ctxRef.current.book.bookPath).toBe("/new.epub");
    setBook.mockClear();

    // 古い closeBook が完了しても、新しい本の画面を初期化しない
    let closed!: boolean;
    await act(async () => {
      finishCloseOld();
      closed = await cleanupDone;
    });
    expect(closed).toBe(false);
    expect(setBook).not.toHaveBeenCalled();
    expect(ctxRef.current.book.bookPath).toBe("/new.epub");
  });

  it("skips cleanup when expectedSeq was already superseded before cleanup starts", async () => {
    const { ctxRef, setBook } = makeContext("/old.epub");
    const { result } = renderHook(() => useBookSession(ctxRef));

    const staleSeq = result.current.getSessionSeq();
    await act(async () => {
      await result.current.loadBook("/new.epub");
    });
    setBook.mockClear();
    api.closeBook.mockClear();

    let closed!: boolean;
    await act(async () => {
      closed = await result.current.cleanup(staleSeq);
    });
    expect(closed).toBe(false);
    expect(api.closeBook).not.toHaveBeenCalled();
    expect(setBook).not.toHaveBeenCalled();
    expect(ctxRef.current.book.bookPath).toBe("/new.epub");
  });

  it("resets the book state and returns true when cleanup is not superseded", async () => {
    const { ctxRef } = makeContext("/old.epub");
    const { result } = renderHook(() => useBookSession(ctxRef));

    const seq = result.current.getSessionSeq();
    let closed!: boolean;
    await act(async () => {
      closed = await result.current.cleanup(seq);
    });
    expect(closed).toBe(true);
    expect(api.closeBook).toHaveBeenCalledWith("/old.epub", 1, expect.any(Number), 1);
    expect(ctxRef.current.book).toEqual(initialBookState);
  });

  it("passes the previous open_id when closing so reopening the same path cannot close the new instance", async () => {
    let finishCloseOld!: () => void;
    api.closeBook.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishCloseOld = resolve;
        })
    );
    api.openBook.mockResolvedValueOnce(makeBookInfo("/same.epub", 2));
    const { ctxRef } = makeContext("/same.epub");
    const { result } = renderHook(() => useBookSession(ctxRef));
    await act(async () => {});

    const seqBeforeClose = result.current.getSessionSeq();
    let cleanupDone!: Promise<boolean>;
    await act(async () => {
      cleanupDone = result.current.cleanup(seqBeforeClose);
    });
    expect(api.closeBook).toHaveBeenCalledWith("/same.epub", 1, expect.any(Number), 1);

    await act(async () => {
      await result.current.loadBook("/same.epub");
    });
    expect(ctxRef.current.book.bookInfo?.open_id).toBe(2);

    let closed!: boolean;
    await act(async () => {
      finishCloseOld();
      closed = await cleanupDone;
    });
    expect(closed).toBe(false);
    expect(ctxRef.current.book.bookInfo?.open_id).toBe(2);
  });

  it("passes monotonic requestSeq and clientId to openBook and skips closeBook when an out-of-order open was rejected (open_id === 0)", async () => {
    let finishFirstOpen!: (info: EpubBookInfo) => void;
    api.openBook
      .mockImplementationOnce(
        () =>
          new Promise<EpubBookInfo>((resolve) => {
            finishFirstOpen = resolve;
          })
      )
      .mockResolvedValueOnce(makeBookInfo("/same.epub", 2));

    const { ctxRef } = makeContext("");
    const { result } = renderHook(() => useBookSession(ctxRef));
    await act(async () => {});

    let firstLoad!: Promise<void>;
    await act(async () => {
      firstLoad = result.current.loadBook("/same.epub");
    });
    await act(async () => {
      await result.current.loadBook("/same.epub");
    });
    const [, firstSeq, firstClientId] = api.openBook.mock.calls[0];
    const [, secondSeq, secondClientId] = api.openBook.mock.calls[1];
    expect(typeof firstSeq).toBe("number");
    expect(typeof secondSeq).toBe("number");
    expect(secondSeq!).toBeGreaterThan(firstSeq!);
    expect(firstClientId).toBe(1);
    expect(secondClientId).toBe(1);
    expect(ctxRef.current.book.bookInfo?.open_id).toBe(2);

    api.closeBook.mockClear();
    await act(async () => {
      finishFirstOpen(makeBookInfo("/same.epub", 0));
      await firstLoad;
    });
    expect(api.closeBook).not.toHaveBeenCalled();
    expect(ctxRef.current.book.bookInfo?.open_id).toBe(2);
  });

  it("does not call closeBook when a superseded openBook fails before registering an open_id", async () => {
    let failFirstOpen!: (err: Error) => void;
    api.openBook
      .mockImplementationOnce(
        () =>
          new Promise<EpubBookInfo>((_resolve, reject) => {
            failFirstOpen = reject;
          })
      )
      .mockResolvedValueOnce(makeBookInfo("/other.epub", 2));

    const { ctxRef } = makeContext("");
    const { result } = renderHook(() => useBookSession(ctxRef));

    let firstLoad!: Promise<void>;
    await act(async () => {
      firstLoad = result.current.loadBook("/same.epub");
    });
    await act(async () => {
      await result.current.loadBook("/other.epub");
    });
    api.closeBook.mockClear();

    await act(async () => {
      failFirstOpen(new Error("read failed"));
      await firstLoad;
    });
    // open_id を取得できていない失敗要求は closeBook を送らない (直後に同じパスを開き直しても消さない)
    expect(api.closeBook).not.toHaveBeenCalled();
    expect(ctxRef.current.book.bookPath).toBe("/other.epub");
  });
});
