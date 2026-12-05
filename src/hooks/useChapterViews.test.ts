// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { initialBookState } from "../reader/types";
import { cleanup, renderHook } from "../testing/render";
import type { ChapterContent, EpubBookInfo } from "../types/epub";
import { useChapterViews, type ChapterViewsContext } from "./useChapterViews";
import { parseStoredSettings } from "./useTheme";

const chapters = Array.from({ length: 6 }, (_, index) => ({
  id: String(index), href: `page-${index}.xhtml`, content: "<p>Page</p>",
}));

function setup(loadChapter: ChapterViewsContext["loadChapter"] = async (_path, index) => chapters[index]) {
  const container = document.createElement("div");
  document.body.append(container);
  Object.defineProperties(container, { clientWidth: { value: 1200 }, clientHeight: { value: 800 } });
  const bookInfo: EpubBookInfo = {
    metadata: {
      title: "Comic", author: "", authors: [], language: "en", publisher: "", description: "",
      direction: "", writing_mode: "", identifier: "", modified: "",
      layout: "PrePaginated", spread: "Both", flow: "Auto",
      viewport_width: null, viewport_height: null, cover_id: null,
    },
    toc: [],
    spine: chapters.map(({ id, href }) => ({ id, href, linear: true, properties: [] })),
    total_chapters: chapters.length,
    validation_messages: [],
    fingerprint: "",
  };
  const ctx: { current: ChapterViewsContext } = {
    current: {
      book: { ...initialBookState, bookPath: "/comic.zip", bookInfo, layout: "PrePaginated" },
      settings: parseStoredSettings(null),
      container,
      currentChapter: 0,
      isChapterPrePaginated: () => true,
      isSpreadActive: () => true,
      chapterViewport: () => ({ width: 500, height: 700 }),
      loadChapter,
      direction: () => 1,
      pageCount: () => 1,
    },
  };
  const { result } = renderHook(() => useChapterViews(ctx));
  const build = (fixed = true) =>
    result.current.buildView([chapters[0]], { start: 0, count: 1, fixed }, result.current.getReflowLayout()!);
  return { ctx, result, build, container };
}

beforeEach(() => {
  let blob = 0;
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL() { return `blob:test/${++blob}`; }
    static revokeObjectURL() {}
  });
});

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it("discards a spread loaded for the previous page direction", async () => {
  const pending: Array<() => void> = [];
  const loadChapter = vi.fn((_path: string, index: number) =>
    new Promise<ChapterContent>((resolve) => pending.push(() => resolve(chapters[index])))
  );
  const { ctx, result, build, container } = setup(loadChapter);
  const original = build();
  original.ready = true;
  result.current.prerenderNeighbours(original);
  expect(pending.length).toBeGreaterThan(0);

  const oldLayout = result.current.getReflowLayout()!;
  ctx.current.book.pageDirection = "rtl";
  const layout = result.current.getReflowLayout()!;
  expect(layout.layoutKey).toBe(oldLayout.layoutKey);
  expect(layout.viewKey).not.toBe(oldLayout.viewKey);
  result.current.dropStale(layout, true, true);
  const updated = build();
  updated.ready = true;

  const oldLoads = pending.splice(0);
  result.current.prerenderNeighbours(updated);
  for (const resolve of oldLoads) resolve();
  await Promise.resolve();
  await Promise.resolve();
  expect(container.querySelectorAll("[data-chapter-view]")).toHaveLength(1);
  expect(result.current.readyView(0)).toBe(updated);
  result.current.reset();
});

it("keeps the previous view for two frames and cleans up views after an interrupted swap", () => {
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
  const paint = () => frames.splice(0).forEach((callback) => callback(0));
  const { result, build } = setup();
  const views = result.current;
  const first = build(false);
  views.swapIn(first);

  const replace = () => {
    views.dropStale(views.getReflowLayout()!, true, true);
    const view = build(false);
    views.swapIn(view);
    return view;
  };
  const second = replace();
  expect(first.row.isConnected).toBe(true);
  expect(second.row.hasAttribute("data-active-chapter-view")).toBe(true);
  paint();
  expect(first.row.isConnected).toBe(true);

  const third = replace();
  expect(first.row.isConnected).toBe(false);
  paint();
  expect(second.row.isConnected).toBe(true);
  paint();
  expect(second.row.isConnected).toBe(false);
  expect(third.row.isConnected).toBe(true);
  const fourth = replace();
  views.reset();
  expect(third.row.isConnected).toBe(false);
  expect(fourth.row.isConnected).toBe(false);
});
