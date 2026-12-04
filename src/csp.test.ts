// @vitest-environment node
// 本文を隔離する CSP は 3 か所にある。親の文書の `csp` (リリース)・`devCsp` (開発版。vite.config.ts が
// Vite の応答に付ける) と、章の文書そのものに入れる meta (chapterHtml.ts の CHAPTER_CSP。
// reader/chapterCsp.test.ts)。食い違うと、片方が止めているものをもう片方が通したり、開発版だけ緩かったりするので、
// 揃いを確かめる。ここは tauri.conf.json の 2 つ。
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import viteConfig from "../vite.config";

// npm test は、リポジトリの直下で動く
const read = (relative: string): string => readFileSync(resolve(process.cwd(), relative), "utf8");

const conf = JSON.parse(read("src-tauri/tauri.conf.json")) as { app: { security: { csp: string; devCsp: string } } };
const { csp, devCsp } = conf.app.security;

const parse = (policy: string): Map<string, string[]> =>
  new Map(
    policy
      .split(";")
      .map((part) => part.trim().split(/\s+/))
      .filter(([name]) => name)
      .map(([name, ...sources]) => [name, sources]),
  );

describe("csp and devCsp in tauri.conf.json", () => {
  it("say the same about everything a book can reach", () => {
    // 本文の隔離に関わる指令。開発版だけ緩めない
    const production = parse(csp);
    const development = parse(devCsp);
    for (const name of [
      "default-src",
      "style-src",
      "img-src",
      "font-src",
      "media-src",
      "frame-src",
      "object-src",
      "base-uri",
      "form-action",
    ]) {
      expect(production.get(name), name).toBeDefined();
      expect(development.get(name), name).toEqual(production.get(name));
    }
  });

  it("differ only in what the dev server needs: an inline script (Vite's preamble) and its websocket", () => {
    const production = parse(csp);
    const development = parse(devCsp);
    expect([...development.keys()].sort()).toEqual([...production.keys()].sort());
    for (const [name, sources] of development) {
      const extra = sources.filter((source) => !production.get(name)!.includes(source));
      const missing = production.get(name)!.filter((source) => !sources.includes(source));
      expect(missing, `${name} drops nothing`).toEqual([]);
      if (name === "script-src") expect(extra).toEqual(["'unsafe-inline'"]);
      else if (name === "connect-src") expect(extra).toEqual(["ws://localhost:5173", "http://localhost:5173"]);
      else expect(extra, name).toEqual([]);
    }
  });

  it("is what the Vite dev server sends, from this file and not a copy", () => {
    expect(viteConfig.server?.headers).toEqual({ "Content-Security-Policy": devCsp });
    // vite preview は server.headers を引き継ぐので、空にして付けない (Tauri のアプリは通らない)
    expect(viteConfig.preview?.headers).toEqual({});
  });
});

