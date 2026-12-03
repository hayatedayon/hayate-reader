// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Highlight } from "./annotations";
import {
  canPaintHighlights,
  caretAt,
  clearSelection,
  copySelection,
  highlightName,
  paintHighlights,
  selectBetween,
  selectedText,
  textOffsetAtPoint,
} from "./selection";
import { setBody } from "../testing/dom";

/** 章を 1 つ出した枠。`left` は画面の上の枠の左端 (見開きの 2 枚目は右にずれる) */
function pane(body: string, left = 0): HTMLIFrameElement {
  const iframe = document.createElement("iframe");
  document.body.append(iframe);
  const doc = iframe.contentDocument!;
  setBody(doc, `<div id="epub-content-wrapper">${body}</div>`);
  iframe.getBoundingClientRect = () => new DOMRect(left, 0, 400, 600);
  return iframe;
}

/** 枠の文書の `n` 番目の文字のノード */
function textNode(iframe: HTMLIFrameElement, n: number): Text {
  const walker = iframe.contentDocument!.createTreeWalker(iframe.contentDocument!.body, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  for (let i = 0; i < n; i++) node = walker.nextNode();
  return node as Text;
}

function highlight(id: string, start: number, end: number, color: string): Highlight {
  return { id, chapterIndex: 0, start, end, text: "", color } as Highlight;
}

afterEach(() => {
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("caretAt", () => {
  it("asks the pane under the point, in the pane's own coordinates", () => {
    const left = pane("<p>左</p>", 0);
    const right = pane("<p>右の本文</p>", 400);
    const node = textNode(right, 0);
    const asked: number[][] = [];
    Object.assign(right.contentDocument!, {
      caretRangeFromPoint: (x: number, y: number) => {
        asked.push([x, y]);
        const range = right.contentDocument!.createRange();
        range.setStart(node, 2);
        return range;
      },
    });
    expect(caretAt([left, right], 450, 30)).toEqual({ pane: 1, node, offset: 2 });
    expect(asked).toEqual([[50, 30]]);
    // 枠の外
    expect(caretAt([left, right], 900, 30)).toBeNull();
  });

  it("prefers caretPositionFromPoint where the engine has it", () => {
    const iframe = pane("<p>本文</p>");
    const node = textNode(iframe, 0);
    Object.assign(iframe.contentDocument!, {
      caretPositionFromPoint: () => ({ offsetNode: node, offset: 1 }),
      caretRangeFromPoint: () => {
        throw new Error("not asked");
      },
    });
    expect(caretAt([iframe], 10, 10)).toEqual({ pane: 0, node, offset: 1 });
  });

  it("finds nothing where the engine cannot say", () => {
    const iframe = pane("<p>本文</p>");
    expect(caretAt([iframe], 10, 10)).toBeNull();
  });
});

describe("selecting", () => {
  it("selects the words between two points in one pane, and reads them as text offsets", () => {
    const iframe = pane("<p>吾輩は<ruby>猫<rt>ねこ</rt></ruby>である。</p>", 100);
    const from = { pane: 0, node: textNode(iframe, 0), offset: 2 };
    // 「である。」の「で」の後
    const to = { pane: 0, node: textNode(iframe, 3), offset: 1 };
    expect(selectBetween([iframe], from, to)).toBe(true);

    const frameWindow = iframe.contentWindow as unknown as typeof globalThis;
    // 範囲の箱は、字形の箱 (幅も高さもある) の外接矩形。前のページの末尾の幅 0 の箱は含めない
    Object.defineProperty(frameWindow.Range.prototype, "getClientRects", {
      configurable: true,
      value: () => [new DOMRect(500, 20, 0, 40), new DOMRect(10, 20, 30, 40)],
    });
    Object.defineProperty(frameWindow.Range.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => new DOMRect(10, 20, 490, 40),
    });
    // ルビの読みは数えない。場所は画面の座標 (枠の分をずらす)
    expect(selectedText([iframe])).toEqual({ pane: 0, start: 2, end: 5, rect: new DOMRect(110, 20, 30, 40) });

    clearSelection([iframe]);
    expect(iframe.contentWindow!.getSelection()!.isCollapsed).toBe(true);
    expect(selectedText([iframe])).toBeNull();
  });

  it("does not select across the two pages of a spread, or nothing at all", () => {
    const left = pane("<p>左のページ</p>");
    const right = pane("<p>右のページ</p>", 400);
    const at = (iframe: HTMLIFrameElement, index: number, offset: number) => ({
      pane: index,
      node: textNode(iframe, 0),
      offset,
    });
    expect(selectBetween([left, right], at(left, 0, 1), at(right, 1, 2))).toBe(false);
    expect(selectBetween([left, right], at(left, 0, 1), at(left, 0, 1))).toBe(false);
    expect(selectedText([left, right])).toBeNull();
  });

  it("finds the text offset under a point", () => {
    const iframe = pane("<p>一二三</p><p>四五</p>");
    const node = textNode(iframe, 1);
    Object.assign(iframe.contentDocument!, {
      caretPositionFromPoint: () => ({ offsetNode: node, offset: 1 }),
    });
    expect(textOffsetAtPoint([iframe], 5, 5)).toBe(4);
    expect(textOffsetAtPoint([iframe], 500, 5)).toBeNull();
  });
});

describe("copySelection", () => {
  it("copies with the clipboard", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    expect(await copySelection([], "吾輩は")).toBe(true);
    expect(writeText).toHaveBeenCalledWith("吾輩は");
  });

  it("falls back on the pane's own copy command, which needs something selected", async () => {
    vi.stubGlobal("navigator", { clipboard: { writeText: () => Promise.reject(new Error("denied")) } });
    const iframe = pane("<p>吾輩は猫である</p>");
    const execCommand = vi.fn().mockReturnValue(true);
    Object.assign(iframe.contentDocument!, { execCommand });
    expect(await copySelection([iframe], "吾輩")).toBe(false);
    expect(execCommand).not.toHaveBeenCalled();

    const node = textNode(iframe, 0);
    selectBetween([iframe], { pane: 0, node, offset: 0 }, { pane: 0, node, offset: 2 });
    expect(await copySelection([iframe], "吾輩")).toBe(true);
    expect(execCommand).toHaveBeenCalledWith("copy");
  });
});

describe("paintHighlights", () => {
  /** CSS Custom Highlight API を持つ枠にする */
  function withHighlightApi(iframe: HTMLIFrameElement) {
    const highlights = new Map<string, { ranges: Range[] }>();
    Object.assign(iframe.contentWindow!, {
      CSS: { highlights },
      Highlight: class {
        ranges: Range[];
        constructor(...ranges: Range[]) {
          this.ranges = ranges;
        }
      },
    });
    return highlights;
  }

  it("does nothing in a webview without the Highlight API", () => {
    const iframe = pane("<p>本文</p>");
    expect(canPaintHighlights(iframe)).toBe(false);
    expect(canPaintHighlights(undefined)).toBe(false);
    expect(() => paintHighlights([iframe], [highlight("h", 0, 1, "yellow")])).not.toThrow();
  });

  it("registers the ranges of each colour, and takes off a colour no longer used", () => {
    const iframe = pane("<p>吾輩は猫である。</p><p>名前はまだ無い。</p>");
    const highlights = withHighlightApi(iframe);
    expect(canPaintHighlights(iframe)).toBe(true);

    paintHighlights(
      [iframe],
      [highlight("a", 0, 2, "yellow"), highlight("b", 8, 10, "yellow"), highlight("c", 3, 4, "green")]
    );
    const yellow = highlights.get(highlightName("yellow"))!.ranges;
    expect(yellow.map((range) => range.toString())).toEqual(["吾輩", "名前"]);
    expect(highlights.get(highlightName("green"))!.ranges.map(String)).toEqual(["猫"]);
    expect(highlights.has(highlightName("blue"))).toBe(false);

    // 本文に無い場所 (本が変わった) のマーカーは描かない
    paintHighlights([iframe], [highlight("c", 3, 4, "green"), highlight("d", 30, 40, "pink")]);
    expect(highlights.has(highlightName("yellow"))).toBe(false);
    expect(highlights.has(highlightName("pink"))).toBe(false);
    expect(highlights.get(highlightName("green"))!.ranges.map(String)).toEqual(["猫"]);
  });
});
