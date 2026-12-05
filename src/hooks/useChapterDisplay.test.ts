// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { initialBookState, type BookState, type ChapterView, type Locator, type NavPosition, type ReflowLayout } from "../reader/types";
import { cleanup, renderHook } from "../testing/render";
import type { ChapterContent, EpubBookInfo } from "../types/epub";
import { useChapterDisplay, type ChapterDisplayContext } from "./useChapterDisplay";
import { useRelayout, type RelayoutContext } from "./useRelayout";
import { parseStoredSettings } from "./useTheme";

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

function setup(options: { layout: "Reflowable" | "PrePaginated"; initialPosition: NavPosition; initialView: ChapterView }) {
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
  let activeView: ChapterView | undefined = options.initialView;
  let scrollWanted = false;
  let scrollActive = false;

  const loadChapter = vi.fn<(path: string, index: number) => Promise<ChapterContent>>();
  const scrollShow = vi.fn(() => {
    scrollActive = true;
  });
  const scrollDestroy = vi.fn(() => {
    scrollActive = false;
  });
  const buildView = vi.fn((chapters: ChapterContent[], range: { start: number; count: number; fixed: boolean }, layout: ReflowLayout) => {
    const view = makeView(range.start, range.fixed ? "fixed" : "reflow", layout.viewKey, range.count);
    view.chapter = chapters[0];
    activeView = view;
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
        dropStale: vi.fn(),
        readyView: (start) => (activeView && activeView.chapterIndex === start && activeView.viewKey === currentLayout.viewKey ? activeView : undefined),
        viewAt: (start) => (activeView && activeView.chapterIndex === start ? activeView : undefined),
        buildView,
        prerenderNeighbours: vi.fn(),
        swapIn: vi.fn(),
        setPending: vi.fn(),
        clearPending: vi.fn(),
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
        pendingStart: () => undefined,
        loadingTarget: display.loadingTarget,
        getReflowLayout: () => currentLayout,
        isScrollActive: () => scrollActive,
        viewAt: (start) => (activeView && activeView.chapterIndex === start ? activeView : undefined),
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
