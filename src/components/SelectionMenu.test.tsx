// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderComponent } from "../testing/render";
import { SelectionMenu } from "./SelectionMenu";
import { menuPlace } from "./menuPlace";

afterEach(cleanup);

function press(key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  act(() => void document.body.dispatchEvent(event));
  return event;
}

function menu(props: Partial<Parameters<typeof SelectionMenu>[0]> = {}) {
  const handlers = { onColor: vi.fn(), onCopy: vi.fn(), onClose: vi.fn() };
  const { container } = renderComponent(
    <SelectionMenu anchor={new DOMRect(300, 400, 100, 20)} {...handlers} {...props} />
  );
  const buttons = () => [...container.querySelectorAll("button")];
  return { container, buttons, ...handlers };
}

describe("SelectionMenu", () => {
  it("offers a marker of each colour and a copy for new words", () => {
    const { buttons, onColor, onCopy } = menu();
    expect(buttons().map((b) => b.getAttribute("aria-label") ?? b.textContent)).toEqual([
      "黄のマーカーを引く",
      "緑のマーカーを引く",
      "青のマーカーを引く",
      "ピンクのマーカーを引く",
      "コピー",
    ]);
    act(() => buttons()[1].click());
    expect(onColor).toHaveBeenCalledWith("green");
    act(() => buttons()[4].click());
    expect(onCopy).toHaveBeenCalled();
  });

  it("offers another colour, a note and removal for a marker, showing its colour", () => {
    const onNote = vi.fn();
    const onRemove = vi.fn();
    const { container, buttons } = menu({ current: "blue", onNote, onRemove });
    expect(container.firstElementChild!.getAttribute("aria-label")).toBe("マーカー");
    expect(buttons().map((b) => b.getAttribute("aria-pressed"))).toEqual(["false", "false", "true", "false", null, null, null]);
    expect(buttons().slice(4).map((b) => b.textContent)).toEqual(["メモ", "コピー", "消す"]);
    act(() => buttons()[4].click());
    act(() => buttons()[6].click());
    expect(onNote).toHaveBeenCalled();
    expect(onRemove).toHaveBeenCalled();
  });

  it("offers going to the link only when it is given, and runs it when pressed", () => {
    const onFollowLink = vi.fn();
    const withLink = menu({ current: "yellow", onNote: vi.fn(), onRemove: vi.fn(), onFollowLink });
    const labels = withLink.buttons().slice(4).map((b) => b.textContent);
    expect(labels).toEqual(["リンクへ移動", "メモ", "コピー", "消す"]);
    act(() => withLink.buttons()[4].click());
    expect(onFollowLink).toHaveBeenCalledTimes(1);
    cleanup();
    const without = menu({ current: "yellow", onNote: vi.fn(), onRemove: vi.fn() });
    expect(without.buttons().map((b) => b.textContent)).not.toContain("リンクへ移動");
    cleanup();
    expect(menu().buttons().map((b) => b.textContent)).not.toContain("リンクへ移動");
  });

  it("offers opening the note only when it is given, in the link's place, and runs it when pressed", () => {
    const onOpenNote = vi.fn();
    const withNote = menu({ current: "yellow", onNote: vi.fn(), onRemove: vi.fn(), onOpenNote });
    expect(withNote.buttons().slice(4).map((b) => b.textContent)).toEqual(["注を開く", "メモ", "コピー", "消す"]);
    act(() => withNote.buttons()[4].click());
    expect(onOpenNote).toHaveBeenCalledTimes(1);
    cleanup();
    const without = menu({ current: "yellow", onNote: vi.fn(), onRemove: vi.fn() });
    expect(without.buttons().map((b) => b.textContent)).not.toContain("注を開く");
    cleanup();
    expect(menu().buttons().map((b) => b.textContent)).not.toContain("注を開く");
  });

  it("offers searching the book for the selection only when it is given, after Copy, and runs it when pressed", () => {
    const onSearchSelection = vi.fn();
    const withSearch = menu({ onSearchSelection });
    expect(withSearch.buttons().slice(4).map((b) => b.textContent)).toEqual(["コピー", "この本で検索"]);
    act(() => withSearch.buttons()[5].click());
    expect(onSearchSelection).toHaveBeenCalledTimes(1);
    cleanup();
    expect(menu().buttons().map((b) => b.textContent)).not.toContain("この本で検索");
    cleanup();
    // マーカーの上のメニューでは、ほかの項目の後ろに並ぶ
    const onMarker = menu({ current: "yellow", onNote: vi.fn(), onRemove: vi.fn(), onSearchSelection });
    expect(onMarker.buttons().slice(4).map((b) => b.textContent)).toEqual(["メモ", "コピー", "この本で検索", "消す"]);
  });

  it("opens the search with Ctrl+F, Cmd+F and /, before the reader sees the keys, only when it can", () => {
    const { onClose } = menu({ onOpenSearch: undefined });
    press("f", { ctrlKey: true });
    press("/");
    expect(onClose).not.toHaveBeenCalled();
    cleanup();

    const onOpenSearch = vi.fn();
    menu({ onOpenSearch });
    const reader = vi.fn();
    window.addEventListener("keydown", reader);
    const ctrl = press("f", { ctrlKey: true });
    const meta = press("F", { metaKey: true });
    const slash = press("/");
    // Alt が付いたものと、別のキーは開かない
    press("/", { altKey: true });
    press("f");
    press("/", { ctrlKey: true });
    window.removeEventListener("keydown", reader);
    expect(onOpenSearch).toHaveBeenCalledTimes(3);
    expect([ctrl, meta, slash].map((event) => event.defaultPrevented)).toEqual([true, true, true]);
    // 開いたキーはリーダーまで届かない (同じキーがもう 1 度検索を開かない)
    expect(reader.mock.calls.map(([event]) => (event as KeyboardEvent).key)).toEqual(["/", "f", "/"]);
  });

  it("copies with Ctrl+C and closes with Escape, before the reader sees the keys", () => {
    const { onCopy, onClose } = menu();
    const reader = vi.fn();
    window.addEventListener("keydown", reader);
    press("c", { ctrlKey: true });
    expect(onCopy).toHaveBeenCalled();
    const escape = press("Escape");
    window.removeEventListener("keydown", reader);
    expect(onClose).toHaveBeenCalled();
    expect(escape.defaultPrevented).toBe(true);
    // Esc はリーダーまで届かない (Ctrl+C は届いてもよい)
    expect(reader.mock.calls.map(([event]) => (event as KeyboardEvent).key)).toEqual(["c"]);
  });

  it("sits above the words, or below them when there is no room above, inside the window", () => {
    Object.defineProperty(HTMLElement.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => new DOMRect(0, 0, 200, 40),
    });
    try {
      const above = menu({ anchor: new DOMRect(300, 400, 100, 20) });
      const style = (above.container.firstElementChild as HTMLElement).style;
      expect([style.left, style.top]).toEqual(["250px", "352px"]);
      cleanup();
      const below = menu({ anchor: new DOMRect(0, 10, 20, 20) });
      const placed = (below.container.firstElementChild as HTMLElement).style;
      expect([placed.left, placed.top]).toEqual(["8px", "38px"]);
    } finally {
      delete (HTMLElement.prototype as { getBoundingClientRect?: unknown }).getBoundingClientRect;
    }
  });
  it("splits into a row of colours and a row of actions when one row is wider than the window", () => {
    const innerWidth = window.innerWidth;
    // 1 行なら 416px、2 段なら 300px になるメニュー
    Object.defineProperty(HTMLElement.prototype, "getBoundingClientRect", {
      configurable: true,
      value(this: HTMLElement) {
        return new DOMRect(0, 0, this.classList.contains("stacked") ? 300 : 416, 40);
      },
    });
    try {
      window.innerWidth = 400;
      const narrow = menu({ anchor: new DOMRect(200, 400, 40, 20) });
      const el = narrow.container.firstElementChild as HTMLElement;
      expect(el.classList.contains("stacked")).toBe(true);
      expect(el.style.left).toBe("70px");
      cleanup();
      window.innerWidth = 800;
      const wide = menu({ anchor: new DOMRect(200, 400, 40, 20) });
      expect((wide.container.firstElementChild as HTMLElement).classList.contains("stacked")).toBe(false);
    } finally {
      window.innerWidth = innerWidth;
      delete (HTMLElement.prototype as { getBoundingClientRect?: unknown }).getBoundingClientRect;
    }
  });
});

describe("menuPlace", () => {
  const win = { width: 400, height: 700 };
  const menu = { width: 300, height: 80 };
  const at = (left: number, top: number, width = 40, height = 20) => ({ left, top, width, bottom: top + height });

  it("puts the menu above the words, centred on them", () => {
    expect(menuPlace(at(180, 300), menu, win)).toEqual({ left: 50, top: 212 });
  });

  it("puts it below when there is no room above, and keeps 8px from every edge, at the four corners and the middle", () => {
    for (const [x, y] of [[0, 0], [360, 0], [0, 680], [360, 680], [180, 340]]) {
      const { left, top } = menuPlace(at(x, y), menu, win);
      expect(left, `${x},${y}`).toBeGreaterThanOrEqual(8);
      expect(left + menu.width, `${x},${y}`).toBeLessThanOrEqual(win.width - 8);
      expect(top, `${x},${y}`).toBeGreaterThanOrEqual(8);
      expect(top + menu.height, `${x},${y}`).toBeLessThanOrEqual(win.height - 8);
    }
    expect(menuPlace(at(0, 10), menu, win)).toEqual({ left: 8, top: 38 });
  });

  it("stays on the screen even when the menu is as wide as the window", () => {
    expect(menuPlace(at(300, 300), { width: 384, height: 80 }, win).left).toBe(8);
  });
});
