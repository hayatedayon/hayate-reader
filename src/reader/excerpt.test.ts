// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { MAX_EXCERPT_LENGTH, excerptPoints, pageExcerpt, tidyExcerpt } from "./excerpt";
import { setBody } from "../testing/dom";

describe("excerptPoints", () => {
  it("looks where vertical text starts: the top of the rightmost column", () => {
    const [first] = excerptPoints("vertical", 600, 800);
    expect(first.x).toBeGreaterThan(500);
    expect(first.y).toBeLessThan(60);
  });

  it("looks where horizontal text starts: the left of the first line", () => {
    const [first] = excerptPoints("horizontal", 600, 800);
    expect(first.x).toBeLessThan(100);
    expect(first.y).toBeLessThan(60);
  });

  it.each([
    ["vertical" as const],
    ["horizontal" as const],
  ])("keeps every %s point inside the page", (writingMode) => {
    for (const point of excerptPoints(writingMode, 600, 800)) {
      expect(point.x).toBeGreaterThan(0);
      expect(point.x).toBeLessThan(600);
      expect(point.y).toBeGreaterThan(0);
      expect(point.y).toBeLessThan(800);
    }
  });
});

describe("tidyExcerpt", () => {
  it("makes one line of the spaces a book lays its text out with", () => {
    expect(tidyExcerpt("　私はその人を\n常に先生と呼んでいた。")).toBe(
      "私はその人を 常に先生と呼んでいた。"
    );
  });

  it("cuts a long passage short", () => {
    const long = "あ".repeat(MAX_EXCERPT_LENGTH + 10);
    const excerpt = tidyExcerpt(long);
    expect(excerpt).toHaveLength(MAX_EXCERPT_LENGTH + 1);
    expect(excerpt.endsWith("…")).toBe(true);
  });

  it("leaves a passage that already fits", () => {
    expect(tidyExcerpt("短い一文。")).toBe("短い一文。");
    expect(tidyExcerpt("   ")).toBe("");
  });
});

describe("excerptPoints with a margin", () => {
  it("steps just inside the padding the page was laid out with", () => {
    const wide = { top: 60, right: 90, bottom: 60, left: 90 };
    expect(excerptPoints("horizontal", 600, 800, wide)[0]).toEqual({ x: 94, y: 64 });
    expect(excerptPoints("vertical", 600, 800, wide)[0]).toEqual({ x: 506, y: 64 });
  });

  it("steps just inside the default margin", () => {
    expect(excerptPoints("vertical", 600, 800)[0]).toEqual({ x: 564, y: 36 });
    expect(excerptPoints("horizontal", 600, 800)[0]).toEqual({ x: 36, y: 36 });
  });
});

describe("pageExcerpt", () => {
  /**
   * 章を出した枠。`caretAt` は画面の点に対して、どの文字の前にキャレットが来るかを答える
   * (`[要素の選び方, 文字のノードの中の位置]`。null は何も無い)
   */
  function frame(body: string, caretAt: (x: number, y: number) => [string, number] | null, api = "caretRangeFromPoint") {
    const iframe = document.createElement("iframe");
    document.body.append(iframe);
    const doc = iframe.contentDocument!;
    setBody(doc, `<div id="epub-content-wrapper">${body}</div>`);
    Object.defineProperty(doc.documentElement, "clientWidth", { configurable: true, value: 600 });
    Object.defineProperty(doc.documentElement, "clientHeight", { configurable: true, value: 800 });
    const answer = (x: number, y: number) => {
      const at = caretAt(x, y);
      if (!at) return null;
      const node = doc.querySelector(at[0])!.firstChild!;
      return { node, offset: at[1] };
    };
    if (api === "caretRangeFromPoint") {
      Object.assign(doc, {
        caretRangeFromPoint: (x: number, y: number) => {
          const at = answer(x, y);
          if (!at) return null;
          const range = doc.createRange();
          range.setStart(at.node, at.offset);
          return range;
        },
      });
    } else {
      Object.assign(doc, {
        caretPositionFromPoint: (x: number, y: number) => {
          const at = answer(x, y);
          return at && { offsetNode: at.node, offset: at.offset };
        },
      });
    }
    return iframe;
  }

  it("reads the page from where its first line starts, as one line of text", () => {
    const iframe = frame("<p id='a'>　私はその人を常に</p><p id='b'>先生と呼んでいた。</p>", () => ["#a", 3]);
    expect(pageExcerpt(iframe, "horizontal")).toBe("その人を常に先生と呼んでいた。");
  });

  it("skips ruby readings, and stops at the length a list shows", () => {
    const body = `<p id="a">吾輩は<ruby>猫<rt>ねこ</rt></ruby>である。${"名前はまだ無い。".repeat(20)}</p>`;
    const iframe = frame(body, () => ["#a", 0], "caretPositionFromPoint");
    const excerpt = pageExcerpt(iframe, "vertical");
    expect(excerpt.startsWith("吾輩は猫である。名前")).toBe(true);
    expect(excerpt).toHaveLength(MAX_EXCERPT_LENGTH + 1);
  });

  it("tries the next point when the first falls between the words", () => {
    const points: number[][] = [];
    const iframe = frame("<p id='a'>本文</p>", (x, y) => {
      points.push([x, y]);
      return points.length < 3 ? null : ["#a", 0];
    });
    expect(pageExcerpt(iframe, "horizontal")).toBe("本文");
    expect(points).toHaveLength(3);
  });

  it("has nothing for a page without text, or without a chapter", () => {
    const empty = frame("<img src='a.png'>", () => null);
    expect(pageExcerpt(empty, "horizontal")).toBe("");
    expect(pageExcerpt(undefined, "horizontal")).toBe("");
    const outside = frame("<p id='a'>本文</p>", () => ["body", 0]);
    // 包む要素の外 (見出しの上の余白など) は数えない
    outside.contentDocument!.body.insertAdjacentHTML("afterbegin", "外の文字");
    expect(pageExcerpt(outside, "horizontal")).toBe("");
  });
});
