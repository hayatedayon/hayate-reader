// @vitest-environment jsdom
// 章の文書の先頭の CSP の meta の位置 (chapterHtml.ts の withChapterCsp)。CSP の中身と
// tauri.conf.json との揃いは chapterCsp.test.ts が確かめる。
import { describe, expect, it } from "vitest";
import type { ThemeSettings } from "../hooks/useTheme";
import type { ChapterContent } from "../types/epub";
import { buildChapterHtml, CHAPTER_CSP } from "./chapterHtml";

describe("where the meta goes", () => {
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
  const build = (content: string, fixed?: boolean): string =>
    buildChapterHtml({ id: "c", href: "c.xhtml", content } as ChapterContent, settings, "horizontal", fixed ? { fixed: { viewport: { width: 600, height: 800 }, scale: 0.5 } } : {});
  const META = /<meta http-equiv="Content-Security-Policy"[^>]*>/;
  // blob の文書は UTF-8 のバイト列で、先頭の BOM は復号が外す。同じ通りに読む
  const parseDoc = (html: string): Document =>
    new DOMParser().parseFromString(new TextDecoder().decode(new TextEncoder().encode(html)), "text/html");

  const shapes: Record<string, string> = {
    "doctype and head": "<!DOCTYPE html><html><head><title>t</title></head><body><p>x</p></body></html>",
    "xhtml with an xml declaration": '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head><body><p>x</p></body></html>',
    "a legacy doctype": '<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd"><html><head></head><body><p>x</p></body></html>',
    "a comment before the doctype": "<!-- c -->\n<!doctype html><html><body><p>x</p></body></html>",
    "a byte order mark": "\uFEFF<!DOCTYPE html><html><head></head><body><p>x</p></body></html>",
    "no doctype": "<html><head><title>t</title></head><body><p>x</p></body></html>",
    "no head": "<!DOCTYPE html><html><body><p>x</p></body></html>",
    "no html": "<body><p>x</p></body>",
    "a bare fragment": "<p>x</p>",
    "two heads": "<!DOCTYPE html><html><head><title>a</title></head><head><title>b</title></head><body><p>x</p></body></html>",
    "content before html": '<!DOCTYPE html><img src="http://127.0.0.1:1/a.png"><html><head></head><body><p>x</p></body></html>',
    "a head that is not closed": "<!DOCTYPE html><html><head><title>t</title><body><p>x</p></body></html>",
  };

  for (const [name, content] of Object.entries(shapes)) {
    it(`comes first in the document, without changing its mode: ${name}`, () => {
      const html = build(content);
      expect(html.match(new RegExp(META, "g"))).toHaveLength(1);
      const before = html.slice(0, html.search(META));
      // meta の前にあるのは、doctype・空白・コメント・XML 宣言だけ
      expect(before.replace(/<!doctype[^>]*>|<!--[\s\S]*?-->|<\?[^>]*>|\s/gi, "")).toBe("");
      const doc = parseDoc(html);
      expect(doc.head.firstElementChild?.getAttribute("http-equiv")).toBe("Content-Security-Policy");
      expect(doc.head.firstElementChild?.getAttribute("content")).toBe(CHAPTER_CSP);
      // 描画モードは、meta を除いたものと同じ
      expect(doc.compatMode).toBe(parseDoc(html.replace(META, "")).compatMode);
      // 本の head の中身は head に残り、ページ分けの包む要素は body の中
      // (html の前に内容がある本は、その内容から body が始まり、テーマのスタイルは body に入る。これまでと同じ)
      if (name !== "content before html") {
        expect(doc.head.querySelector("#epub-theme")).not.toBeNull();
        expect(doc.body.firstElementChild?.id).toBe("epub-content-wrapper");
      }
    });
  }

  it("keeps the standards mode of a book with a doctype, and the quirks mode of one without", () => {
    expect(parseDoc(build(shapes["doctype and head"])).compatMode).toBe("CSS1Compat");
    expect(parseDoc(build(shapes["xhtml with an xml declaration"])).compatMode).toBe("CSS1Compat");
    expect(parseDoc(build(shapes["a comment before the doctype"])).compatMode).toBe("CSS1Compat");
    expect(parseDoc(build(shapes["a byte order mark"])).compatMode).toBe("CSS1Compat");
    expect(parseDoc(build(shapes["no doctype"])).compatMode).toBe("BackCompat");
    expect(parseDoc(build(shapes["no head"].replace("<!DOCTYPE html>", ""))).compatMode).toBe("BackCompat");
    // 構造の無い断片には、これまでどおり doctype を足す
    expect(parseDoc(build(shapes["a bare fragment"])).compatMode).toBe("CSS1Compat");
  });

  it("is in fixed-layout documents too", () => {
    const html = build(shapes["doctype and head"], true);
    expect(parseDoc(html).head.firstElementChild?.getAttribute("content")).toBe(CHAPTER_CSP);
  });

  it("is not made redundant by the book's own meta: the policies stack, the book's cannot loosen ours", () => {
    const own = `<meta http-equiv="Content-Security-Policy" content="default-src *">`;
    const html = build(`<!DOCTYPE html><html><head>${own}</head><body><p>x</p></body></html>`);
    const metas = [...parseDoc(html).head.querySelectorAll("meta[http-equiv]")];
    expect(metas.map((meta) => meta.getAttribute("content"))).toEqual([CHAPTER_CSP, "default-src *"]);
  });
});
