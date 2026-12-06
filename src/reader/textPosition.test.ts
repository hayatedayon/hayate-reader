// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from "vitest";
import {
  firstNotBefore,
  lastNotAfter,
  locateOffset,
  pageOfTextOffset,
  rangeOfTextOffsets,
  readableTextBetween,
  readableTextNodes,
  textOffsetAt,
  textOffsetsOfRange,
  visibleTextRange,
  type Place,
} from "./textPosition";

describe("locateOffset", () => {
  it("finds the piece and the place in it", () => {
    expect(locateOffset([3, 2, 4], 0)).toEqual({ piece: 0, offset: 0 });
    expect(locateOffset([3, 2, 4], 3)).toEqual({ piece: 1, offset: 0 });
    expect(locateOffset([3, 2, 4], 8)).toEqual({ piece: 2, offset: 3 });
  });

  it("skips empty pieces", () => {
    expect(locateOffset([2, 0, 1], 2)).toEqual({ piece: 2, offset: 0 });
  });

  it("finds nothing past the end or for a bad offset", () => {
    expect(locateOffset([3, 2], 5)).toBeNull();
    expect(locateOffset([3], -1)).toBeNull();
    expect(locateOffset([3], 1.5)).toBeNull();
  });
});

describe("firstNotBefore and lastNotAfter", () => {
  // 読む順に並んだものの、画面のページに対する場所
  const places = (text: string): Place[] =>
    [...text].map((c) => ({ b: "before", o: "on", a: "after", n: "none" })[c] as Place);
  const search = (text: string) => {
    const list = places(text);
    const calls: number[] = [];
    const placeAt = (i: number) => {
      calls.push(i);
      return list[i];
    };
    return { first: firstNotBefore(list.length, placeAt), last: lastNotAfter(list.length, placeAt), calls };
  };

  it("finds the first and the last on the page", () => {
    expect(search("bbbooooaaa")).toMatchObject({ first: 3, last: 6 });
    expect(search("oooo")).toMatchObject({ first: 0, last: 3 });
  });

  it("treats what has no box as the next (or the previous) one that has", () => {
    // 段落の間の空白は、前にも後ろにも数えない
    expect(search("bnbnoonoan")).toMatchObject({ first: 3, last: 7 });
    expect(search("nnoonn")).toMatchObject({ first: 0, last: 5 });
  });

  it("finds nothing on the page when all is before or after it", () => {
    const before = search("bbbb");
    expect(before.first).toBe(4);
    expect(before.last).toBe(3);
    const after = search("aaaa");
    expect(after.first).toBe(0);
    expect(after.last).toBe(-1);
    // 前と後ろだけで、ページの上に何も無い
    const between = search("bbaa");
    expect(between.first).toBeGreaterThan(between.last);
    expect(search("")).toMatchObject({ first: 0, last: -1 });
  });

  it("looks at only a few of many", () => {
    const text = "b".repeat(5000) + "o".repeat(300) + "a".repeat(5000);
    const found = search(text);
    expect(found).toMatchObject({ first: 5000, last: 5299 });
    expect(found.calls.length).toBeLessThan(60);
  });

  it("memoizes placeAt across none runs within a search", () => {
    const list = places("b" + "n".repeat(40) + "o" + "n".repeat(40) + "a");
    const counts = new Map<number, number>();
    const placeAt = (i: number) => {
      counts.set(i, (counts.get(i) ?? 0) + 1);
      return list[i];
    };
    // "none" は後ろの "o" と同じ場所とみなすので 1、lastNotAfter は前の "o" とみなすので 81
    expect(firstNotBefore(list.length, placeAt)).toBe(1);
    for (const count of counts.values()) expect(count).toBe(1);
    counts.clear();
    expect(lastNotAfter(list.length, placeAt)).toBe(81);
    for (const count of counts.values()) expect(count).toBe(1);
  });
});

/** 章の文書。本文は包む要素の中 (chapterHtml.ts と同じ形) */
function chapter(body: string): Document {
  return new DOMParser().parseFromString(
    `<html><head><title>章</title><style>p{}</style></head><body><div id="epub-content-wrapper">${body}</div></body></html>`,
    "text/html"
  );
}

const RUBY = "<p>吾輩は<ruby>猫<rp>(</rp><rt>ねこ</rt><rp>)</rp></ruby>である。</p><script>var x = 1;</script><p>名前はまだ無い。</p>";

describe("readableTextNodes", () => {
  it("keeps UTF-16 offsets before, within and after Aozora tate-chu-yoko", () => {
    for (const digits of ["２０", '<span class="aozora-tcy">２０</span>']) {
      const doc = chapter(`<p>𠮷${digits}<b>年</b></p>\n`);
      expect(readableTextBetween(doc, 0, 100)).toBe("𠮷２０年\n");
      expect(textOffsetAt(doc, doc.querySelector("b")!.firstChild!, 0)).toBe(4);
      expect(rangeOfTextOffsets(doc, 2, 5)?.toString()).toBe("２０年");
    }
  });

  it("keeps the offset of text with Aozora emphasis marks and rules", () => {
    for (const decorated of ["白丸と罫線", '<em class="aozora-dots aozora-dots-left">白丸</em>と<span class="aozora-line aozora-line-chain">罫線</span>']) {
      const doc = chapter(`<p>𠮷${decorated}<b>続き</b></p>`);
      expect(textOffsetAt(doc, doc.querySelector("b")!.firstChild!, 0)).toBe(7);
      expect(readableTextBetween(doc, 2, 7)).toBe("白丸と罫線");
    }
  });

  it("counts Aozora superscripts, subscripts and small kana as the original text", () => {
    const scripts = 'H<sub class="aozora-script">2</sub>O、m<sup class="aozora-script">3</sup>、<span class="aozora-small-kana">ヶ</span>月';
    for (const words of ["H2O、m3、ヶ月", scripts]) {
      const doc = chapter(`<p>𠮷${words}<b>続き</b></p>`);
      expect(textOffsetAt(doc, doc.querySelector("b")!.firstChild!, 0)).toBe(11);
      expect(rangeOfTextOffsets(doc, 2, 11)?.toString()).toBe("H2O、m3、ヶ月");
    }
  });

  it("keeps offsets across Aozora sized spans and lines", () => {
    const plain = chapter("<p>𠮷花</p>\n<p>海山<b>続き</b></p>");
    const sized = chapter('<p>𠮷<span class="aozora-size">花</span></p>\n<p><span class="aozora-size">海山</span><b>続き</b></p>');
    for (const doc of [plain, sized]) {
      expect(textOffsetAt(doc, doc.querySelector("b")!.firstChild!, 0)).toBe(6);
      expect(readableTextBetween(doc, 0, 8)).toBe("𠮷花\n海山続き");
    }
  });

  it("counts lines with Aozora hanging indents and end indents the same way", () => {
    for (const [first, second] of [["", ""], [' style="margin-inline-start:3em;text-indent:-3em;"', ' style="text-align:end;margin-inline-end:3em;"']]) {
      const doc = chapter(`<p${first}>𠮷春</p>\n<p${second}>夏<b>秋</b></p>`);
      expect(textOffsetAt(doc, doc.querySelector("b")!.firstChild!, 0)).toBe(5);
      expect(readableTextBetween(doc, 0, 6)).toBe("𠮷春\n夏秋");
    }
  });

  it("keeps offsets through inline and multi-line Aozora horizontal text", () => {
    const plain = chapter("<p>𠮷ABC</p>\n\n<p>横書き</p>\n<p>二行目</p>\n<p><b>続き</b></p>");
    const styled = chapter('<p>𠮷<span class="aozora-horizontal">ABC</span></p>\n\n<div class="aozora-horizontal"><p>横書き</p>\n<p>二行目</p>\n</div><p><b>続き</b></p>');
    for (const doc of [plain, styled]) {
      expect(textOffsetAt(doc, doc.querySelector("b")!.firstChild!, 0)).toBe(15);
      expect(readableTextBetween(doc, 0, 17)).toBe("𠮷ABC\n\n横書き\n二行目\n続き");
    }
  });

  it("keeps Aozora caption text in positions without counting the photo or fallback label", () => {
    for (const [photo, caption] of [
      ["", "説明"],
      ['<img class="aozora-illustration" alt="写真" />', '<span class="aozora-caption">説明</span>'],
      ['<span class="aozora-image-label" data-label="写真"></span>', '<span class="aozora-caption">説明</span>'],
    ]) {
      const doc = chapter(`<p>𠮷${photo}${caption}<b>後</b></p>`);
      expect(textOffsetAt(doc, doc.querySelector("b")!.firstChild!, 0)).toBe(4);
      expect(readableTextBetween(doc, 0, 5)).toBe("𠮷説明後");
    }
  });

  it("keeps offsets through an Aozora inline frame and excludes a named right ruby reading", () => {
    for (const decorated of ["内側と日本語", '<span class="aozora-inline-frame">内側</span>と<ruby>日本語<rt>にほんご</rt></ruby>']) {
      const doc = chapter(`<p>𠮷${decorated}<b>後</b></p>`);
      expect(textOffsetAt(doc, doc.querySelector("b")!.firstChild!, 0)).toBe(8);
      expect(readableTextBetween(doc, 2, 9)).toBe("内側と日本語後");
    }
  });

  it("keeps offsets around Aozora illustrations, captions and missing-image labels", () => {
    const before = "前<ruby>猫<rt>ねこ</rt></ruby>𠮷";
    const after = "後の文章";
    const labels = [
      '<img class="aozora-illustration" src="book-resource://localhost/token/fig.png" alt="挿絵" />',
      '<span class="aozora-image-label" role="img" aria-label="説明" data-label="説明"></span>',
      '<img src="book-resource://localhost/token/fig.png" alt="説明" /><span class="aozora-image-label" data-label="説明"></span>',
    ];
    for (const label of ["", ...labels]) {
      const doc = chapter(`<p>${before}${label}<b>${after}</b></p>\n`);
      const node = doc.querySelector("b")!.firstChild!;
      expect(textOffsetAt(doc, node, 0)).toBe(4);
      expect(readableTextBetween(doc, 0, 100)).toBe(`前猫𠮷${after}\n`);
      expect(rangeOfTextOffsets(doc, 4, 5)?.toString()).toBe("後");
    }
  });

  it("keeps offsets around Aozora kunten (kaeri and okurigana), which have no text nodes", () => {
    const kunten = [
      '<span class="aozora-kaeri" data-kunten="レ"></span>',
      '<span class="aozora-okuri" data-kunten="ベカラ"></span>',
      '<span class="aozora-kaeri" data-kunten="一レ"></span><span class="aozora-okuri" data-kunten="ム"></span>',
    ];
    for (const marks of ["", ...kunten]) {
      const doc = chapter(`<p>子曰、不${marks}<ruby>亦<rt>また</rt></ruby>説${marks}<b>乎。</b></p>\n`);
      const node = doc.querySelector("b")!.firstChild!;
      expect(textOffsetAt(doc, node, 0)).toBe(6);
      expect(readableTextBetween(doc, 0, 100)).toBe("子曰、不亦説乎。\n");
      expect(rangeOfTextOffsets(doc, 3, 5)?.toString()).toBe("不亦");
    }
  });

  it("keeps offsets around an Aozora left ruby, whose reading is an rt", () => {
    const left = '<ruby class="aozora-ruby-left">日本語<rt>にほんご</rt></ruby>';
    for (const html of ["日本語", left]) {
      const doc = chapter(`<p>左だけの${html}と<b>続き</b></p>\n`);
      const node = doc.querySelector("b")!.firstChild!;
      expect(textOffsetAt(doc, node, 0)).toBe(8);
      expect(readableTextBetween(doc, 0, 100)).toBe("左だけの日本語と続き\n");
    }
  });

  it("reads the text in the wrapper, without ruby readings, scripts or styles", () => {
    const doc = chapter(RUBY);
    expect(readableTextNodes(doc).map((node) => node.data).join("")).toBe("吾輩は猫である。名前はまだ無い。");
  });

  it("reads the body of a chapter without a wrapper", () => {
    const doc = new DOMParser().parseFromString("<body><p>本文</p></body>", "text/html");
    expect(readableTextNodes(doc).map((node) => node.data)).toEqual(["本文"]);
  });

  it("reads a document once, and again once its text was replaced", () => {
    const doc = chapter("<p>一</p>");
    const first = readableTextNodes(doc);
    expect(readableTextNodes(doc)).toBe(first);
    doc.getElementById("epub-content-wrapper")!.innerHTML = "<p>二</p>";
    expect(readableTextNodes(doc).map((node) => node.data)).toEqual(["二"]);
  });
});

/**
 * 読書位置 (`chapterTextOffset`・マーカーの `start`/`end`) の数え方の定義。保存したしおりとマーカーの
 * 意味そのものなので、ここを変えると、公開後は利用者の記録が別の場所を指す。変えるなら、記録の
 * 版を上げて移行を書く (shared-format/README.md の「読書位置の数え方」)。
 */
describe("the definition of a text position", () => {
  const total = (body: string) =>
    readableTextNodes(chapter(body)).reduce((sum, node) => sum + node.length, 0);

  it("counts UTF-16 code units of every text node under the wrapper, in document order", () => {
    expect(total("<p>一二三</p><p>四</p>")).toBe(4);
    // サロゲートペアは 2 つ
    expect(total("<p>𠮷野家</p>")).toBe(4);
  });

  it("does not count a paragraph break, an empty line or any markup, only text", () => {
    expect(total('<p class="line">あ</p><p class="line blank"><br /></p><p class="line">い</p>')).toBe(2);
  });

  it("does not count ruby readings, ruby parentheses, scripts, styles or the title", () => {
    expect(total("<p><ruby>日本語<rp>(</rp><rt>にほんご</rt><rp>)</rp></ruby></p><style>p{}</style><script>1</script>")).toBe(3);
  });

  it("counts white space between elements, so the chapter's own HTML formatting is part of the position", () => {
    // 青空文庫の変換は要素の間に何も入れない。EPUB の章は書き方しだいで、改行が 1 文字になる
    expect(total("<p>あ</p><p>い</p>")).toBe(2);
    expect(total("<p>あ</p>\n<p>い</p>")).toBe(3);
    const doc = chapter("<p>あ</p>\n<p>い</p>");
    expect(textOffsetAt(doc, doc.querySelectorAll("p")[1].firstChild!, 0)).toBe(2);
  });

  it("does not look at styles: hidden text still counts, and text made by CSS (::before, ::after) does not exist", () => {
    expect(total('<p>あ</p><p style="display:none">い</p><p hidden>う</p>')).toBe(3);
  });
});

describe("text offsets and ranges", () => {
  it("counts the readable characters before a point", () => {
    const doc = chapter(RUBY);
    const [before, neko] = readableTextNodes(doc);
    expect(textOffsetAt(doc, before, 2)).toBe(2);
    expect(textOffsetAt(doc, neko, 1)).toBe(4);
    // ルビの読みの中の点は、次の読める文字の前
    const rt = doc.querySelector("rt")!.firstChild!;
    expect(textOffsetAt(doc, rt, 1)).toBe(4);
    // 要素の間の点 (2 つ目の段落の前)
    const wrapper = doc.getElementById("epub-content-wrapper")!;
    expect(textOffsetAt(doc, wrapper, 1)).toBe(8);
    // 終わりより後ろ
    expect(textOffsetAt(doc, wrapper, wrapper.childNodes.length)).toBe(16);
  });

  it("turns offsets into a range over the same words, and back", () => {
    const doc = chapter(RUBY);
    // 「猫である。名前」は段落をまたぐ
    const range = rangeOfTextOffsets(doc, 3, 10)!;
    expect([range.startContainer.textContent, range.startOffset]).toEqual(["猫", 0]);
    expect([range.endContainer.textContent, range.endOffset]).toEqual(["名前はまだ無い。", 2]);
    expect(readableTextBetween(doc, 3, 10)).toBe("猫である。名前");
    expect(textOffsetsOfRange(doc, range)).toEqual({ start: 3, end: 10 });
  });

  it("covers a ruby base with its reading, but reads only the base", () => {
    const doc = chapter(RUBY);
    const range = doc.createRange();
    range.selectNode(doc.querySelector("ruby")!);
    expect(textOffsetsOfRange(doc, range)).toEqual({ start: 3, end: 4 });
    expect(readableTextBetween(doc, 3, 4)).toBe("猫");
  });

  it("has no range for nothing, or for words past the end of the chapter", () => {
    const doc = chapter(RUBY);
    expect(rangeOfTextOffsets(doc, 4, 4)).toBeNull();
    expect(rangeOfTextOffsets(doc, 5, 2)).toBeNull();
    expect(rangeOfTextOffsets(doc, 10, 40)).toBeNull();
    const collapsed = doc.createRange();
    collapsed.setStart(readableTextNodes(doc)[0], 1);
    expect(textOffsetsOfRange(doc, collapsed)).toBeNull();
  });
});

/**
 * 文字を 1 列に組んだふりをする。`i` 番目の読める文字は、ページの並ぶ向きに `i * CHAR` から
 * `CHAR` の幅を占める。`page` 番目のページを出していれば、画面にあるのは
 * `page * PAGE` から `PAGE` の幅 (jsdom は組まないので、箱を測る関数をこれに差し替える)
 */
const CHAR = 10;
const PAGE = 100;
const layouts = new WeakMap<Document, { shift: number; vertical: boolean }>();

function boxOf(doc: Document, from: number, to: number): DOMRect {
  const { shift, vertical } = layouts.get(doc)!;
  const start = from * CHAR - shift;
  const length = (to - from) * CHAR;
  return vertical ? new DOMRect(0, start, CHAR, length) : new DOMRect(start, 0, length, CHAR);
}

/**
 * WebKitGTK が横書きの日本語で、ページの最初の文字に返す余分な箱を足す文書。前のページの
 * 最終行の末尾にある幅 0 の箱が、本物の箱の前に付く (./rects.ts)
 */
const strayBoxes = new WeakSet<Document>();

function rangeRects(range: Range): DOMRect[] {
  const doc = range.startContainer.ownerDocument!;
  const start = textOffsetAt(doc, range.startContainer, range.startOffset);
  const end = textOffsetAt(doc, range.endContainer, range.endOffset);
  if (!(end > start)) return [];
  const box = boxOf(doc, start, end);
  if (strayBoxes.has(doc) && start % (PAGE / CHAR) === 0 && start > 0) {
    const { vertical } = layouts.get(doc)!;
    const stray = vertical ? new DOMRect(0, box.top - 1, CHAR, 0) : new DOMRect(box.left - 1, 0, 0, CHAR);
    return [stray, box];
  }
  return [box];
}

/** 箱の和 (本物の `getBoundingClientRect` と同じ) */
function unionOf(rects: DOMRect[]): DOMRect {
  if (rects.length === 0) return new DOMRect();
  const left = Math.min(...rects.map((r) => r.left));
  const top = Math.min(...rects.map((r) => r.top));
  return new DOMRect(left, top, Math.max(...rects.map((r) => r.right)) - left, Math.max(...rects.map((r) => r.bottom)) - top);
}

beforeAll(() => {
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value(this: Range) {
      return rangeRects(this);
    },
  });
  Object.defineProperty(Range.prototype, "getBoundingClientRect", {
    configurable: true,
    value(this: Range) {
      return unionOf(rangeRects(this));
    },
  });
});

function layOut(doc: Document, page: number, vertical: boolean) {
  const shift = page * PAGE;
  layouts.set(doc, { shift, vertical });
  const root = doc.documentElement;
  Object.defineProperty(root, "clientWidth", { configurable: true, value: vertical ? CHAR : PAGE });
  Object.defineProperty(root, "clientHeight", { configurable: true, value: vertical ? PAGE : CHAR });
  const wrapper = doc.getElementById("epub-content-wrapper")!;
  Object.defineProperty(wrapper, "getBoundingClientRect", {
    configurable: true,
    value: () => (vertical ? new DOMRect(0, -shift, CHAR, 0) : new DOMRect(-shift, 0, 0, CHAR)),
  });
  const iframe = { contentDocument: doc, clientWidth: root.clientWidth, clientHeight: root.clientHeight };
  return iframe as unknown as HTMLIFrameElement;
}

/** 35 文字の章。段落は 3 つ (10・20・5 文字) */
const LONG = `<p>${"一".repeat(10)}</p><p>${"二".repeat(20)}</p><p>${"三".repeat(5)}</p>`;

describe("visibleTextRange", () => {
  it("finds the first and the last character on the page", () => {
    for (const vertical of [false, true]) {
      const mode = vertical ? "vertical" : "horizontal";
      expect(visibleTextRange([layOut(chapter(LONG), 0, vertical)], mode)).toEqual({ start: 0, end: 9 });
      // 段落の途中から始まり、途中で終わるページ
      expect(visibleTextRange([layOut(chapter(LONG), 1, vertical)], mode)).toEqual({ start: 10, end: 19 });
      // 最後の、埋まっていないページ
      expect(visibleTextRange([layOut(chapter(LONG), 3, vertical)], mode)).toEqual({ start: 30, end: 34 });
    }
  });

  it("is not misled by the empty box WebKit puts before the first character of a page", () => {
    // 2 ページ目 (10〜19 文字目) の最初の文字に、前のページの末尾の幅 0 の箱が付く
    const doc = chapter(LONG);
    strayBoxes.add(doc);
    expect(visibleTextRange([layOut(doc, 1, false)], "horizontal")).toEqual({ start: 10, end: 19 });
    const left = chapter(LONG);
    const right = chapter(LONG);
    strayBoxes.add(left);
    strayBoxes.add(right);
    expect(visibleTextRange([layOut(left, 2, false), layOut(right, 3, false)], "horizontal")).toEqual({ start: 20, end: 34 });
  });

  it("finds nothing past the end or where there is no text", () => {
    expect(visibleTextRange([layOut(chapter(LONG), 5, false)], "horizontal")).toBeNull();
    expect(visibleTextRange([layOut(chapter("<p><img src='a.png'></p>"), 0, false)], "horizontal")).toBeNull();
  });

  it("spans both panes of a spread", () => {
    const left = layOut(chapter(LONG), 1, false);
    const right = layOut(chapter(LONG), 2, false);
    expect(visibleTextRange([left, right], "horizontal")).toEqual({ start: 10, end: 29 });
  });

  it("finds nothing in a frame whose document is gone", () => {
    const gone = { get contentDocument(): Document { throw new Error("detached"); } };
    expect(visibleTextRange([gone as unknown as HTMLIFrameElement], "horizontal")).toBeNull();
  });
});

describe("pageOfTextOffset", () => {
  it("finds the page a character is on", () => {
    const iframe = layOut(chapter(LONG), 0, false);
    expect(pageOfTextOffset(iframe, 0, "horizontal")).toBe(0);
    expect(pageOfTextOffset(iframe, 25, "horizontal")).toBe(2);
    expect(pageOfTextOffset(iframe, 34, "horizontal")).toBe(3);
    const vertical = layOut(chapter(LONG), 2, true);
    expect(pageOfTextOffset(vertical, 15, "vertical")).toBe(1);
  });

  it("finds the page of the first character of a page, not the one before it", () => {
    const doc = chapter(LONG);
    strayBoxes.add(doc);
    const iframe = layOut(doc, 0, false);
    expect(pageOfTextOffset(iframe, 10, "horizontal")).toBe(1);
    expect(pageOfTextOffset(iframe, 20, "horizontal")).toBe(2);
    expect(pageOfTextOffset(iframe, 30, "horizontal")).toBe(3);
  });

  it("does not know the page of a character the chapter does not have", () => {
    const iframe = layOut(chapter(LONG), 0, false);
    expect(pageOfTextOffset(iframe, 35, "horizontal")).toBeUndefined();
    expect(pageOfTextOffset(undefined, 0, "horizontal")).toBeUndefined();
  });
});
