// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  applyPageTransform,
  calculateTotalPages,
  getReflowPaneWidth,
  MIN_BOOK_PANE_WIDTH,
  pageOfAnchor,
  pageOfRange,
  resolveStartPage,
} from "./pagination";
import { setBody } from "../testing/dom";

describe("resolveStartPage", () => {
  it("maps -1 to the last page", () => {
    expect(resolveStartPage(-1, 5, 1)).toBe(4);
  });

  it("clamps past the end and aligns to the spread step", () => {
    expect(resolveStartPage(10, 3, 1)).toBe(2);
    expect(resolveStartPage(3, 5, 2)).toBe(2);
    expect(resolveStartPage(-1, 6, 2)).toBe(4);
  });

  it("stays on the first page of an empty chapter", () => {
    expect(resolveStartPage(-1, 0, 1)).toBe(0);
  });
});

describe("getReflowPaneWidth", () => {
  it("keeps pages the shape of a book without an outer margin", () => {
    expect(getReflowPaneWidth(1400, 700, 1)).toBeCloseTo(490);
    expect(getReflowPaneWidth(1400, 700, 2)).toBeCloseTo(490);
    expect(getReflowPaneWidth(600, 700, 2)).toBe(300);
  });

  it("widens a book-shaped page to the window when the window is too low for it", () => {
    // 400x300 の入れ物 (ツールバーを除いて 400x248): 本の形は 174px だが、下限まで広げる
    expect(getReflowPaneWidth(400, 248, 1)).toBe(MIN_BOOK_PANE_WIDTH);
    expect(getReflowPaneWidth(480, 308, 1)).toBe(MIN_BOOK_PANE_WIDTH);
    // 下限がウィンドウの幅より広いときは、ウィンドウの幅まで
    expect(getReflowPaneWidth(320, 200, 1)).toBe(320);
    // 見開きは 1 枚ごとに同じ決まり (1000x347 の入れ物で 243px → 下限)
    expect(getReflowPaneWidth(1000, 347, 2)).toBe(MIN_BOOK_PANE_WIDTH);
    expect(getReflowPaneWidth(640, 247, 2)).toBe(320);
  });

  it("leaves the pages of an ordinary window as they were", () => {
    // 800x600 の入れ物 (800x547) は本の形のまま。下限の効かない境目の前後
    expect(getReflowPaneWidth(800, 547, 1)).toBeCloseTo(382.9);
    expect(getReflowPaneWidth(1400, 700, 1)).toBeCloseTo(490);
    expect(getReflowPaneWidth(1000, 520, 2)).toBeCloseTo(364);
  });

  it("does not change the window-width setting", () => {
    expect(getReflowPaneWidth(400, 248, 1, "window", 784)).toBe(400);
  });

  it("fills the window when asked, up to the widest a page may be", () => {
    expect(getReflowPaneWidth(1400, 700, 1, "window")).toBe(1400);
    expect(getReflowPaneWidth(1400, 700, 2, "window")).toBe(700);
    expect(getReflowPaneWidth(1400, 700, 1, "window", 784)).toBe(784);
    expect(getReflowPaneWidth(600, 700, 1, "window", 784)).toBe(600);
  });
});

/**
 * 組んだ章の枠のふり。ページは 1 つ `page` の大きさで、包む要素は `pages` ページ分あふれる。
 * 要素の箱は、包む要素の左上 (縦書きは右上) から数えた位置で答える
 */
function laidOut(body: string, pages: number, vertical: boolean) {
  const iframe = document.createElement("iframe");
  document.body.append(iframe);
  const doc = iframe.contentDocument!;
  setBody(doc, `<div id="epub-content-wrapper">${body}</div>`);
  const page = { width: 400, height: 600 };
  Object.defineProperty(iframe, "clientWidth", { value: page.width });
  Object.defineProperty(iframe, "clientHeight", { value: page.height });
  const wrapper = doc.getElementById("epub-content-wrapper")!;
  Object.defineProperty(wrapper, "scrollWidth", { value: vertical ? page.width : page.width * pages - 10 });
  Object.defineProperty(wrapper, "scrollHeight", { value: vertical ? page.height * pages - 10 : page.height });
  // 今は 2 ページ目を出している (包む要素は 1 ページ分ずれている)
  const shift = vertical ? { x: 0, y: -page.height } : { x: -page.width, y: 0 };
  wrapper.getBoundingClientRect = () => new DOMRect(shift.x, shift.y, 0, 0);
  const at = (element: Element, along: number) => {
    element.getBoundingClientRect = () =>
      vertical ? new DOMRect(0, shift.y + along, 10, 10) : new DOMRect(shift.x + along, 0, 10, 10);
  };
  /** 要素の箱: 章の始めから `from` 〜 `to` (ページの向きに沿って)。`thickness` が 0 なら中身の無い箱 */
  const box = (element: Element, from: number, to: number, thickness = 20) => {
    const rect = vertical
      ? new DOMRect(0, shift.y + from, thickness === 0 ? 0 : 300, thickness === 0 ? 0 : to - from)
      : new DOMRect(shift.x + from, 0, thickness === 0 ? 0 : to - from, thickness === 0 ? 0 : 500);
    element.getClientRects = () => [rect] as unknown as DOMRectList;
  };
  return { iframe, doc, wrapper, at, box };
}

describe("calculateTotalPages", () => {
  it("counts the columns the chapter overflows into, across or down", () => {
    expect(calculateTotalPages(laidOut("<p>本文</p>", 3, false).iframe, "horizontal")).toBe(3);
    expect(calculateTotalPages(laidOut("<p>本文</p>", 5, true).iframe, "vertical")).toBe(5);
  });

  describe("a last column that only a margin reached", () => {
    // 4 ページ分あふれたが (最後の段落の後ろの余白が次の段に入った)、箱は 3 ページ目の中で終わる
    it.each([
      ["horizontal", false, 400],
      ["vertical", true, 600],
    ] as const)("is not counted (%s)", (writingMode, vertical, page) => {
      const { iframe, doc, box } = laidOut(`<p id="a">一</p><p id="b">二</p>`, 4, vertical);
      box(doc.getElementById("a")!, 20, page * 2 + 40);
      box(doc.getElementById("b")!, page * 2 + 60, page * 3 - 30);
      expect(calculateTotalPages(iframe, writingMode)).toBe(3);
    });

    it("is kept when a box with a size reaches into it", () => {
      // 本が置いた、高さのある空の箱
      const { iframe, doc, box } = laidOut(`<p id="a">一</p><div id="spacer"></div>`, 4, false);
      box(doc.getElementById("a")!, 20, 1000);
      box(doc.getElementById("spacer")!, 1100, 1300);
      expect(calculateTotalPages(iframe, "horizontal")).toBe(4);
    });

    it("is not counted for empty boxes after the last one with content", () => {
      const { iframe, doc, box } = laidOut(`<p id="a">一</p><p id="empty"></p><br id="br">`, 4, false);
      box(doc.getElementById("a")!, 20, 1100);
      box(doc.getElementById("empty")!, 1260, 1260, 0);
      box(doc.getElementById("br")!, 1260, 1260, 0);
      expect(calculateTotalPages(iframe, "horizontal")).toBe(3);
    });

    it("does not start a page for a box that ends exactly on a page boundary", () => {
      const { iframe, doc, box } = laidOut(`<p id="a">一</p>`, 4, false);
      box(doc.getElementById("a")!, 20, 1200);
      expect(calculateTotalPages(iframe, "horizontal")).toBe(3);
    });

    it("looks only at the end of a long chapter, and stays with the columns when nothing can be measured", () => {
      const many = Array.from({ length: 2000 }, (_, i) => `<p id="p${i}">段落</p>`).join("");
      const { iframe, doc, box } = laidOut(many, 4, false);
      let measured = 0;
      for (let i = 0; i < 2000; i++) {
        const element = doc.getElementById(`p${i}`)!;
        const original = element.getClientRects;
        element.getClientRects = (...args) => {
          measured++;
          return original.apply(element, args);
        };
      }
      expect(calculateTotalPages(iframe, "horizontal")).toBe(4);
      expect(measured).toBeLessThan(300);
      box(doc.getElementById("p1999")!, 20, 1000);
      expect(calculateTotalPages(iframe, "horizontal")).toBe(3);
    });
  });

  it("is one page for a chapter without a wrapper", () => {
    const iframe = document.createElement("iframe");
    document.body.append(iframe);
    expect(calculateTotalPages(iframe, "horizontal")).toBe(1);
  });
});

describe("applyPageTransform", () => {
  it("moves the wrapper by whole pages, across or down", () => {
    const horizontal = laidOut("<p>本文</p>", 3, false);
    applyPageTransform(horizontal.iframe, 2, "horizontal");
    expect(horizontal.wrapper.style.transform).toBe("translateX(-800px)");
    const vertical = laidOut("<p>本文</p>", 3, true);
    applyPageTransform(vertical.iframe, 1, "vertical");
    expect(vertical.wrapper.style.transform).toBe("translateY(-600px)");
  });
});

describe("pageOfAnchor and pageOfRange", () => {
  it("finds the page an element is on, whichever page is shown", () => {
    const { iframe, doc, at } = laidOut(`<p id="a">一</p><p id="注 1">二</p>`, 3, false);
    at(doc.getElementById("a")!, 50);
    at(doc.getElementById("注 1")!, 850);
    expect(pageOfAnchor(iframe, "a", "horizontal")).toBe(0);
    // フラグメントはパーセントエンコードされていることがある
    expect(pageOfAnchor(iframe, "%E6%B3%A8%201", "horizontal")).toBe(2);
    expect(pageOfAnchor(iframe, "missing", "horizontal")).toBeUndefined();
    expect(pageOfAnchor(undefined, "a", "horizontal")).toBeUndefined();
  });

  it("finds the page down the column for vertical text", () => {
    const { iframe, doc, at } = laidOut(`<p id="a">一</p>`, 3, true);
    at(doc.getElementById("a")!, 700);
    expect(pageOfAnchor(iframe, "a", "vertical")).toBe(1);
  });

  it("finds the page a range starts on, from its first line", () => {
    const { iframe, doc } = laidOut(`<p>本文</p>`, 3, false);
    const range = doc.createRange();
    range.selectNodeContents(doc.querySelector("p")!);
    Object.assign(range, {
      getClientRects: () => [new DOMRect(-400 + 420, 0, 10, 10), new DOMRect(-400 + 900, 0, 10, 10)],
    });
    expect(pageOfRange(iframe, range, "horizontal")).toBe(1);
  });

  it("skips the empty box WebKit puts at the end of the previous column", () => {
    const { iframe, doc } = laidOut(`<p>本文</p>`, 3, false);
    const rangeOf = (rects: DOMRect[], bounding = new DOMRect(0, 0, 0, 0)) =>
      Object.assign(doc.createRange(), { getClientRects: () => rects, getBoundingClientRect: () => bounding });
    // 3 ページ目の最初の文字 (ページは 400 幅で、今は 2 ページ目を出している)
    const glyph = new DOMRect(-400 + 832, 50, 15, 15);
    const stray = new DOMRect(-400 + 380, 30, 0, 18);
    expect(pageOfRange(iframe, rangeOf([stray, glyph]), "horizontal")).toBe(2);
    expect(pageOfRange(iframe, rangeOf([glyph]), "horizontal")).toBe(2);
    // 箱が幅 0 のものだけなら、これまでどおりその箱
    expect(pageOfRange(iframe, rangeOf([stray]), "horizontal")).toBe(0);
    // 箱が無ければ範囲全体の箱
    expect(pageOfRange(iframe, rangeOf([], new DOMRect(-400 + 450, 0, 10, 10)), "horizontal")).toBe(1);
  });
});
