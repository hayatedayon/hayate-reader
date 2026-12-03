import { describe, expect, it } from "vitest";
import {
  extractHorizontalSelectors,
  extractMonospaceSelectors,
  extractRubyUnderSelectors,
  chapterIsImageOnly,
  isImageOnlyChapter,
  unwrapSvgImage,
} from "./content";

describe("chapterIsImageOnly", () => {
  it("answers like isImageOnlyChapter, and reads each chapter once", () => {
    const cover = { id: "c", href: "c.xhtml", content: '<body><img src="c.jpg"/></body>' };
    const text = { id: "t", href: "t.xhtml", content: "<body><p>本文</p></body>" };
    expect(chapterIsImageOnly(cover)).toBe(true);
    expect(chapterIsImageOnly(text)).toBe(false);
    // 同じ章は覚えた答えを返す (マークアップは変わらない前提)
    cover.content = "<body><p>changed</p></body>";
    expect(chapterIsImageOnly(cover)).toBe(true);
  });
});

describe("isImageOnlyChapter", () => {
  it("accepts a single picture without text", () => {
    expect(isImageOnlyChapter('<html><body><div class="cover"><img src="c.jpg"/></div></body></html>')).toBe(true);
    expect(isImageOnlyChapter('<body><svg><image href="c.jpg"/></svg>&nbsp;</body>')).toBe(true);
  });

  it("ignores comments, scripts and styles", () => {
    expect(
      isImageOnlyChapter('<body><!-- cover --><style>p { color: red }</style><img src="c.jpg"/></body>')
    ).toBe(true);
  });

  it("rejects text or more than one picture", () => {
    expect(isImageOnlyChapter('<body><p>本文</p><img src="a.jpg"/></body>')).toBe(false);
    expect(isImageOnlyChapter('<body><img src="a.jpg"/><img src="b.jpg"/></body>')).toBe(false);
    expect(isImageOnlyChapter("<body><p>text only</p></body>")).toBe(false);
  });

  it("keeps room for an Aozora caption that is rendered without text nodes", () => {
    expect(isImageOnlyChapter('<body><p><img src="a.png"/><span class="aozora-image-label" data-label="山と川"></span></p></body>')).toBe(false);
  });
});

describe("unwrapSvgImage", () => {
  it("turns a lone SVG image into a plain img", () => {
    expect(
      unwrapSvgImage('<svg viewBox="0 0 600 800"><image width="600" height="800" xlink:href="cover.jpg"/></svg>')
    ).toBe('<img src="cover.jpg" alt="" />');
  });

  it("leaves anything else alone", () => {
    const withText = '<svg><image href="c.jpg"/><text>title</text></svg>';
    expect(unwrapSvgImage(withText)).toBe(withText);
    const plain = '<p><img src="c.jpg"/></p>';
    expect(unwrapSvgImage(plain)).toBe(plain);
  });
});

describe("selector extraction from the book stylesheet", () => {
  const html = `<html><head>
    <style>
      .code { font-family: "Courier New", monospace; }
      p { font-family: serif; }
      @media screen { .listing { font-family: Menlo } }
    </style>
    <style>
      .tcy { -webkit-text-combine: horizontal; }
      .yoko{writing-mode:horizontal-tb}
      .under rt { ruby-position: under }
      .legacy { -webkit-ruby-position: after }
    </style>
  </head><body></body></html>`;

  it("finds monospace rules, including ones inside at-rules", () => {
    expect(extractMonospaceSelectors(html)).toEqual([".code", ".listing"]);
  });

  it("finds horizontal-in-vertical rules", () => {
    expect(extractHorizontalSelectors(html)).toEqual([".tcy", ".yoko"]);
  });

  it("finds ruby placed under the base", () => {
    expect(extractRubyUnderSelectors(html)).toEqual([".under rt", ".legacy"]);
  });
});
