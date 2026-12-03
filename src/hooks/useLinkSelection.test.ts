// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "../testing/render";
import type { LinkTarget } from "../reader/linkTargets";
import { stepIndex, useLinkSelection, EMPTY_NOTICE_MS } from "./useLinkSelection";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const target = (text: string): LinkTarget => ({ kind: "book", text, point: { x: 1, y: 2 }, rects: [] });
const key = (k: string, init: KeyboardEventInit = {}) => {
  const e = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init });
  act(() => void window.dispatchEvent(e));
  return e;
};

function setup(targets: LinkTarget[] = [target("a"), target("b"), target("c")], enabled = true) {
  const open = vi.fn();
  const props = { enabled, pageKey: "p1", collect: () => targets, open };
  const hook = renderHook(() => useLinkSelection(props));
  return { open, props, hook };
}

describe("stepIndex", () => {
  it("wraps at both ends and copes with nothing to select", () => {
    expect(stepIndex(0, 1, 3)).toBe(1);
    expect(stepIndex(2, 1, 3)).toBe(0);
    expect(stepIndex(0, -1, 3)).toBe(2);
    expect(stepIndex(-1, 1, 0)).toBe(-1);
  });
});

describe("useLinkSelection", () => {
  it("enters on f at the first link and moves with Tab and Shift+Tab", () => {
    const { hook } = setup();
    expect(hook.result.current.selection).toBeNull();
    const f = key("f");
    expect(f.defaultPrevented).toBe(true);
    expect(hook.result.current.selection?.index).toBe(0);
    key("Tab");
    expect(hook.result.current.selection?.index).toBe(1);
    key("Tab", { shiftKey: true });
    key("Tab", { shiftKey: true });
    expect(hook.result.current.selection?.index).toBe(2);
  });

  it("opens the chosen one with Enter and leaves", () => {
    const { hook, open } = setup();
    key("f");
    key("Tab");
    const enter = key("Enter");
    expect(enter.defaultPrevented).toBe(true);
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ text: "b" }));
    expect(hook.result.current.selection).toBeNull();
  });

  it("leaves with Esc or f without opening anything", () => {
    const { hook, open } = setup();
    key("f");
    const esc = key("Escape");
    expect(esc.defaultPrevented).toBe(true);
    expect(hook.result.current.selection).toBeNull();
    key("f");
    key("f");
    expect(hook.result.current.selection).toBeNull();
    expect(open).not.toHaveBeenCalled();
  });

  it("leaves other keys alone, and does nothing when not enabled or typing in a field", () => {
    const { hook } = setup();
    const tab = key("Tab");
    expect(tab.defaultPrevented).toBe(false);
    expect(key("Enter").defaultPrevented).toBe(false);
    key("f", { ctrlKey: true });
    expect(hook.result.current.selection).toBeNull();
    key("f");
    expect(key("ArrowLeft").defaultPrevented).toBe(false);
    expect(hook.result.current.selection).not.toBeNull();

    const off = setup([target("a")], false);
    key("f");
    expect(off.hook.result.current.selection).toBeNull();

    const input = document.createElement("input");
    document.body.append(input);
    act(() => void input.dispatchEvent(new KeyboardEvent("keydown", { key: "f", bubbles: true })));
    input.remove();
    expect(off.hook.result.current.selection).toBeNull();
  });

  it("leaves when the page changes or the window is resized", () => {
    const { hook, props } = setup();
    key("f");
    act(() => void window.dispatchEvent(new Event("resize")));
    expect(hook.result.current.selection).toBeNull();
    key("f");
    expect(hook.result.current.selection).not.toBeNull();
    props.pageKey = "p2";
    hook.rerender();
    expect(hook.result.current.selection).toBeNull();
    props.pageKey = "p1";
    hook.rerender();
    // 戻っても、前の選びは残らない
    expect(hook.result.current.selection).toBeNull();
  });

  it("says there is nothing to select, then leaves by itself", () => {
    vi.useFakeTimers();
    const { hook } = setup([]);
    key("f");
    expect(hook.result.current.selection).toEqual({ targets: [], index: -1 });
    key("Tab");
    expect(hook.result.current.selection?.index).toBe(-1);
    act(() => void vi.advanceTimersByTime(EMPTY_NOTICE_MS + 10));
    expect(hook.result.current.selection).toBeNull();
  });

  describe("resume", () => {
    /** 窓やメニューが開いて選べなくなり、Esc で閉じる (同じ描き直しの中で選びも戻す) */
    function closeWindow(hook: ReturnType<typeof setup>["hook"], props: { enabled: boolean }) {
      props.enabled = false;
      hook.rerender();
      expect(hook.result.current.selection).toBeNull();
      props.enabled = true;
      act(() => hook.result.current.resume());
    }

    it("goes back to the same link when the window opened with Enter is closed", () => {
      const { hook, props, open } = setup();
      key("f");
      key("Tab");
      key("Enter");
      expect(open).toHaveBeenCalledTimes(1);
      expect(hook.result.current.selection).toBeNull();
      closeWindow(hook, props);
      expect(hook.result.current.selection?.index).toBe(1);
      expect(hook.result.current.selection?.targets).toHaveLength(3);
      // 戻った後は、また動かせる。もう一度戻ることはない
      key("Tab");
      expect(hook.result.current.selection?.index).toBe(2);
      key("Escape");
      act(() => hook.result.current.resume());
      expect(hook.result.current.selection).toBeNull();
    });

    it("does not go back when the page changed", () => {
      const { hook, props } = setup();
      key("f");
      key("Enter");
      props.pageKey = "p2";
      hook.rerender();
      props.pageKey = "p1";
      hook.rerender();
      act(() => hook.result.current.resume());
      expect(hook.result.current.selection).toBeNull();
    });

    it("does not go back after the window was resized, the mouse was used, or nothing was opened", () => {
      const a = setup();
      key("f");
      key("Enter");
      act(() => void window.dispatchEvent(new Event("resize")));
      closeWindow(a.hook, a.props);
      expect(a.hook.result.current.selection).toBeNull();
      cleanup();

      const b = setup();
      key("f");
      key("Enter");
      act(() => void window.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
      closeWindow(b.hook, b.props);
      expect(b.hook.result.current.selection).toBeNull();
      cleanup();

      // 窓の中のマウス (閉じるボタン) は、流れの中
      const popup = document.createElement("div");
      popup.className = "footnote-popup";
      document.body.append(popup);
      const d = setup();
      key("f");
      key("Enter");
      act(() => void popup.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
      closeWindow(d.hook, d.props);
      expect(d.hook.result.current.selection?.index).toBe(0);
      popup.remove();
      cleanup();

      const c = setup();
      key("f");
      key("Escape");
      closeWindow(c.hook, c.props);
      expect(c.hook.result.current.selection).toBeNull();
    });

    it("forgets the old choice when f is pressed again", () => {
      const { hook, props } = setup();
      key("f");
      key("Tab");
      key("Enter");
      key("f");
      key("Escape");
      closeWindow(hook, props);
      expect(hook.result.current.selection).toBeNull();
    });
  });
});
