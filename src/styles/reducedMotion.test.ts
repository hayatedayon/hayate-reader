// @vitest-environment node
// 動きを減らす設定 (prefers-reduced-motion: reduce) の守り。画面の CSS の動きは styles/responsive.css の
// 1 つの規則がすべて止め、JavaScript から動きを足さない (なめらかなスクロールなどを書かない)。
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(process.cwd(), "src");

function* sources(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* sources(path);
    else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) yield path;
  }
}

describe("prefers-reduced-motion", () => {
  it("stops every transition and animation of the interface with one rule", () => {
    const css = readFileSync(join(root, "styles/responsive.css"), "utf8");
    const rule = /@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? "";
    expect(rule).toMatch(/\*,\s*\*::before,\s*\*::after/);
    expect(rule).toContain("transition-duration: 0.01ms !important");
    expect(rule).toContain("animation-duration: 0.01ms !important");
    expect(rule).toContain("scroll-behavior: auto !important");
  });

  it("never asks for smooth scrolling or a script-driven animation", () => {
    const offenders = [...sources(root)].filter((file) => /behavior:\s*["']smooth["']|\.animate\(/.test(readFileSync(file, "utf8")));
    expect(offenders).toEqual([]);
  });
});
