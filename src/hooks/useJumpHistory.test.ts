// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BookmarkPosition } from "../reader/bookmarks";
import { act, cleanup, renderHook } from "../testing/render";
import { useJumpHistory, type JumpHistoryContext } from "./useJumpHistory";

function setup() {
  const went: BookmarkPosition[] = [];
  const ctx: { current: JumpHistoryContext } = {
    current: {
      hasBook: true,
      position: { chapterIndex: 0, page: 0, totalPages: 10 },
      goTo: (position) => went.push(position),
    },
  };
  const hook = renderHook(() => useJumpHistory(ctx));
  const at = (chapterIndex: number, page: number, textAnchor?: number) => {
    ctx.current.position = { chapterIndex, page, totalPages: 10, textAnchor };
  };
  return { ctx, went, at, result: hook.result };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useJumpHistory", () => {
  it("goes back to where each jump started, the latest first", () => {
    const { went, at, result } = setup();
    expect(result.current.canGoBack).toBe(false);
    at(0, 3, 120);
    act(() => result.current.push());
    at(4, 1);
    act(() => result.current.push());
    expect(result.current.canGoBack).toBe(true);

    act(() => result.current.goBack());
    expect(went.at(-1)).toEqual({ chapterIndex: 4, pageInChapter: 1, chapterProgress: 0.1 });
    act(() => result.current.goBack());
    // 画面の文字も覚えていて、フォントが変わっても同じ場所へ戻れる
    expect(went.at(-1)).toEqual({ chapterIndex: 0, pageInChapter: 3, chapterProgress: 0.3, chapterTextOffset: 120 });
    expect(result.current.canGoBack).toBe(false);
    act(() => result.current.goBack());
    expect(went).toHaveLength(2);
  });

  it("keeps one place for a drag of the slider, but every jump on its own", () => {
    const { went, at, result } = setup();
    at(0, 2);
    act(() => result.current.push("seek"));
    at(1, 5);
    vi.advanceTimersByTime(300);
    act(() => result.current.push("seek"));
    at(2, 7);
    vi.advanceTimersByTime(300);
    act(() => result.current.push("seek"));
    // 目次の移動は、シークの直後でもそれだけで 1 つ
    at(3, 0);
    act(() => result.current.push("jump"));

    act(() => result.current.goBack());
    act(() => result.current.goBack());
    act(() => result.current.goBack());
    expect(went.map((p) => [p.chapterIndex, p.pageInChapter])).toEqual([
      [3, 0],
      [0, 2],
    ]);
  });

  it("starts a new drag once the last one has settled", () => {
    const { went, at, result } = setup();
    at(0, 2);
    act(() => result.current.push("seek"));
    vi.advanceTimersByTime(5000);
    at(6, 1);
    act(() => result.current.push("seek"));
    act(() => result.current.goBack());
    act(() => result.current.goBack());
    expect(went.map((p) => p.chapterIndex)).toEqual([6, 0]);
  });

  it("does not keep the same page twice in a row, or anything without a book", () => {
    const { ctx, went, at, result } = setup();
    at(2, 2);
    act(() => result.current.push());
    act(() => result.current.push());
    act(() => result.current.goBack());
    expect(result.current.canGoBack).toBe(false);
    expect(went).toHaveLength(1);

    ctx.current.hasBook = false;
    act(() => result.current.push());
    expect(result.current.canGoBack).toBe(false);
  });

  it("keeps the latest fifty places", () => {
    const { went, at, result } = setup();
    for (let i = 0; i < 60; i++) {
      at(i, 0);
      act(() => result.current.push());
    }
    for (let i = 0; i < 60; i++) act(() => result.current.goBack());
    expect(went).toHaveLength(50);
    expect(went.at(-1)?.chapterIndex).toBe(10);
  });

  it("forgets everything for a new book", () => {
    const { went, at, result } = setup();
    at(1, 1);
    act(() => result.current.push());
    act(() => result.current.reset());
    expect(result.current.canGoBack).toBe(false);
    act(() => result.current.goBack());
    expect(went).toHaveLength(0);
  });
});
