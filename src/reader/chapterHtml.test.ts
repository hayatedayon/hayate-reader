// @vitest-environment jsdom
// 用意したフォントはどれも同梱したものなので、@font-face の URL をアプリの文書の場所 (window.location) から作る
import { describe, expect, it } from "vitest";
import type { ChapterContent } from "../types/epub";
import type { ThemeSettings } from "../hooks/useTheme";
import {
  baseLineHeightPx,
  buildChapterHtml,
  joinsSpread,
  lineHeightRatio,
  markHeadingsBeforeText,
  maxPaneWidth,
  pageInsets,
  reflowLayoutKey,
} from "./chapterHtml";
import { readableTextNodes, textOffsetAt } from "./textPosition";

describe("a heading followed by text that no element wraps", () => {
  const MARK = "data-text-follows";

  it("marks the heading when text comes right after it, also past whitespace, br and comments", () => {
    expect(markHeadingsBeforeText("<h2>見出し</h2>本文です。")).toBe(`<h2 ${MARK}>見出し</h2>本文です。`);
    expect(markHeadingsBeforeText('<div><h3 class="a" id="x">見出し</h3>\n  本文</div>')).toBe(
      `<div><h3 ${MARK} class="a" id="x">見出し</h3>\n  本文</div>`
    );
    expect(markHeadingsBeforeText("<h1>A</h1><br/>\n<br />本文<br/>")).toBe(`<h1 ${MARK}>A</h1><br/>\n<br />本文<br/>`);
    expect(markHeadingsBeforeText("<h4>A</h4><!-- 区切り -->\n本文")).toBe(`<h4 ${MARK}>A</h4><!-- 区切り -->\n本文`);
    expect(markHeadingsBeforeText("<H2>A <em>b</em></H2>本文")).toBe(`<H2 ${MARK}>A <em>b</em></H2>本文`);
  });

  it("stays fast and leaves the text alone when many headings are never closed", () => {
    const chapter = `<h2>見出し<p>${"あ".repeat(100)}</p>`.repeat(8000);
    const started = performance.now();
    expect(markHeadingsBeforeText(chapter)).toBe(chapter);
    // 閉じていない見出しごとに章の最後まで探すと、数秒かかっていた
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("leaves a heading alone when an element, a closing tag or nothing follows it", () => {
    for (const html of [
      "<h2>見出し</h2><p>本文</p>",
      "<h2>見出し</h2>\n<p>本文</p>",
      "<div><h2>見出し</h2></div>本文",
      "<h2>見出し</h2><br/></div>",
      "<h2>見出し</h2>",
      "<h2>見出し</h2><span>本文</span>",
      "<p>本文だけ</p>",
      "<hr/>本文",
      "<header>本文</header>",
    ]) {
      expect(markHeadingsBeforeText(html), html).toBe(html);
    }
  });

  it("decides each heading by its own closing tag", () => {
    expect(markHeadingsBeforeText("<h1>A</h1><h2>B</h2>本文<h2>C</h2><p>x</p>")).toBe(
      `<h1>A</h1><h2 ${MARK}>B</h2>本文<h2>C</h2><p>x</p>`
    );
    expect(markHeadingsBeforeText("<h2>A</h2><p>x</p><h2>B</h2>本文")).toBe(`<h2>A</h2><p>x</p><h2 ${MARK}>B</h2>本文`);
    expect(markHeadingsBeforeText('<h2 title="a>b">見出し</h2>本文')).toBe(`<h2 ${MARK} title="a>b">見出し</h2>本文`);
  });

  it("changes nothing but that attribute: the same text nodes in the same elements, so the same reading positions", () => {
    const body =
      "<section><h2>第一章</h2>\n風が吹くと、<br/>野原の草が揺れた。<br/>\n</section>" +
      "<h3>二</h3>\n本文は<ruby>猫<rt>ねこ</rt></ruby>のこと。";
    const parse = (html: string) => new DOMParser().parseFromString(`<body><div id="epub-content-wrapper">${html}</div></body>`, "text/html");
    const before = parse(body);
    const after = parse(markHeadingsBeforeText(body));
    expect(after.querySelectorAll("[data-text-follows]")).toHaveLength(2);
    const shape = (doc: Document) => [...doc.querySelectorAll("*")].map((el) => el.localName);
    expect(shape(after)).toEqual(shape(before));
    const data = (doc: Document) => readableTextNodes(doc).map((node) => node.data);
    expect(data(after)).toEqual(data(before));
    const offsets = (doc: Document) => readableTextNodes(doc).map((node) => textOffsetAt(doc, node, 0));
    expect(offsets(after)).toEqual(offsets(before));
    // 開始タグの印を除けば、元の文字列と同じ
    expect(markHeadingsBeforeText(body).replaceAll(` ${MARK}`, "")).toBe(body);
  });

  it("is applied to the body of a reflowable chapter, and the heading box rule covers the marked heading", () => {
    const html = buildChapterHtml(chapter("<html><body><h2>見出し</h2>本文</body></html>"), settings, "horizontal");
    expect(html).toContain(`<div id="epub-content-wrapper"><h2 ${MARK}>見出し</h2>本文</div>`);
    expect(html).toContain(`:is(h1, h2, h3, h4, h5, h6)[${MARK}]::after`);
    // 固定レイアウトの章は触らない
    const fixed = buildChapterHtml(chapter("<html><body><h2>見出し</h2>本文</body></html>"), settings, "horizontal", {
      fixed: { viewport: { width: 600, height: 800 }, scale: 1 },
    });
    expect(fixed).not.toContain(`<h2 ${MARK}>`);
  });

  it("anchors the left page of a fixed spread to its inner right edge and avoids float32 underflow", () => {
    const fixed = { viewport: { width: 1178, height: 1667 }, scale: 598 / 1178 };
    const leftHtml = buildChapterHtml(chapter("<html><body><img src='a.png'/></body></html>"), settings, "horizontal", {
      fixed,
      side: "left",
    });
    expect(leftHtml).toContain("transform-origin: top right;");
    expect(leftHtml).toContain("right: 0;");
    expect(leftHtml).not.toContain("transform-origin: top left;");

    const rightHtml = buildChapterHtml(chapter("<html><body><img src='b.png'/></body></html>"), settings, "horizontal", {
      fixed,
      side: "right",
    });
    expect(rightHtml).toContain("transform-origin: top left;");
    expect(rightHtml).toContain("left: 0;");

    const scaleMatch = /transform:\s*scale\(([^)]+)\)/.exec(leftHtml);
    expect(scaleMatch).not.toBeNull();
    const scale = Number(scaleMatch![1]);
    expect(Math.fround(scale) * 1178).toBeGreaterThanOrEqual(598);
  });
});

const settings: ThemeSettings = {
  theme: "light",
  customThemes: [],
  fontSize: 18,
  lineHeight: 1.8,
  fontFamily: "ud-mincho",
  customFont: "",
  spreadMode: "none",
  prerenderAhead: 4,
  margin: 32,
  gutter: 64,
  pageWidth: "book",
  letterSpacing: 0,
  showRuby: true,
};

const chapter = (content: string): ChapterContent => ({ id: "ch1", href: "text/ch1.xhtml", content });
// 先頭に入る CSP の meta (chapterCsp.test.ts が確かめる) を除いた、残りの組み立てを見る
const withoutCsp = (html: string): string => html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "");

describe("buildChapterHtml", () => {
  it("injects the theme into an existing head and wraps the body for pagination", () => {
    const html = buildChapterHtml(
      chapter('<html><head><title>t</title></head><body class="main"><p>本文</p></body></html>'),
      settings,
      "horizontal"
    );
    expect(html).toMatch(/<title>t<\/title><style id="epub-theme">[\s\S]*<\/style><\/head>/);
    expect(html).toContain('<body class="main"><div id="epub-content-wrapper"><p>本文</p></div></body>');
    expect(html).toContain("writing-mode: horizontal-tb");
  });

  it("keeps the book's selectors as written, even with $ patterns in them", () => {
    // 本のセレクタは上書きのスタイルに入る。`$'`・`$&` を置き換えの記法として読むと、
    // 本文がスタイルの中に写されてしまう。
    for (const content of [
      "<html><head><style>.a$'x { font-family: monospace }</style></head><body><p>BODY-TEXT</p></body></html>",
      "<html><body><style>.a$&x { font-family: monospace }</style><p>BODY-TEXT</p></body></html>",
    ]) {
      const html = buildChapterHtml(chapter(content), settings, "horizontal");
      const theme = /<style id="epub-theme">([\s\S]*?)<\/style>/.exec(html)?.[1] ?? "";
      expect(theme).toMatch(/\.a\$['&]x/);
      expect(html.split("BODY-TEXT")).toHaveLength(2);
    }
  });

  it("adds a head when the document has none", () => {
    const html = buildChapterHtml(chapter("<html><body><p>x</p></body></html>"), settings, "horizontal");
    expect(withoutCsp(html)).toMatch(/^<html><head><style id="epub-theme">/);
  });

  it("wraps a bare fragment in a complete document", () => {
    const html = buildChapterHtml(chapter("<p>fragment</p>"), settings, "horizontal");
    expect(withoutCsp(html)).toMatch(/^<!DOCTYPE html><html><head><style id="epub-theme">/);
    expect(html).toContain('<div id="epub-content-wrapper"><p>fragment</p></div></body></html>');
  });

  it("gives a chapter without a language the language of the book", () => {
    // 読書 UD は、日本語の文書の中の引用符を全角のままにする。言語の無い章を本の言語で組む
    const html = buildChapterHtml(chapter("<html><body><p>“x”</p></body></html>"), settings, "horizontal", {
      language: "ja",
    });
    expect(withoutCsp(html)).toMatch(/^<html lang="ja"><head>/);
    const fragment = buildChapterHtml(chapter("<p>x</p>"), settings, "horizontal", { language: "en-GB" });
    expect(fragment).toContain('<html lang="en-GB"><head>');
  });

  it("keeps the language the chapter gives, and ignores a language that is not a language tag", () => {
    const own = buildChapterHtml(
      chapter('<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="en"><body><p>x</p></body></html>'),
      settings,
      "horizontal",
      { language: "ja" }
    );
    expect(own).toContain('<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="en">');
    expect(own).not.toContain('lang="ja"');
    // 書誌の値は本から来る。属性を閉じる文字を含むものは書かない
    for (const language of ['ja" onload="x', "", "日本語", "j"]) {
      const html = buildChapterHtml(chapter("<html><body><p>x</p></body></html>"), settings, "horizontal", { language });
      expect(withoutCsp(html)).toMatch(/^<html><head>/);
    }
  });

  it("applies the vertical writing mode, theme and font, and keeps the book monospace classes", () => {
    const html = buildChapterHtml(
      chapter('<html><head><style>.src { font-family: monospace }</style></head><body><p class="src">x</p></body></html>'),
      { ...settings, theme: "dark", fontFamily: "ud-gothic" },
      "vertical"
    );
    expect(html).toContain("writing-mode: vertical-rl");
    expect(html).toContain("background: #1a1a1a !important");
    expect(html).toContain('"Noto Sans CJK JP"');
    expect(html).toContain(':is(pre, code, kbd, samp, tt, [style*="mono" i], [style*="courier" i], .src)');
  });

  it("keeps a picture in the text inside the top and bottom margins", () => {
    // 1 ページに 1 枚だけの画像が下の余白にはみ出すと、余白に重ねた読書位置の表示と重なる
    for (const writingMode of ["vertical", "horizontal"] as const) {
      const html = buildChapterHtml(chapter('<p><img src="a.png"/></p>'), { ...settings, margin: 40 }, writingMode);
      expect(html, writingMode).toContain("max-height: calc(100vh - 80px)");
      expect(html, writingMode).toContain("max-width: calc(100vw - 80px)");
    }
  });

  it("marks image-only pages and unwraps their SVG cover", () => {
    const html = buildChapterHtml(
      chapter('<html><body><svg viewBox="0 0 6 8"><image width="6" height="8" xlink:href="c.png"/></svg></body></html>'),
      settings,
      "horizontal",
      { imageOnly: true }
    );
    expect(html).toContain('<div id="epub-content-wrapper" class="epub-image-page"><img src="c.png" alt="" /></div>');
  });

  it("scales pre-paginated pages from their declared viewport", () => {
    const html = buildChapterHtml(
      chapter('<html><head></head><body><img src="p.jpg"/></body></html>'),
      settings,
      "horizontal",
      { fixed: { viewport: { width: 1072, height: 1448 }, scale: 0.5 } }
    );
    expect(html).toContain("width: 1072px !important");
    expect(html).toContain("height: 1448px !important");
    expect(html).toContain("transform: scale(0.5)");
  });

  it("paints a custom theme into both reflowable and fixed-layout pages", () => {
    const custom: ThemeSettings = {
      ...settings,
      theme: "custom-mint",
      customThemes: [{ id: "custom-mint", name: "Mint", background: "#e8f5ee", text: "#1f3a2e", link: "#2a7f62" }],
    };
    const reflow = buildChapterHtml(chapter('<p><a href="#n">note</a></p>'), custom, "horizontal");
    expect(reflow).toContain("background: #e8f5ee !important");
    expect(reflow).toContain("color: #1f3a2e !important");
    expect(reflow).toContain("color: #2a7f62 !important");

    const fixed = buildChapterHtml(chapter('<img src="p.jpg"/>'), custom, "horizontal", {
      fixed: { viewport: { width: 600, height: 800 }, scale: 1 },
    });
    expect(fixed).toContain("background: #e8f5ee !important");
  });
});

describe("high contrast and forced colors in the chapter", () => {
  const styleOf = (html: string) => /<style id="epub-theme">([\s\S]*?)<\/style>/.exec(html)?.[1] ?? "";
  const reflow = () => styleOf(buildChapterHtml(chapter("<html><body><p>本文</p></body></html>"), settings, "horizontal"));

  it("underlines links under prefers-contrast: more", () => {
    expect(reflow()).toMatch(/@media \(prefers-contrast: more\) \{\s*a \{\s*text-decoration: underline !important;/);
  });

  it("stops a book's own animations and transitions when the reader asks for less motion", () => {
    const fixed = styleOf(buildChapterHtml(chapter("<html><body><p>本文</p></body></html>"), settings, "horizontal", { fixed: { viewport: { width: 600, height: 800 }, scale: 1 } }));
    for (const css of [reflow(), fixed]) {
      expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\*, \*::before, \*::after \{\s*animation: none !important;\s*transition: none !important;/);
    }
  });

  it("tells the four marker colors apart by their underline under forced colors", () => {
    const css = reflow();
    const block = /@media \(forced-colors: active\) \{([\s\S]*?)\n {4}\}/.exec(css)?.[1] ?? "";
    const styles = ["yellow", "green", "blue", "pink"].map((color) => {
      const rule = new RegExp(`::highlight\\(hayate-${color}\\) \\{([^}]*)\\}`).exec(block)?.[1] ?? "";
      expect(rule, color).toContain("background-color: Highlight");
      expect(rule, color).toContain("color: HighlightText");
      return /text-decoration: underline (\w+)/.exec(rule)?.[1];
    });
    expect(new Set(styles).size).toBe(4);
  });
});

describe("a writing mode the reader chose", () => {
  const vertical = chapter(
    "<html><head><style>html { writing-mode: vertical-rl } .yoko { writing-mode: horizontal-tb }</style></head><body><p>本文</p></body></html>"
  );

  it("leaves the book's own writing modes alone when it is not turned", () => {
    const html = buildChapterHtml(vertical, settings, "vertical");
    expect(html).not.toMatch(/\* \{\s*writing-mode: vertical-rl !important/);
  });

  it("turns every element the way the reader chose, over the book", () => {
    const horizontal = buildChapterHtml(vertical, settings, "horizontal", { forceWritingMode: true });
    expect(horizontal).toMatch(
      /html, body, #epub-content-wrapper, #epub-content-wrapper \* \{\s*writing-mode: horizontal-tb !important;/
    );
    expect(horizontal).toMatch(/#epub-content-wrapper \{[^}]*writing-mode: horizontal-tb;/);

    const turned = buildChapterHtml(chapter("<p>text</p>"), settings, "vertical", { forceWritingMode: true });
    expect(turned).toMatch(
      /html, body, #epub-content-wrapper, #epub-content-wrapper \* \{\s*writing-mode: vertical-rl !important;/
    );
  });

  it("never turns a page of fixed layout", () => {
    const html = buildChapterHtml(vertical, settings, "horizontal", {
      fixed: { viewport: { width: 600, height: 800 }, scale: 1 },
      forceWritingMode: true,
    });
    expect(html).not.toContain("writing-mode: horizontal-tb !important");
  });
});

describe("page margin, letter spacing and ruby", () => {
  it("pads a page with the margin as the settings say it", () => {
    expect(pageInsets(settings, "single", "vertical")).toEqual({ top: 32, right: 32, bottom: 32, left: 32 });
    expect(pageInsets({ ...settings, margin: 0 }, "single", "horizontal")).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
  });

  it("gives the pages of a spread half the gutter each, on the sides they share", () => {
    expect(pageInsets(settings, "left", "vertical")).toEqual({ top: 32, right: 32, bottom: 32, left: 32 });
    const touching = { ...settings, margin: 24, gutter: 0 };
    expect(pageInsets(touching, "left", "vertical")).toEqual({ top: 24, right: 0, bottom: 24, left: 24 });
    expect(pageInsets(touching, "right", "vertical")).toEqual({ top: 24, right: 24, bottom: 24, left: 0 });
  });

  it("makes vertical text a whole number of lines wide, leaving the rest outside", () => {
    // 18px で 1.8 の行は 32px 間隔 (32.4px を整数に丸める。baseLineHeightPx)。中央の余白が無く
    // 余白が 32px の幅 600px の右ページは 568px あり、17 行 (544px) と 1px のゆとり、外側 (右) に回した 23px
    const touching = { ...settings, gutter: 0 };
    const right = pageInsets(touching, "right", "vertical", 600);
    expect(right).toEqual({ top: 32, right: 55, bottom: 32, left: 0 });
    const left = pageInsets(touching, "left", "vertical", 600);
    expect(left).toEqual({ top: 32, right: 0, bottom: 32, left: 55 });
    // 1 ページだけなら両側で分ける
    const single = pageInsets(settings, "single", "vertical", 600);
    expect(single.left).toBeCloseTo(single.right);
    expect(single.left + single.right).toBeCloseTo(600 - 16 * 32 - 1);
    // 横書きは、ページを横切る行の格子に乗らない
    expect(pageInsets(settings, "right", "horizontal", 600)).toEqual(pageInsets(settings, "right", "horizontal"));
  });

  it("runs a spread of vertical text as one page when there is no gutter, and keeps horizontal pages apart", () => {
    expect(joinsSpread("vertical", { gutter: 0 })).toBe(true);
    expect(joinsSpread("vertical", { gutter: 4 })).toBe(false);
    expect(joinsSpread("horizontal", { gutter: 0 })).toBe(false);
  });

  it("adds no space between the paragraphs of vertical text, which would move the lines off the grid", () => {
    expect(buildChapterHtml(chapter("<p>x</p>"), settings, "vertical")).toMatch(/p, div, section, article \{[^}]*margin: 0;/);
    expect(buildChapterHtml(chapter("<p>x</p>"), settings, "horizontal")).toContain("margin: 0 0 0.8em 0;");
  });

  it("keeps the columns one viewport apart with uneven sides", () => {
    const html = buildChapterHtml(chapter("<p>x</p>"), { ...settings, margin: 16, gutter: 80 }, "horizontal", {
      side: "right",
    });
    expect(html).toContain("padding: 16px 16px 16px 40px");
    expect(html).toContain("column-width: calc(100vw - 56px)");
    expect(html).toContain("column-gap: 56px");
  });

  it("keeps two characters between horizontal pages, so their lines do not run together", () => {
    // 18px なら 36px より狭くしない。各ページの内側に 18px ずつ
    const touching = { ...settings, gutter: 0 };
    expect(pageInsets(touching, "left", "horizontal")).toMatchObject({ right: 18, left: 32 });
    expect(pageInsets(touching, "right", "horizontal")).toMatchObject({ right: 32, left: 18 });
    expect(pageInsets({ ...touching, fontSize: 24 }, "left", "horizontal").right).toBe(24);
    // 広い設定はそのまま
    expect(pageInsets({ ...settings, gutter: 80 }, "left", "horizontal").right).toBe(40);
    // 0 の縦書きのページは 1 枚につなぐ (joinsSpread を参照) ので、何も足さない
    expect(pageInsets(touching, "left", "vertical").right).toBe(0);
    // 1 ページだけなら内側は無い
    expect(pageInsets(touching, "single", "horizontal")).toMatchObject({ right: 32, left: 32 });
  });

  it("lays the columns out one viewport apart at any margin", () => {
    const wide = { ...settings, margin: 80 };
    const horizontal = buildChapterHtml(chapter("<p>x</p>"), wide, "horizontal");
    expect(horizontal).toContain("padding: 80px 80px 80px 80px");
    expect(horizontal).toContain("column-width: calc(100vw - 160px)");
    expect(horizontal).toContain("column-gap: 160px");
    const vertical = buildChapterHtml(chapter("<p>x</p>"), wide, "vertical");
    expect(vertical).toContain("column-width: calc(100vh - 160px)");
    const none = buildChapterHtml(chapter("<p>x</p>"), { ...settings, margin: 0 }, "horizontal");
    expect(none).toContain("column-width: calc(100vw - 0px)");
  });

  it("keeps a page as wide as the window to lines of forty characters, for horizontal text only", () => {
    // 18px の文字 40 字と、両側の 32px
    expect(maxPaneWidth("horizontal", settings, "single")).toBe(40 * 18 + 64);
    // 字間を広げると 1 文字がもっと場所をとる。見開きのページは内側に中央の余白の半分を持つ
    expect(maxPaneWidth("horizontal", { ...settings, letterSpacing: 0.1 }, "left")).toBeCloseTo(40 * 18 * 1.1 + 64);
    expect(maxPaneWidth("vertical", settings, "single")).toBe(Infinity);
  });

  it("leaves the book's letter spacing alone unless some is asked for", () => {
    expect(buildChapterHtml(chapter("<p>x</p>"), settings, "vertical")).not.toContain("letter-spacing");
    const spaced = buildChapterHtml(chapter("<p>x</p>"), { ...settings, letterSpacing: 0.05 }, "vertical");
    expect(spaced).toContain("letter-spacing: 0.05em !important");
    // ルビと縦中横は自分の字間のまま
    expect(spaced).toMatch(/rt,[\s\S]*text-combine[\s\S]*letter-spacing: normal !important/);
  });

  it("draws Aozora kunten with ::after, taking no room, and sets them differently in each direction", () => {
    const vertical = buildChapterHtml(chapter("<p>不</p>"), settings, "vertical");
    const horizontal = buildChapterHtml(chapter("<p>不</p>"), settings, "horizontal");
    for (const html of [vertical, horizontal]) {
      expect(html).toContain("content: attr(data-kunten)");
      expect(html).toMatch(/\.aozora-kaeri::after, \.aozora-okuri::after \{[^}]*inline-size: 0;[^}]*position: relative;/);
      expect(html).toMatch(/\.aozora-kaeri::before, \.aozora-okuri::before \{\s*content: "\\2060";/);
    }
    // 縦書きは返り点が左 (left が負)、送り仮名が右。横書きは、どちらも字の下
    expect(vertical).toMatch(/\.aozora-kaeri::after \{ direction: rtl; left: -1\.5em;/);
    expect(vertical).toMatch(/\.aozora-okuri::after \{ direction: ltr; left: 1\.5em;/);
    expect(horizontal).toMatch(/\.aozora-kaeri::after \{ direction: ltr; left: -2em; top: 1em;/);
    expect(horizontal).toMatch(/\.aozora-okuri::after \{ direction: ltr; left: -1em; top: 1em;/);
    // 字間を広げても、訓点の文字は自分の字間のまま
    const spaced = buildChapterHtml(chapter("<p>不</p>"), { ...settings, letterSpacing: 0.05 }, "vertical");
    expect(spaced).toMatch(/\.aozora-kaeri::after,[\s\S]*letter-spacing: normal !important/);
  });

  it("puts an Aozora left ruby on the under side and pulls it back from that side", () => {
    for (const mode of ["vertical", "horizontal"] as const) {
      const html = buildChapterHtml(chapter("<p>x</p>"), settings, mode);
      expect(html).toMatch(/ruby\.aozora-ruby-left \{\s*ruby-position: under;/);
      expect(html).toMatch(/ruby\.aozora-ruby-left > rt \{\s*margin-block-start: 0 !important;\s*margin-block-end: -1\.5em !important;/);
    }
  });

  it("sets an Aozora warichu as a half-size inline box that is centred on the line in each direction", () => {
    for (const [mode, align] of [["vertical", "text-top"], ["horizontal", "middle"]] as const) {
      const html = buildChapterHtml(chapter("<p>x</p>"), settings, mode);
      expect(html).toMatch(/\.aozora-warichu \{[^}]*display: inline-block;[^}]*max-inline-size: 100%;[^}]*font-size: 0\.5em;/);
      expect(html).toMatch(new RegExp(`\\.aozora-warichu \\{[^}]*vertical-align: ${align};`));
    }
  });

  it("hides ruby only when asked to", () => {
    expect(buildChapterHtml(chapter("<p>x</p>"), settings, "vertical")).not.toMatch(/rt, rp \{\s*display: none/);
    expect(buildChapterHtml(chapter("<p>x</p>"), { ...settings, showRuby: false }, "vertical")).toMatch(
      /rt, rp \{\s*display: none !important;/
    );
  });

  it("gives every setting that moves the page breaks its own layout key", () => {
    const base = reflowLayoutKey(settings);
    for (const changed of [
      { margin: 44 },
      { gutter: 0 },
      { pageWidth: "window" as const },
      { letterSpacing: 0.02 },
      { showRuby: false },
      { fontSize: 20 },
      { fontFamily: "custom" as const, customFont: "IPAexMincho" },
    ]) {
      expect(reflowLayoutKey({ ...settings, ...changed })).not.toBe(base);
    }
    // 色はページの区切りを動かさない
    expect(reflowLayoutKey({ ...settings, theme: "dark" })).toBe(base);
  });
});

describe("base line pitch", () => {
  const pitch = (fontSize: number, lineHeight: number) => ({ fontSize, lineHeight });

  it("rounds the font size times the ratio to the nearest whole pixel", () => {
    expect(baseLineHeightPx(pitch(32, 1.8))).toBe(58); // 57.6
    expect(baseLineHeightPx(pitch(18, 1.8))).toBe(32); // 32.4
    expect(baseLineHeightPx(pitch(24, 2.2))).toBe(53); // 52.8
    expect(baseLineHeightPx(pitch(17, 1.9))).toBe(32); // 32.3
    expect(baseLineHeightPx(pitch(15, 2.1))).toBe(32); // 31.5 (floating point gives 31.500000000000004 or 31.499999...)
    expect(baseLineHeightPx(pitch(25, 1.5))).toBe(38); // 37.5
    expect(baseLineHeightPx(pitch(12, 1.2))).toBe(14); // minimum settings: 14.4
    expect(baseLineHeightPx(pitch(32, 3))).toBe(96); // maximum settings
  });

  it("is within half a pixel of the setting for every font size and ratio the panel offers", () => {
    let worst = 0;
    for (let size = 12; size <= 32; size++) {
      for (let tenths = 12; tenths <= 30; tenths++) {
        const lineHeight = tenths / 10;
        worst = Math.max(worst, Math.abs(baseLineHeightPx(pitch(size, lineHeight)) - size * lineHeight));
      }
    }
    expect(worst).toBeLessThanOrEqual(0.5 + 1e-9);
  });

  it("writes a ratio whose product with the font size is the whole pitch, after a floor, for every setting", () => {
    // WebKitGTK は行の高さを切り捨てる。単精度の誤差で 1px 縮まないよう、整数の少し上になる
    for (let size = 12; size <= 32; size++) {
      for (let tenths = 12; tenths <= 30; tenths++) {
        const margins = pitch(size, tenths / 10);
        const ratio = lineHeightRatio(margins);
        const computed = Math.fround(Math.fround(ratio) * size);
        expect(Math.floor(computed), `${size}px x ${tenths / 10}`).toBe(baseLineHeightPx(margins));
        expect(computed - baseLineHeightPx(margins)).toBeLessThan(0.001);
      }
    }
  });

  it("writes the ratio, not pixels, so a larger child keeps its own proportion", () => {
    const css = (fontSize: number, lineHeight: number) =>
      /body \{[\s\S]*?line-height: ([^ ]+) !important/.exec(
        buildChapterHtml(chapter("<html><body><p>x</p></body></html>"), { ...settings, fontSize, lineHeight }, "horizontal")
      )?.[1];
    expect(css(32, 1.8)).toBe("1.81250313");
    expect(css(18, 1.8)).toBe("1.77778333");
    expect(css(18, 1.8)).not.toMatch(/px/);
  });

  it("gives the vertical grid the same pitch the CSS lays out", () => {
    // 32px・1.8 → 58px。幅 523px・余白 32px の単独ページ: 459px の中に 7 行 (406px)、ゆとり 1px、余り 52px
    const insets = pageInsets({ ...settings, fontSize: 32 }, "single", "vertical", 523);
    expect(insets.left + insets.right - 64).toBeCloseTo(523 - 64 - 7 * 58 - 1);
  });
  describe("headings on the line grid", () => {
    const heading = (fontSize: number, lineHeight: number, mode: "vertical" | "horizontal" = "vertical") => {
      const html = buildChapterHtml(
        chapter("<html><body><h2>x</h2></body></html>"),
        { ...settings, fontSize, lineHeight },
        mode
      );
      const rule = /\n\s*h1, h2, h3, h4, h5, h6 \{([^}]*)\}/.exec(html)?.[1] ?? "";
      return {
        lineHeight: /line-height: ([^;]+);/.exec(rule)?.[1],
        margin: /margin-block: ([^;]+);/.exec(rule)?.[1],
        important: /line-height: [^;]*!important/.test(rule),
      };
    };

    it("sets the line height to a whole number of body pitches and the margin to 2 lines before and 1 after", () => {
      // 18px・1.8 → 32px
      expect(heading(18, 1.8)).toEqual({ lineHeight: "round(up, 1em, 32px) !important", margin: "64px 32px", important: true });
    });

    it("writes the same rule for horizontal text", () => {
      expect(heading(18, 1.8, "horizontal")).toEqual(heading(18, 1.8, "vertical"));
    });

    it("derives the multiples from the rounded pitch at the edges of the settings", () => {
      // 12px・1.2 → 14.4 → 14px。32px・3 → 96px (行の高さの上限の近く)。24px・2.2 → 52.8 → 53px
      expect(heading(12, 1.2).margin).toBe("28px 14px");
      expect(heading(12, 1.2).lineHeight).toContain("14px");
      expect(heading(32, 3).margin).toBe("192px 96px");
      expect(heading(24, 2.2).margin).toBe("106px 53px");
      for (let size = 12; size <= 32; size++) {
        for (let tenths = 12; tenths <= 30; tenths++) {
          const px = baseLineHeightPx(pitch(size, tenths / 10));
          expect(heading(size, tenths / 10).margin, `${size}px x ${tenths / 10}`).toBe(`${2 * px}px ${px}px`);
        }
      }
    });

    it("keeps a heading together with the margin and 2 body lines after it, cancelled by a negative margin", () => {
      const keep = (fontSize: number, lineHeight: number, mode: "vertical" | "horizontal" = "vertical") => {
        const html = buildChapterHtml(
          chapter("<html><body><h2>x</h2></body></html>"),
          { ...settings, fontSize, lineHeight },
          mode
        );
        const rule = /\n\s*#epub-content-wrapper :has\(~ .*\) :is\(h1, h2, h3, h4, h5, h6\)::after \{([^}]*)\}/.exec(html)?.[1] ?? "";
        return {
          size: /block-size: ([^;]+);/.exec(rule)?.[1],
          margin: /margin-block-end: ([^;]+);/.exec(rule)?.[1],
          clicks: /pointer-events: none;/.test(rule),
          avoid: /h1, h2, h3, h4, h5, h6 \{[^}]*break-inside: avoid;/.test(html),
        };
      };
      expect(keep(18, 1.8)).toEqual({ size: "96px", margin: "-96px", clicks: true, avoid: true });
      expect(keep(18, 1.8, "horizontal")).toEqual(keep(18, 1.8, "vertical"));
      expect(keep(12, 1.2).size).toBe("42px");
      expect(keep(32, 3).size).toBe("288px");
      for (let size = 12; size <= 32; size++) {
        for (let tenths = 12; tenths <= 30; tenths++) {
          const px = baseLineHeightPx(pitch(size, tenths / 10));
          expect(keep(size, tenths / 10), `${size}px x ${tenths / 10}`).toMatchObject({ size: `${3 * px}px`, margin: `${-3 * px}px` });
        }
      }
    });

    it("adds the box after a heading only when something with content follows the heading or one of its ancestors", () => {
      const html = buildChapterHtml(chapter("<html><body><h2>x</h2></body></html>"), settings, "vertical");
      const selector = /\n\s*(:is\(h1, h2, h3, h4, h5, h6\):has\(~ [^\n]*::after,\n\s*:is\(h1, h2, h3, h4, h5, h6\)\[data-text-follows\]::after,\n\s*#epub-content-wrapper :has\(~ [^\n]* :is\(h1, h2, h3, h4, h5, h6\)::after) \{/.exec(html)?.[1];
      expect(selector).toBeTruthy();
      // 見出し自身と、見出しを包む祖先 (wrapper の内側) のどちらに続くときも当てる。どちらにも続かない (章の最後) ときは当てない
      expect(selector).toContain(":is(h1, h2, h3, h4, h5, h6):has(~ :not(br,");
      expect(selector).toContain("#epub-content-wrapper :has(~ :not(br,");
      // 後ろに要素に包まれていない文字が続く見出しは、印 (markHeadingsBeforeText) で当てる
      expect(selector).toContain(":is(h1, h2, h3, h4, h5, h6)[data-text-follows]::after");
      // 空の要素・br・表示されない要素は数えず、置換要素 (img・hr) は数える
      expect(selector).toContain("[hidden], :empty:not(img, hr,");
      // 見出しの箱を足す規則は、全見出しに当てる旧い形 (h1::after, …) ではない
      expect(html).not.toMatch(/\n\s*h1::after, h2::after/);
    });

    it("rounds the line height up from the heading's own font size, so a larger heading takes 2 lines", () => {
      // 1em は見出し自身の文字の大きさ。32px の行送りに 36px の見出しの文字は 64px になる (ブラウザの計算)
      expect(heading(18, 1.8).lineHeight).toMatch(/^round\(up, 1em, 32px\)/);
    });
  });
});
