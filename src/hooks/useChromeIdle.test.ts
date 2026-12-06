// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "../testing/render";
import { FIRST_IDLE_DELAY_MS, IDLE_DELAY_MS, isReadingKey, useChromeIdle } from "./useChromeIdle";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("isReadingKey", () => {
  it("hides the toolbar for the keys that turn pages", () => {
    for (const key of ["ArrowLeft", "ArrowRight", "PageDown", " ", "j", "k", "Home", "End"]) {
      expect(isReadingKey(key), key).toBe(true);
    }
  });

  it("keeps it for keys that move the focus or open something", () => {
    for (const key of ["Tab", "Escape", "Enter", "b", "m", "?", "/"]) {
      expect(isReadingKey(key), key).toBe(false);
    }
  });
});

describe("useChromeIdle", () => {
  it("reuses the active timer across mousemove events and reschedules when it expires", () => {
    vi.useFakeTimers();
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
    const clearTimeoutSpy = vi.spyOn(globalThis, "clearTimeout");
    const { result } = renderHook(() => useChromeIdle(true));
    expect(result.current.idle).toBe(false);
    const initialSets = setTimeoutSpy.mock.calls.length;
    const initialClears = clearTimeoutSpy.mock.calls.length;

    // ポインタを何度も動かしてもタイマーを張り直さない
    act(() => {
      vi.advanceTimersByTime(FIRST_IDLE_DELAY_MS - 500);
      for (let i = 0; i < 10; i++) window.dispatchEvent(new MouseEvent("mousemove"));
    });
    expect(setTimeoutSpy.mock.calls.length).toBe(initialSets);
    expect(clearTimeoutSpy.mock.calls.length).toBe(initialClears);

    // 最初のタイマー満了時は最後の動きから IDLE_DELAY_MS 経っていないのでまだ隠さない
    act(() => void vi.advanceTimersByTime(500));
    expect(result.current.idle).toBe(false);

    // 最後の動きから IDLE_DELAY_MS 経ったら隠す
    act(() => void vi.advanceTimersByTime(IDLE_DELAY_MS - 500));
    expect(result.current.idle).toBe(true);
  });

  it("hides immediately on reading keys even when the pointer was left over the toolbar", () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useChromeIdle(true, true));
    act(() => result.current.setHovering(true));
    act(() => void vi.advanceTimersByTime(FIRST_IDLE_DELAY_MS + IDLE_DELAY_MS));
    expect(result.current.idle).toBe(false);

    act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })));
    expect(result.current.idle).toBe(true);
  });

  it("does not hide when Space activates a focused button", () => {
    vi.useFakeTimers();
    const button = document.createElement("button");
    document.body.append(button);
    try {
      const { result } = renderHook(() => useChromeIdle(true, true));
      act(() => void button.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true })));
      expect(result.current.idle).toBe(false);
    } finally {
      button.remove();
    }
  });

  it("clears sticky toolbar hover when entering fullscreen so the toolbar hides if the pointer stays still", () => {
    vi.useFakeTimers();
    let fullscreen = false;
    const { result, rerender } = renderHook(() => useChromeIdle(true, fullscreen));
    act(() => result.current.setHovering(true));
    act(() => void vi.advanceTimersByTime(FIRST_IDLE_DELAY_MS + IDLE_DELAY_MS));
    expect(result.current.idle).toBe(false);

    fullscreen = true;
    rerender();
    act(() => void vi.advanceTimersByTime(IDLE_DELAY_MS - 1));
    expect(result.current.idle).toBe(false);
    act(() => void vi.advanceTimersByTime(1));
    expect(result.current.idle).toBe(true);
  });

  it("wakes on mousedown and hides again after the idle delay", () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useChromeIdle(true, true));
    act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })));
    expect(result.current.idle).toBe(true);

    act(() => void window.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
    expect(result.current.idle).toBe(false);

    act(() => void vi.advanceTimersByTime(IDLE_DELAY_MS));
    expect(result.current.idle).toBe(true);
  });
});
