import { describe, expect, it, vi } from "vitest";
import manifest from "../../scripts/fonts/dokusho-ud.json";
import {
  BUNDLED_FONTS,
  DOKUSHO_UD_GOTHIC,
  DOKUSHO_UD_MINCHO,
  RIN_MINCHO,
  bundledFontFaces,
  bundledFontsIn,
  preloadBundledFonts,
} from "./bundledFonts";

// public/fonts/ のファイルの一覧 (読み込みはしない)
const PUBLIC_FILES = new Set(
  Object.keys(import.meta.glob("../../public/fonts/**/*")).map((file) => file.replace("../../public/", "")),
);

describe("bundled fonts", () => {
  it("every face is a file in public/, next to its license", () => {
    for (const { dir, faces } of BUNDLED_FONTS) {
      for (const { file } of faces) expect(PUBLIC_FILES.has(`${dir}/${file}`), file).toBe(true);
      // OFL は、フォントと一緒に条文を配ることを求める
      expect(PUBLIC_FILES.has(`${dir}/OFL.txt`)).toBe(true);
    }
  });

  it("declares each face with an absolute URL under the app's base", () => {
    const css = bundledFontFaces("http://tauri.localhost/");
    expect(css).toContain('font-family: "RinMincho";');
    expect(css).toContain('src: url("http://tauri.localhost/fonts/RinMincho/RinMincho-Regular.ttf") format("truetype");');
    expect(css).toContain('src: url("http://tauri.localhost/fonts/RinMincho/RinMincho-Bold.ttf") format("truetype");');
    expect(css).toContain("font-weight: 400;");
    expect(css).toContain("font-weight: 700;");
    expect(css).toContain('src: url("http://tauri.localhost/fonts/DokushoUD/DokushoUDMincho-Regular.woff2") format("woff2");');
    expect(css).toContain('font-family: "Dokusho UD Gothic";');
    // 3 つのフォントの Regular と Bold
    expect(css.match(/@font-face/g)).toHaveLength(6);
  });

  it("finds the bundled fonts named in a font stack", () => {
    expect(bundledFontsIn('"RinMincho", "Dokusho UD Mincho", "Noto Serif CJK JP", serif')).toEqual([RIN_MINCHO, DOKUSHO_UD_MINCHO]);
    expect(bundledFontsIn('"IPAexMincho", "Noto Serif CJK JP", serif')).toEqual([]);
  });

  // 章は文書ごとにフォントを読み直す。アプリのファイル (tauri://) にはキャッシュが効かないので、
  // 1 度読んで blob: URL で渡す
  it("points at a font by a blob: URL once it is read, and reads each file once", async () => {
    const fetchMock = vi.fn(async () => new Response(new Uint8Array([0, 1, 0, 0])));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const base = "http://preload.localhost/";
      await Promise.all([preloadBundledFonts([RIN_MINCHO], base), preloadBundledFonts([RIN_MINCHO], base)]);
      expect(fetchMock).toHaveBeenCalledTimes(RIN_MINCHO.faces.length);
      await preloadBundledFonts([RIN_MINCHO], base);
      expect(fetchMock).toHaveBeenCalledTimes(RIN_MINCHO.faces.length);
      const css = bundledFontFaces(base);
      expect(css).toMatch(/font-family: "RinMincho";\n {2}src: url\("blob:/);
      expect(css).not.toContain(`${base}fonts/RinMincho/`);
      // 読んでいないフォントは、アプリの URL のまま
      expect(css).toContain(`src: url("${base}fonts/DokushoUD/DokushoUDMincho-Regular.woff2")`);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps the app's URL for a font it could not read", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 404 })));
    try {
      const base = "http://missing.localhost/";
      await preloadBundledFonts([DOKUSHO_UD_GOTHIC], base);
      expect(bundledFontFaces(base)).toContain(`src: url("${base}fonts/DokushoUD/DokushoUDGothic-Regular.woff2")`);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("uses the fonts of the Dokusho UD release that scripts/fonts/dokusho-ud.json records", () => {
    // ファイルの中身 (SHA-256) は npm run fonts:check が確かめる
    const files = [...DOKUSHO_UD_MINCHO.faces, ...DOKUSHO_UD_GOTHIC.faces].map((face) => face.file).sort();
    expect(Object.keys(manifest.files).filter((name) => name.endsWith(".woff2")).sort()).toEqual(files);
    expect(manifest.tag).toMatch(/^v\d+\.\d+\.\d+$/);
  });
});
