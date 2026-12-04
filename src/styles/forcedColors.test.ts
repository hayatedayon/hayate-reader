// @vitest-environment node
// 強制色の規則 (styles/forced-colors.css) は、利用者のシステムの色 (Canvas・Highlight …) だけを書く。
// 作者の色 (#rrggbb・rgb()・テーマの変数) を書くと、強制色が置き換えるか、置き換えられずに
// 利用者の選んだ色を無視してしまう。
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(resolve(process.cwd(), "src/styles/forced-colors.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

describe("styles/forced-colors.css", () => {
  it("is one forced-colors media block", () => {
    expect(css.trim().startsWith("@media (forced-colors: active) {")).toBe(true);
    expect(css.match(/@media/g)).toHaveLength(1);
  });

  it("writes only the system's colors", () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(css).not.toMatch(/rgba?\(|hsla?\(/);
    expect(css).not.toContain("var(--");
  });

  it("never turns the focus ring off", () => {
    expect(css).not.toMatch(/outline:\s*(none|0)\b/);
  });

  it("is the last stylesheet App.css loads (an equal specificity is won by the later rule)", () => {
    const entry = readFileSync(resolve(process.cwd(), "src/App.css"), "utf8");
    const imports = [...entry.matchAll(/@import "\.\/styles\/([\w-]+)\.css"/g)].map((m) => m[1]);
    expect(imports.at(-1)).toBe("forced-colors");
  });
});
