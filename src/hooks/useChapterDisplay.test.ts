// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { initialBookState, type BookState, type ChapterView, type Locator, type NavPosition, type ReflowLayout } from "../reader/types";
import { cleanup, renderHook } from "../testing/render";
import type { ChapterContent, EpubBookInfo } from "../types/epub";
import { useChapterDisplay, type ChapterDisplayContext } from "./useChapterDisplay";
import { useRelayout, type RelayoutContext } from "./useRelayout";
import { parseStoredSettings } from "./useTheme";
import type { StartPosition } from "../reader/chapterPosition";

function makeBookInfo(layout: "Reflowable" | "PrePaginated", chapters = 4): EpubBookInfo {
  return {
    metadata: {
      title: "Book",
      author: "",
      authors: [],
      language: "ja",
      publisher: "",
      description: "",
      direction: "rtl",
      writing_mode: "",
      identifier: "",
      modified: "",
      layout,
      spread: "Both",
      flow: "Auto",
      viewport_width: null,
      viewport_height: null,
      cover_id: null,
    },
    toc: [],
    spine: Array.from({ length: chapters }, (_, i) => ({
      id: String(i),
      href: `ch${i}.xhtml`,
      linear: true,
      properties: [],
    })),
    total_chapters: chapters,
    validation_messages: [],
    fingerprint: "",
  };
}

function makeView(chapterIndex: number, kind: "reflow" | "fixed", viewKey: string, count = 1): ChapterView {
  return {
    kind,
    chapterIndex,
    count,
    chapter: { id: String(chapterIndex), href: `ch${chapterIndex}.xhtml`, content: "" },
    layoutKey: "layout-1",
    viewKey,
    paneCount: count,
    row: document.createElement("div"),
    iframes: [],
    blobUrls: [],
    loaded: count,
    totalPages: 2,
    page: 0,
    ready: true,
    onReady: null,
    discarded: false,
  };
}

let resizeCallbacks: Array<() => void> = [];

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function setup(options: {
  layout: "Reflowable" | "PrePaginated";
  initialPosition: NavPosition;
  initialView: ChapterView;
  deferRender?: boolean;
}) {
  const viewer = document.createElement("div");
  const container = document.createElement("div");
  viewer.append(container);
  document.body.append(viewer);
  let width = 1200;
  let height = 800;
  Object.defineProperties(viewer, {
    clientWidth: { get: () => width, configurable: true },
    clientHeight: { get: () => height, configurable: true },
  });

  const bookInfo = makeBookInfo(options.layout);
  let book: BookState = {
    ...initialBookState,
    bookPath: "/book.epub",
    bookInfo,
    layout: options.layout,
    writingMode: "horizontal",
  };
  let position: NavPosition = { ...options.initialPosition };
  let iframes: HTMLIFrameElement[] = [];
  let currentLayout: ReflowLayout = {
    container,
    containerWidth: 1200,
    containerHeight: 800,
    spreadActive: options.layout === "PrePaginated",
    textPanes: 1,
    textPaneWidth: 800,
    layoutKey: "layout-1",
    viewKey: "view-1200",
  };
  const viewsByChapter = new Map<number, ChapterView>([[options.initialView.chapterIndex, options.initialView]]);
  let pending: { view: ChapterView; startPage: StartPosition; show: (start: StartPosition) => void } | null = null;
  let scrollWanted = false;
  let scrollActive = false;

  const loadChapter = vi.fn<(path: string, index: number) => Promise<ChapterContent>>();
  const scrollShow = vi.fn(() => {
    scrollActive = true;
  });
  const scrollDestroy = vi.fn(() => {
    scrollActive = false;
  });
  const builtViews: ChapterView[] = [];
  const buildView = vi.fn((chapters: ChapterContent[], range: { start: number; count: number; fixed: boolean }, layout: ReflowLayout) => {
    const view = makeView(range.start, range.fixed ? "fixed" : "reflow", layout.viewKey, range.count);
    view.chapter = chapters[0];
    if (options.deferRender) {
      view.ready = false;
      view.totalPages = 4;
    }
    viewsByChapter.set(range.start, view);
    builtViews.push(view);
    return view;
  });
  const showCalls: Array<{ index: number; start: unknown; force?: boolean; locate?: Locator }> = [];

  const displayCtxRef: { current: ChapterDisplayContext } = {
    current: {
      get book() {
        return book;
      },
      get position() {
        return position;
      },
      setPosition: (next) => {
        position = next;
      },
      get iframes() {
        return iframes;
      },
      setIframes: (next) => {
        iframes = next;
      },
      isChapterPrePaginated: () => options.layout === "PrePaginated",
      isSpreadActive: () => options.layout === "PrePaginated",
      loadChapter,
      trackChapterChange: vi.fn(),
      recordPageCount: vi.fn(),
      ensureMeasurement: vi.fn(),
      relabelBookmarksIn: vi.fn(),
      paintHighlights: vi.fn(),
      views: {
        getReflowLayout: () => currentLayout,
        dropStale: vi.fn((layout: ReflowLayout, fresh: boolean) => {
          for (const [key, view] of viewsByChapter) {
            if (fresh || view.viewKey !== layout.viewKey) {
              viewsByChapter.delete(key);
              if (pending?.view === view) pending = null;
            }
          }
        }),
        readyView: (start) => {
          const view = viewsByChapter.get(start);
          return view?.ready && view.viewKey === currentLayout.viewKey ? view : undefined;
        },
        viewAt: (start) => viewsByChapter.get(start),
        buildView,
        prerenderNeighbours: vi.fn(),
        swapIn: vi.fn(),
        setPending: vi.fn((view: ChapterView, startPage: StartPosition, show: (start: StartPosition) => void) => {
          pending = { view, startPage, show };
          view.onReady = () => {
            if (pending?.view === view) show(pending.startPage);
          };
        }),
        clearPending: vi.fn(() => {
          pending = null;
        }),
      },
      pageZoom: { show: vi.fn(), clear: vi.fn() },
      scroll: {
        wanted: () => scrollWanted,
        active: () => scrollActive,
        show: scrollShow,
        destroy: scrollDestroy,
      },
      setNavState: vi.fn(),
      setChapterError: vi.fn(),
    },
  };

  const containerRef = { current: container };
  const settings = parseStoredSettings(null);

  const { result } = renderHook(() => {
    const display = useChapterDisplay(displayCtxRef);
    const relayoutCtxRef = {
      current: {
        get book() {
          return book;
        },
        setBook: (next) => {
          book = next;
        },
        get position() {
          return position;
        },
        isChapterPrePaginated: displayCtxRef.current.isChapterPrePaginated,
        isSpreadActive: displayCtxRef.current.isSpreadActive,
        showLocation: async (index, start, force, locate) => {
          showCalls.push({ index, start, force, locate });
          return display.showLocation(index, start, force, locate);
        },
        pendingStart: () => pending?.startPage,
        loadingTarget: display.loadingTarget,
        getReflowLayout: () => currentLayout,
        isScrollActive: () => scrollActive,
        viewAt: (start) => viewsByChapter.get(start),
        prerenderNeighbours: vi.fn(),
      } satisfies RelayoutContext,
    };
    useRelayout(relayoutCtxRef, containerRef, settings, []);
    return display;
  });

  showCalls.length = 0;
  loadChapter.mockClear();

  return {
    display: () => result.current,
    loadChapter,
    scrollShow,
    showCalls,
    builtViews,
    finishRender: (view: ChapterView) => {
      view.ready = true;
      view.onReady?.();
    },
    setScrollWanted: (wanted: boolean) => {
      scrollWanted = wanted;
    },
    resize: (nextWidth: number, nextHeight: number) => {
      width = nextWidth;
      height = nextHeight;
      currentLayout = { ...currentLayout, containerWidth: nextWidth, containerHeight: nextHeight, viewKey: `view-${nextWidth}` };
      for (const callback of resizeCallbacks) callback();
    },
    position: () => position,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  resizeCallbacks = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      private callback: () => void;
      constructor(callback: () => void) {
        this.callback = callback;
      }
      observe() {
        resizeCallbacks.push(this.callback);
      }
      disconnect() {
        resizeCallbacks = resizeCallbacks.filter((cb) => cb !== this.callback);
      }
    }
  );
});

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("does not revive a cancelled chapter navigation on resize after re-selecting the current chapter", async () => {
  const ctx = setup({
    layout: "Reflowable",
    initialPosition: { chapterIndex: 0, page: 0, totalPages: 2, settled: true },
    initialView: makeView(0, "reflow", "view-1200"),
  });
  const chapterB = deferred<ChapterContent>();
  ctx.loadChapter.mockImplementation((_path, index) =>
    index === 1
      ? chapterB.promise
      : Promise.resolve({ id: String(index), href: `ch${index}.xhtml`, content: "<p>A</p>" })
  );

  // 章 A 表示中に章 B の読み込みを始め、完了前に A を選び直す
  const moveToB = ctx.display().showLocation(1, 0);
  expect(ctx.display().loadingTarget()).toEqual({ index: 1, start: 0, locate: undefined });

  await ctx.display().showLocation(0, 0);
  expect(ctx.display().loadingTarget()).toBeNull();

  // 遅延していた B の読み込みが後から完了しても無効のまま
  chapterB.resolve({ id: "1", href: "ch1.xhtml", content: "<p>B</p>" });
  await moveToB;
  expect(ctx.display().loadingTarget()).toBeNull();

  // その後のリサイズでも B ではなく A に留まる
  ctx.resize(1100, 800);
  await vi.advanceTimersByTimeAsync(250);
  expect(ctx.showCalls).toHaveLength(1);
  expect(ctx.showCalls[0].index).toBe(0);
  expect(ctx.position().chapterIndex).toBe(0);
});

it("clears the cancelled loading target when jumping within the current fixed spread", async () => {
  const ctx = setup({
    layout: "PrePaginated",
    initialPosition: { chapterIndex: 1, page: 0, totalPages: 1, settled: true, fixedPageIndex: 1, spineItems: 2 },
    initialView: makeView(1, "fixed", "view-1200", 2),
  });
  const chapter3 = deferred<ChapterContent>();
  ctx.loadChapter.mockImplementation((_path, index) =>
    index === 3
      ? chapter3.promise
      : Promise.resolve({ id: String(index), href: `ch${index}.xhtml`, content: "<p>p</p>" })
  );

  const moveTo3 = ctx.display().showLocation(3, 0);
  expect(ctx.display().loadingTarget()?.index).toBe(3);

  // 同じ見開き内の別ページ (index 2) を選び直す
  await ctx.display().showLocation(2, 0);
  expect(ctx.display().loadingTarget()).toBeNull();
  expect(ctx.position().fixedPageIndex).toBe(2);

  chapter3.resolve({ id: "3", href: "ch3.xhtml", content: "<p>3</p>" });
  await moveTo3;

  ctx.resize(1100, 800);
  await vi.advanceTimersByTimeAsync(250);
  expect(ctx.showCalls).toHaveLength(1);
  expect(ctx.showCalls[0].index).toBe(2);
});

it("clears the cancelled loading target when switching to scroll mode", async () => {
  const ctx = setup({
    layout: "PrePaginated",
    initialPosition: { chapterIndex: 0, page: 0, totalPages: 1, settled: true, fixedPageIndex: 0, spineItems: 1 },
    initialView: makeView(0, "fixed", "view-1200", 1),
  });
  const chapter2 = deferred<ChapterContent>();
  ctx.loadChapter.mockImplementation(() => chapter2.promise);

  const moveTo2 = ctx.display().showLocation(2, 0);
  expect(ctx.display().loadingTarget()?.index).toBe(2);

  ctx.setScrollWanted(true);
  await ctx.display().showLocation(0, 0);
  expect(ctx.display().loadingTarget()).toBeNull();
  expect(ctx.scrollShow).toHaveBeenCalledExactlyOnceWith(0, false);

  chapter2.resolve({ id: "2", href: "ch2.xhtml", content: "<p>2</p>" });
  await moveTo2;

  ctx.resize(1100, 800);
  await vi.advanceTimersByTimeAsync(250);
  expect(ctx.showCalls).toHaveLength(1);
  expect(ctx.showCalls[0].index).toBe(0);
});

it("preserves an active in-flight target and its locator across a resize", async () => {
  const ctx = setup({
    layout: "Reflowable",
    initialPosition: { chapterIndex: 0, page: 0, totalPages: 2, settled: true },
    initialView: makeView(0, "reflow", "view-1200"),
  });
  const firstLoad = deferred<ChapterContent>();
  const secondLoad = deferred<ChapterContent>();
  ctx.loadChapter
    .mockImplementationOnce(() => firstLoad.promise)
    .mockImplementationOnce(() => secondLoad.promise);

  const locate: Locator = () => 1;
  const moveToB = ctx.display().showLocation(2, { fraction: 0.5 }, false, locate);
  expect(ctx.display().loadingTarget()).toEqual({ index: 2, start: { fraction: 0.5 }, locate });

  // 読み込みがまだ有効な間にリサイズが起きても、移動先と locate が引き継がれる
  ctx.resize(1100, 800);
  await vi.advanceTimersByTimeAsync(250);
  expect(ctx.showCalls).toHaveLength(1);
  expect(ctx.showCalls[0]).toEqual({ index: 2, start: { fraction: 0.5 }, force: true, locate });

  firstLoad.resolve({ id: "2", href: "ch2.xhtml", content: "<p>old</p>" });
  secondLoad.resolve({ id: "2", href: "ch2.xhtml", content: "<p>new</p>" });
  await moveToB;
  await Promise.resolve();
  expect(ctx.display().loadingTarget()).toBeNull();
});

it("preserves locate when a resize happens after chapter fetch while waiting for the view to render", async () => {
  const ctx = setup({
    layout: "Reflowable",
    initialPosition: { chapterIndex: 0, page: 0, totalPages: 2, settled: true },
    initialView: makeView(0, "reflow", "view-1200"),
    deferRender: true,
  });
  ctx.loadChapter.mockImplementation((_path, index) =>
    Promise.resolve({ id: String(index), href: `ch${index}.xhtml`, content: `<p>ch ${index}</p>` })
  );

  const locate: Locator = vi.fn(() => 2);
  await ctx.display().showLocation(1, 0, false, locate);

  // 本文取得後でもビューが描画完了して到達位置を適用するまで移動先と locate を保持する
  expect(ctx.builtViews).toHaveLength(1);
  expect(ctx.position()).toMatchObject({ chapterIndex: 1, settled: false });
  expect(ctx.display().loadingTarget()).toEqual({ index: 1, start: 0, locate });

  // 描画完了前にリサイズしても locate が引き継がれて再描画される
  ctx.resize(1100, 800);
  await vi.advanceTimersByTimeAsync(250);
  expect(ctx.showCalls).toHaveLength(1);
  expect(ctx.showCalls[0]).toEqual({ index: 1, start: 0, force: true, locate });
  expect(ctx.builtViews).toHaveLength(2);
  expect(ctx.display().loadingTarget()).toEqual({ index: 1, start: 0, locate });

  // 新しいビューの描画が完了すると locate が適用され、保持していた移動先は消える
  ctx.finishRender(ctx.builtViews[1]);
  expect(locate).toHaveBeenCalledTimes(1);
  expect(ctx.position()).toMatchObject({ chapterIndex: 1, page: 2, totalPages: 4, settled: true });
  expect(ctx.display().loadingTarget()).toBeNull();

  // 適用後のリサイズでは locate を再利用せず、現在位置から組み直す
  ctx.resize(1000, 800);
  await vi.advanceTimersByTimeAsync(250);
  expect(ctx.showCalls).toHaveLength(2);
  expect(ctx.showCalls[1].index).toBe(1);
  expect(ctx.showCalls[1].locate).toBeUndefined();
});

it("does not revive a cancelled pending view or its locate on resize", async () => {
  const ctx = setup({
    layout: "Reflowable",
    initialPosition: { chapterIndex: 0, page: 0, totalPages: 2, settled: true },
    initialView: makeView(0, "reflow", "view-1200"),
    deferRender: true,
  });
  ctx.loadChapter.mockImplementation((_path, index) =>
    Promise.resolve({ id: String(index), href: `ch${index}.xhtml`, content: `<p>ch ${index}</p>` })
  );

  const locate: Locator = vi.fn(() => 2);
  await ctx.display().showLocation(1, 0, false, locate);
  const cancelledView = ctx.builtViews[0];
  expect(ctx.display().loadingTarget()).toEqual({ index: 1, start: 0, locate });

  // 描画待ちの間に元の章 0 を選び直す (用意済みのビューで即座に表示される)
  await ctx.display().showLocation(0, 0);
  expect(ctx.display().loadingTarget()).toBeNull();
  expect(ctx.position()).toMatchObject({ chapterIndex: 0, settled: true });

  // 古いビューの描画完了が後から届いても無視され、リサイズでも章 0 に留まる
  ctx.finishRender(cancelledView);
  expect(locate).not.toHaveBeenCalled();

  ctx.resize(1100, 800);
  await vi.advanceTimersByTimeAsync(250);
  expect(ctx.showCalls).toHaveLength(1);
  expect(ctx.showCalls[0].index).toBe(0);
  expect(ctx.showCalls[0].locate).toBeUndefined();
});
