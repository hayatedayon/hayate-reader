// @vitest-environment node
// 章の文書の CSP (chapterHtml.ts の CHAPTER_CSP) と、tauri.conf.json の `csp`・Rust 側との揃い。
// 3 か所の CSP の関係は csp.test.ts の先頭を参照。
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { BOOK_RESOURCE_SCHEME, CHAPTER_CSP } from "./chapterHtml";

// npm test は、リポジトリの直下で動く
const read = (relative: string): string => readFileSync(resolve(process.cwd(), relative), "utf8");

const { csp } = (JSON.parse(read("src-tauri/tauri.conf.json")) as { app: { security: { csp: string } } }).app.security;

const parse = (policy: string): Map<string, string[]> =>
  new Map(
    policy
      .split(";")
      .map((part) => part.trim().split(/\s+/))
      .filter(([name]) => name)
      .map(([name, ...sources]) => [name, sources]),
  );

describe("the CSP in a chapter's own document", () => {
  const policy = parse(CHAPTER_CSP);

  it("stops everything it does not name", () => {
    expect(policy.get("default-src")).toEqual(["'none'"]);
    // default-src に従わない指令
    expect(policy.get("base-uri")).toEqual(["'none'"]);
    expect(policy.get("form-action")).toEqual(["'none'"]);
    for (const name of ["script-src", "frame-src", "object-src", "media-src", "connect-src", "child-src"]) {
      expect(policy.has(name), name).toBe(false);
    }
  });

  it("allows no more than the page's csp does", () => {
    // csp が止めているものを章の meta が許しても意味は無く、食い違いは混乱のもと
    const parent = parse(csp);
    for (const [name, sources] of policy) {
      const allowed = parent.get(name) ?? parent.get("default-src")!;
      for (const source of sources) {
        if (source === "'none'") continue;
        expect(allowed, `${name} ${source}`).toContain(source);
      }
    }
  });

  it("names the book-resource protocol as the Rust side does", () => {
    const scheme = /pub const SCHEME: &str = "([^"]+)";/.exec(read("src-tauri/src/resources.rs"))?.[1];
    expect(BOOK_RESOURCE_SCHEME).toBe(scheme);
    for (const name of ["img-src", "font-src"]) {
      expect(policy.get(name)).toEqual(expect.arrayContaining([`${scheme}:`, `http://${scheme}.localhost`]));
    }
  });
});

