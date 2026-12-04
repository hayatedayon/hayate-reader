// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { blocksContextMenu, installContextMenuGuard, isTextEntry } from "./contextMenu";

afterEach(() => {
  document.body.innerHTML = "";
});

function add(html: string): HTMLElement {
  document.body.replaceChildren(...new DOMParser().parseFromString(html, "text/html").body.children);
  return document.body.firstElementChild as HTMLElement;
}

/** 右クリックのイベントを送り、既定の動き (メニュー) が止められたかを返す */
function rightClick(target: Element, init: MouseEventInit = {}): boolean {
  const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

describe("the context menu of the webview", () => {
  it("is stopped over the page, the toolbar and the buttons", () => {
    const remove = installContextMenuGuard(window, false);
    try {
      const page = add('<div id="x"><button>b</button><p>text</p></div>');
      expect(rightClick(page)).toBe(true);
      expect(rightClick(page.querySelector("button")!)).toBe(true);
      expect(rightClick(page.querySelector("p")!)).toBe(true);
      expect(rightClick(document.body)).toBe(true);
    } finally {
      remove();
    }
  });

  it("stays over text entry fields, so that copy and paste work", () => {
    const remove = installContextMenuGuard(window, false);
    try {
      add('<div><textarea id="t"></textarea><input id="i" type="text"><input id="s" type="search"><div id="c" contenteditable="true"><b id="b">x</b></div></div>');
      for (const id of ["t", "i", "s", "c", "b"]) expect(rightClick(document.getElementById(id)!), id).toBe(false);
    } finally {
      remove();
    }
  });

  it("is stopped over inputs that take no text (range, checkbox) and over what is not editable inside a form", () => {
    const remove = installContextMenuGuard(window, false);
    try {
      add('<div><input id="r" type="range"><input id="k" type="checkbox"><div contenteditable="false" id="n">x</div><label id="l">l</label></div>');
      for (const id of ["r", "k", "n", "l"]) expect(rightClick(document.getElementById(id)!), id).toBe(true);
    } finally {
      remove();
    }
  });

  it("is only left for Shift in the development build, for the inspector", () => {
    const target = add("<p>x</p>");
    expect(blocksContextMenu({ target, shiftKey: true }, false)).toBe(true);
    expect(blocksContextMenu({ target, shiftKey: true }, true)).toBe(false);
    expect(blocksContextMenu({ target, shiftKey: false }, true)).toBe(true);
  });

  it("knows a text entry from other elements", () => {
    expect(isTextEntry(null)).toBe(false);
    expect(isTextEntry(add("<p>x</p>"))).toBe(false);
    expect(isTextEntry(add('<input type="password">'))).toBe(true);
  });
});
