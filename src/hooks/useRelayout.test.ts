// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { initialBookState, type ChapterView, type ReflowLayout } from "../reader/types";
import { cleanup, renderHook } from "../testing/render";
import type { EpubBookInfo } from "../types/epub";
import { useRelayout, type RelayoutContext } from "./useRelayout";
import { parseStoredSettings } from "./useTheme";

const bookInfo: EpubBookInfo = {
  metadata: {
    title: "Comic",
    author: "",
    authors: [],
    language: "ja",
    publisher: "",
    description: "",
    direction: "rtl",
    writing_mode: "",
    identifier: "",
    modified: "",
    layout: "PrePaginated",
    spread: "Both",
    flow: "Auto",
    viewport_width: null,
    viewport_height: null,
    cover_id: null,
  },
  toc: [],
  spine: Array.from({ length: 5 }, (_, i) => ({ id: String(i), href: `p${i}.xhtml`, linear: true, properties: [] })),
  total_chapters: 5,
  validation_messages: [],
  fingerprint: "",
};

let resizeCallbacks: Array<() => void> = [];

function setup(overrides: Partial<RelayoutContext> = {}) {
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

  const showLocation = vi.fn(async () => {});
  let layout: ReflowLayout = {
    container,
    containerWidth: 1200,
    containerHeight: 800,
    spreadActive: true,
    textPanes: 2,
    textPaneWidth: 600,
    layoutKey: "layout-1",
    viewKey: "view-1200",
  };
  let currentView: ChapterView | undefined = {
    kind: "fixed",
    chapterIndex: 2,
    count: 2,
    chapter: { id: "2", href: "p2.xhtml", content: "" },
    layoutKey: "layout-1",
    viewKey: "view-1200",
    paneCount: 2,
    row: document.createElement("div"),
    iframes: [],
    blobUrls: [],
    loaded: 2,
    totalPages: 1,
    page: 0,
    ready: true,
    onReady: null,
    discarded: false,
  };

  const ctxRef: { current: RelayoutContext } = {
    current: {
      book: { ...initialBookState, bookPath: "/comic.cbz", bookInfo, layout: "PrePaginated" },
      setBook: vi.fn(),
      position: { chapterIndex: 2, page: 0, totalPages: 1, settled: true, fixedPageIndex: 3, spineItems: 2 },
      isChapterPrePaginated: () => true,
      isSpreadActive: () => true,
      showLocation,
      pendingStart: () => undefined,
      loadingTarget: () => null,
      getReflowLayout: () => layout,
      isScrollActive: () => false,
      viewAt: () => currentView,
      prerenderNeighbours: vi.fn(),
      ...overrides,
    },
  };
  const containerRef = { current: container };
  const settings = parseStoredSettings(null);
  renderHook(() => useRelayout(ctxRef, containerRef, settings, []));
  showLocation.mockClear();

  return {
    ctxRef,
    showLocation,
    setLayout(next: ReflowLayout) {
      layout = next;
    },
    setView(next: ChapterView | undefined) {
      currentView = next;
    },
    resize(nextWidth: number, nextHeight: number) {
      width = nextWidth;
      height = nextHeight;
      for (const callback of resizeCallbacks) callback();
    },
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

it("skips a redundant resize relayout when the active view already matches the new layout", () => {
  const { setLayout, setView, resize, showLocation, ctxRef } = setup();
  const nextLayout: ReflowLayout = {
    ...ctxRef.current.getReflowLayout()!,
    containerWidth: 1180,
    viewKey: "view-1180",
  };
  setLayout(nextLayout);
  setView({ ...ctxRef.current.viewAt(2)!, viewKey: "view-1180" });
  resize(1180, 800);
  vi.advanceTimersByTime(250);
  expect(showLocation).not.toHaveBeenCalled();
});

it("ignores a pending resize timer scheduled before a different book was opened", () => {
  const { ctxRef, resize, showLocation } = setup();
  ctxRef.current.book = { ...initialBookState };
  resize(1180, 800);
  ctxRef.current.book = { ...initialBookState, bookPath: "/comic.cbz", bookInfo, layout: "PrePaginated" };
  vi.advanceTimersByTime(250);
  expect(showLocation).not.toHaveBeenCalled();
});

it("relayouts toward the in-flight navigation target instead of snapping back to the previous page", () => {
  const { setLayout, resize, showLocation, ctxRef } = setup({
    loadingTarget: () => ({ index: 4, start: 0 }),
  });
  setLayout({
    ...ctxRef.current.getReflowLayout()!,
    containerWidth: 1100,
    viewKey: "view-1100",
  });
  resize(1100, 800);
  vi.advanceTimersByTime(250);
  expect(showLocation).toHaveBeenCalledExactlyOnceWith(4, 0, true, undefined);
});
