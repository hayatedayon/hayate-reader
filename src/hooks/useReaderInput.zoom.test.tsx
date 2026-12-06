// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "../testing/render";
import { useKeyboardNavigation, useWheelNavigation, type ReaderNavigation } from "./useReaderInput";

afterEach(cleanup);

const navigation = (extra: Partial<ReaderNavigation> = {}): ReaderNavigation => ({
  goToNext: vi.fn(),
  goToPrev: vi.fn(),
  goToPage: vi.fn(),
  toggleBookmark: vi.fn(),
  goBack: vi.fn(),
  openSearch: vi.fn(),
  openNote: vi.fn(),
  openHelp: vi.fn(),
  toggleWritingMode: vi.fn(),
  toggleSpreadMode: vi.fn(),
  togglePageDirection: vi.fn(),
  toggleFixedSpreadShift: vi.fn(),
  toggleFixedView: vi.fn(),
  ...extra,
});

const press = (key: string, init: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  document.body.dispatchEvent(event);
  return event;
};

it("switches page direction once per key press and leaves modified shortcuts alone", () => {
  const nav = navigation();
  renderHook(() => useKeyboardNavigation(true, "rtl", 10, nav));
  press("d");
  press("d", { repeat: true });
  press("d", { ctrlKey: true });
  expect(nav.togglePageDirection).toHaveBeenCalledTimes(1);
});

it("handles spread toggle (p), page jump (Ctrl+G) and search stepping (n/N/F3)", () => {
  const openPageJump = vi.fn();
  const nextSearchHit = vi.fn(() => true);
  const prevSearchHit = vi.fn(() => true);
  const nav = navigation({ openPageJump, nextSearchHit, prevSearchHit });
  renderHook(() => useKeyboardNavigation(true, "rtl", 10, nav));

  press("p");
  press("p", { repeat: true });
  expect(nav.toggleSpreadMode).toHaveBeenCalledTimes(1);

  const jumpEvent = press("g", { ctrlKey: true });
  expect(jumpEvent.defaultPrevented).toBe(true);
  expect(openPageJump).toHaveBeenCalledTimes(1);

  press("n");
  expect(nextSearchHit).toHaveBeenCalledTimes(1);
  press("N", { shiftKey: true });
  expect(prevSearchHit).toHaveBeenCalledTimes(1);
  const f3 = press("F3");
  expect(f3.defaultPrevented).toBe(true);
  expect(nextSearchHit).toHaveBeenCalledTimes(2);
  const shiftF3 = press("F3", { shiftKey: true });
  expect(shiftF3.defaultPrevented).toBe(true);
  expect(prevSearchHit).toHaveBeenCalledTimes(2);
});

describe("keys on a zoomed page", () => {
  it("lets the page move first, and turns the page only when it cannot", () => {
    const nav = navigation({ panStep: vi.fn().mockReturnValueOnce(true).mockReturnValue(false) });
    renderHook(() => useKeyboardNavigation(true, "rtl", 10, nav));

    const first = press("ArrowDown");
    expect(nav.panStep).toHaveBeenLastCalledWith("down");
    expect(nav.goToNext).not.toHaveBeenCalled();
    expect(first.defaultPrevented).toBe(true);

    press("ArrowDown");
    expect(nav.goToNext).toHaveBeenCalledTimes(1);
  });

  it("asks for the direction of the arrow, not for next or previous", () => {
    const panStep = vi.fn().mockReturnValue(false);
    const nav = navigation({ panStep });
    renderHook(() => useKeyboardNavigation(true, "rtl", 10, nav));
    press("ArrowLeft");
    // 右から左の本では、← は次のページ。動けなければ次のページへ
    expect(panStep).toHaveBeenLastCalledWith("left");
    expect(nav.goToNext).toHaveBeenCalledTimes(1);
    press(" ", { shiftKey: true });
    expect(panStep).toHaveBeenLastCalledWith("backward");
    expect(nav.goToPrev).toHaveBeenCalledTimes(1);
  });

  it("zooms with + - 0 only when there is a page to zoom", () => {
    const zoom = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
    const nav = navigation({ zoom });
    renderHook(() => useKeyboardNavigation(true, "ltr", 10, nav));
    expect(press("+").defaultPrevented).toBe(true);
    expect(zoom).toHaveBeenLastCalledWith("in");
    expect(press("-").defaultPrevented).toBe(false);
    expect(zoom).toHaveBeenLastCalledWith("out");
    press("0");
    expect(zoom).toHaveBeenLastCalledWith("reset");
    // 拡大のキーはページをめくらない
    expect(nav.goToNext).not.toHaveBeenCalled();
  });

  it("leaves the slider's own arrow keys to the page turn", () => {
    const panStep = vi.fn().mockReturnValue(true);
    const nav = navigation({ panStep });
    renderHook(() => useKeyboardNavigation(true, "ltr", 10, nav));
    const slider = document.createElement("input");
    slider.className = "position-slider";
    document.body.append(slider);
    slider.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    expect(panStep).not.toHaveBeenCalled();
    expect(nav.goToNext).toHaveBeenCalledTimes(1);
    slider.remove();
  });

  it("does nothing special in a book that has no zoom", () => {
    const nav = navigation();
    renderHook(() => useKeyboardNavigation(true, "ltr", 10, nav));
    press("+");
    press("ArrowRight");
    expect(nav.goToNext).toHaveBeenCalledTimes(1);
  });
});

describe("the wheel on a zoomed page", () => {
  const wheel = (init: WheelEventInit) => {
    const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, ...init });
    window.dispatchEvent(event);
    return event;
  };

  it("moves the page while it can, without turning it, and keeps the webview from zooming", () => {
    vi.useFakeTimers();
    try {
      const wheelPage = vi.fn().mockReturnValue(true);
      const nav = { goToNext: vi.fn(), goToPrev: vi.fn(), wheelPage };
      renderHook(() => useWheelNavigation(true, nav));
      const event = wheel({ deltaY: 300, ctrlKey: true });
      expect(event.defaultPrevented).toBe(true);
      vi.advanceTimersByTime(200);
      expect(nav.goToNext).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("turns the page when the page cannot move, but not while a flick is still running out", () => {
    vi.useFakeTimers();
    try {
      const wheelPage = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
      const nav = { goToNext: vi.fn(), goToPrev: vi.fn(), wheelPage };
      renderHook(() => useWheelNavigation(true, nav));
      wheel({ deltaY: 300 });
      // 端に着いた後の続きの回転は、めくらない
      wheel({ deltaY: 300 });
      vi.advanceTimersByTime(200);
      expect(nav.goToNext).not.toHaveBeenCalled();
      // 静かになってからの新しい回転は、めくる
      vi.advanceTimersByTime(1000);
      wheel({ deltaY: 300 });
      vi.advanceTimersByTime(200);
      expect(nav.goToNext).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
