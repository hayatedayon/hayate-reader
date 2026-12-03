// @vitest-environment jsdom
// 同梱したフォントの @font-face は、アプリの文書の場所 (window.location) から絶対の URL を作る
import { describe, expect, it } from "vitest";
import type { ThemeSettings } from "../hooks/useTheme";
import { buildChapterHtml } from "./chapterHtml";

const settings: ThemeSettings = {
  theme: "light",
  customThemes: [],
  fontSize: 18,
  lineHeight: 1.8,
  fontFamily: "rin-mincho",
  customFont: "",
  spreadMode: "none",
  prerenderAhead: 4,
  margin: 32,
  gutter: 64,
  pageWidth: "book",
  letterSpacing: 0,
  showRuby: true,
};

const chapter = { id: "ch1", href: "text/ch1.xhtml", content: "<p>本文</p>" };

describe("buildChapterHtml with a bundled font", () => {
  it("declares the bundled font by an absolute URL, since the chapter is a blob: document", () => {
    const html = buildChapterHtml(chapter, settings, "vertical");
    const base = new URL(import.meta.env.BASE_URL, window.location.href).href;
    expect(html).toContain(`src: url("${base}fonts/RinMincho/RinMincho-Regular.ttf")`);
    expect(html).toContain('font-family: "RinMincho", "Dokusho UD Mincho", "Noto Serif CJK JP"');
    // 倫明朝に無い字のための読書 UD明朝も、同じ文書で読めること
    expect(html).toContain(`src: url("${base}fonts/DokushoUD/DokushoUDMincho-Regular.woff2")`);
  });

  it("declares the bundled Dokusho UD fonts for the UD presets", () => {
    const html = buildChapterHtml(chapter, { ...settings, fontFamily: "ud-gothic" }, "horizontal");
    expect(html).toContain("fonts/DokushoUD/DokushoUDGothic-Regular.woff2");
    expect(html).toContain('font-family: "Dokusho UD Gothic", "Noto Sans CJK JP"');
  });

  it("leaves the @font-face out for a font of the computer", () => {
    const html = buildChapterHtml(chapter, { ...settings, fontFamily: "custom", customFont: "IPAexMincho" }, "vertical");
    expect(html).not.toContain("/fonts/");
    expect(html).toContain('font-family: "IPAexMincho", "Noto Serif CJK JP"');
  });
});
