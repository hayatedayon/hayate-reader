// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { BookState, Locator } from "../reader/types";
import { cleanup, renderHook } from "../testing/render";
import { afterEach } from "vitest";
import { useNavigation, type NavigationContext } from "./useNavigation";

afterEach(cleanup);

function setup() {
  const pushHistory = vi.fn();
  const showLocation = vi.fn(async () => {});
  const ctx = {
    book: {
      bookInfo: {
        spine: [{ href: "OEBPS/ch1.xhtml" }, { href: "OEBPS/text/ch2.xhtml" }, { href: "OEBPS/text/第三章.xhtml" }],
        total_chapters: 3,
      },
      writingMode: "horizontal",
    } as unknown as BookState,
    pushHistory,
    showLocation,
  } as unknown as NavigationContext;
  const { result } = renderHook(() => useNavigation({ current: ctx }));
  return { result, pushHistory, showLocation };
}

describe("goToHref", () => {
  it("jumps to the chapter a link points at, remembering where it was, and says it did", () => {
    const { result, pushHistory, showLocation } = setup();
    expect(result.current.goToHref("OEBPS/text/ch2.xhtml")).toBe(true);
    // 移る前の場所を覚えてから移る (戻る操作の履歴)
    expect(pushHistory).toHaveBeenCalledTimes(1);
    expect(showLocation).toHaveBeenCalledTimes(1);
    expect(pushHistory.mock.invocationCallOrder[0]).toBeLessThan(showLocation.mock.invocationCallOrder[0]);
    expect(showLocation.mock.calls[0].slice(0, 3)).toEqual([1, 0, false]);
  });

  it("finds the chapter of a percent-encoded link, and gives the fragment a place to look", () => {
    const { result, showLocation } = setup();
    expect(result.current.goToHref("OEBPS/text/%E7%AC%AC%E4%B8%89%E7%AB%A0.xhtml#sec")).toBe(true);
    const calls = showLocation.mock.calls as unknown as [number, number, boolean, Locator | undefined][];
    expect(calls[0][0]).toBe(2);
    expect(typeof calls[0][3]).toBe("function");
  });

  it("does nothing, and says so, for a file the spine does not have", () => {
    const { result, pushHistory, showLocation } = setup();
    expect(result.current.goToHref("OEBPS/text/missing.xhtml#a")).toBe(false);
    expect(pushHistory).not.toHaveBeenCalled();
    expect(showLocation).not.toHaveBeenCalled();
  });
});
