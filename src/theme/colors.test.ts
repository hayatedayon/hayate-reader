import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { BUILTIN_THEME_COLORS } from "../hooks/useTheme";
import {
  MIN_COMPONENT_CONTRAST,
  MORE_COMPONENT_CONTRAST,
  MIN_READABLE_CONTRAST,
  PALETTE_VARIABLES,
  accentInk,
  accentText,
  contrastRatio,
  derivePalette,
  isDarkBackground,
  isHexColor,
  mixColors,
  relativeLuminance,
  selectionColor,
  surfaces,
  type ThemeColors,
} from "./colors";

describe("isHexColor", () => {
  it("accepts #rrggbb in either case", () => {
    expect(isHexColor("#1a2B3c")).toBe(true);
  });

  it.each([
    "#fff",
    "red",
    "#12345g",
    "#1234567",
    " #123456",
    "#123456; background: url(https://example.com/track.png)",
    "#123456}body{display:none",
    123456,
    null,
  ])("rejects %j", (value) => {
    expect(isHexColor(value)).toBe(false);
  });
});

describe("color math", () => {
  it("mixes two colors", () => {
    expect(mixColors("#000000", "#ffffff", 0)).toBe("#000000");
    expect(mixColors("#000000", "#ffffff", 1)).toBe("#ffffff");
    expect(mixColors("#000000", "#ffffff", 0.5)).toBe("#808080");
  });

  it("computes WCAG luminance and contrast", () => {
    expect(relativeLuminance("#000000")).toBe(0);
    expect(relativeLuminance("#ffffff")).toBeCloseTo(1);
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21);
    expect(contrastRatio("#ffffff", "#000000")).toBeCloseTo(21);
    expect(contrastRatio("#777777", "#777777")).toBeCloseTo(1);
  });

  it("tells dark backgrounds from light ones", () => {
    expect(isDarkBackground("#1a1a1a")).toBe(true);
    expect(isDarkBackground("#1e2a24")).toBe(true);
    expect(isDarkBackground("#ffffff")).toBe(false);
    expect(isDarkBackground("#f4ecd8")).toBe(false);
  });
});

describe("derivePalette", () => {
  it("sets every variable the app reads", () => {
    const palette = derivePalette({ background: "#ffffff", text: "#000000", link: "#0000ff" });
    expect(Object.keys(palette).sort()).toEqual([...PALETTE_VARIABLES].sort());
    expect(palette["--bg-primary"]).toBe("#ffffff");
    expect(palette["--text-primary"]).toBe("#000000");
    expect(palette["--accent-color"]).toBe("#0000ff");
  });

  it("uses heavier shadows on dark backgrounds", () => {
    const light = derivePalette({ background: "#ffffff", text: "#000000", link: "#0000ff" });
    const dark = derivePalette({ background: "#101010", text: "#eeeeee", link: "#66aaff" });
    expect(light["--overlay-color"]).toBe("rgba(0, 0, 0, 0.5)");
    expect(dark["--overlay-color"]).toBe("rgba(0, 0, 0, 0.7)");
  });
});

describe("accentText", () => {
  it("puts readable text on the accent of every built-in theme", () => {
    for (const theme of ["light", "dark", "sepia"] as const) {
      const accent = BUILTIN_THEME_COLORS[theme].link;
      expect(contrastRatio(accentText(accent), accent), theme).toBeGreaterThanOrEqual(MIN_READABLE_CONTRAST);
    }
  });

  it("uses dark text on a light accent and white on a deep one", () => {
    expect(accentText("#5aa9ff")).toBe("#111111");
    expect(accentText("#2b6cd4")).toBe("#ffffff");
  });
});

describe("selectionColor", () => {
  it("stands out from the page and keeps the text readable, on every built-in theme", () => {
    for (const theme of ["light", "dark", "sepia"] as const) {
      const colors = BUILTIN_THEME_COLORS[theme];
      const selection = selectionColor(colors);
      expect(contrastRatio(colors.text, selection), theme).toBeGreaterThanOrEqual(MIN_READABLE_CONTRAST);
      // はっきりページ自身の背景ではない
      expect(contrastRatio(colors.background, selection), theme).toBeGreaterThan(1.4);
    }
  });

  it("uses the strongest blend the text stays readable on", () => {
    const colors = { background: "#000000", text: "#ffffff", link: "#fefefe" };
    const selection = selectionColor(colors);
    expect(contrastRatio(colors.text, selection)).toBeGreaterThanOrEqual(MIN_READABLE_CONTRAST);
    expect(contrastRatio(colors.text, mixColors("#000000", "#fefefe", 0.55))).toBeLessThan(MIN_READABLE_CONTRAST);
  });

  it("holds back to a light touch when no blend keeps the text readable", () => {
    // 文字が自分の背景の上ですでに薄いテーマ
    const colors = { background: "#ffffff", text: "#777777", link: "#0000ff" };
    expect(selectionColor(colors)).toBe(mixColors("#ffffff", "#0000ff", 0.25));
  });
});

describe("the readable palette", () => {
  const customs: ThemeColors[] = [
    { background: "#ffffff", text: "#1a1a1a", link: "#2b6cd4" },
    { background: "#1a1a1a", text: "#e0e0e0", link: "#5aa9ff" },
    { background: "#000000", text: "#ffffff", link: "#00ffff" },
    { background: "#202030", text: "#c8c8e0", link: "#80a0ff" },
    { background: "#fdf6e3", text: "#657b83", link: "#b58900" },
    { background: "#ffffff", text: "#999999", link: "#aaaaaa" },
    { background: "#808080", text: "#909090", link: "#a0a0a0" },
  ];

  it("keeps the chrome's own text, borders and errors legible on every surface", () => {
    for (const colors of customs) {
      const palette = derivePalette(colors);
      const [primary, secondary, tertiary] = surfaces(colors.background, colors.text);
      // 文字そのものが読めない色の組み合わせでは、主な文字は選んだ色のまま (勝手に変えない)
      const legible = contrastRatio(colors.text, colors.background) >= MIN_READABLE_CONTRAST;
      for (const surface of [primary, secondary, tertiary]) {
        if (legible) {
          expect(contrastRatio(palette["--text-secondary"], surface), JSON.stringify(colors)).toBeGreaterThanOrEqual(MIN_READABLE_CONTRAST);
        }
        expect(contrastRatio(palette["--accent-ink"], surface), JSON.stringify(colors)).toBeGreaterThanOrEqual(MIN_READABLE_CONTRAST);
        expect(contrastRatio(palette["--danger-color"], surface), JSON.stringify(colors)).toBeGreaterThanOrEqual(MIN_READABLE_CONTRAST);
      }
      expect(contrastRatio(palette["--border-strong"], primary), JSON.stringify(colors)).toBeGreaterThanOrEqual(MIN_COMPONENT_CONTRAST);
      expect(contrastRatio(palette["--border-strong"], secondary), JSON.stringify(colors)).toBeGreaterThanOrEqual(MIN_COMPONENT_CONTRAST);
    }
  });

  it("never changes the colors the user chose", () => {
    for (const colors of customs) {
      const palette = derivePalette(colors);
      expect(palette["--bg-primary"]).toBe(colors.background);
      expect(palette["--text-primary"]).toBe(colors.text);
      expect(palette["--accent-color"]).toBe(colors.link);
    }
  });

  it("leaves the accent alone when it already reads on every surface", () => {
    const [primary, secondary, tertiary] = surfaces("#ffffff", "#000000");
    expect(contrastRatio("#0000ff", tertiary)).toBeGreaterThanOrEqual(MIN_READABLE_CONTRAST);
    expect(accentInk("#0000ff", "#ffffff", "#000000")).toBe("#0000ff");
    expect(primary).toBe("#ffffff");
    expect(secondary).not.toBe(primary);
  });
});

describe("styles/base.css built-in themes", () => {
  const css = readFileSync(resolve(process.cwd(), "src/styles/base.css"), "utf8");
  const parse = (source: string, selector: string): Record<string, string> => {
    const start = source.indexOf(`${selector} {`);
    const body = source.slice(start, source.indexOf("}", start));
    return Object.fromEntries([...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
  };
  const block = (selector: string) => parse(css, selector);
  // @media (prefers-contrast: more) { … } の中 (最初の行頭の } まで)
  const mediaStart = css.indexOf("@media (prefers-contrast: more) {");
  const more = css.slice(mediaStart, css.indexOf("\n}\n", mediaStart));
  const root = block(":root");
  const themes = {
    light: root,
    dark: { ...root, ...block("[data-theme='dark']") },
    sepia: { ...root, ...block("[data-theme='sepia']") },
  };

  it("matches the colors the book pages use (accent = link)", () => {
    for (const theme of ["light", "dark", "sepia"] as const) {
      const colors = BUILTIN_THEME_COLORS[theme];
      expect(themes[theme]["--bg-primary"], theme).toBe(colors.background);
      expect(themes[theme]["--text-primary"], theme).toBe(colors.text);
      expect(themes[theme]["--accent-color"], theme).toBe(colors.link);
    }
  });

  it("meets WCAG AA for the chrome on every surface", () => {
    for (const theme of ["light", "dark", "sepia"] as const) {
      const vars = themes[theme];
      const surfacesOf = [vars["--bg-primary"], vars["--bg-secondary"], vars["--bg-tertiary"]];
      for (const surface of surfacesOf) {
        for (const name of ["--text-primary", "--text-secondary", "--accent-ink", "--danger-color"]) {
          expect(contrastRatio(vars[name], surface), `${theme} ${name} on ${surface}`).toBeGreaterThanOrEqual(MIN_READABLE_CONTRAST);
        }
      }
      for (const surface of surfacesOf.slice(0, 2)) {
        expect(contrastRatio(vars["--border-strong"], surface), `${theme} --border-strong on ${surface}`).toBeGreaterThanOrEqual(MIN_COMPONENT_CONTRAST);
      }
      expect(contrastRatio(vars["--accent-text"], vars["--accent-color"]), `${theme} accent text`).toBeGreaterThanOrEqual(MIN_READABLE_CONTRAST);
      // 本文のリンクも (本文の背景の上で)
      expect(contrastRatio(BUILTIN_THEME_COLORS[theme].link, BUILTIN_THEME_COLORS[theme].background), `${theme} link`).toBeGreaterThanOrEqual(MIN_READABLE_CONTRAST);
    }
  });

  it("meets the higher bar under prefers-contrast: more", () => {
    const overrides = {
      light: parse(more, ":root"),
      dark: parse(more, "[data-theme='dark']"),
      sepia: parse(more, "[data-theme='sepia']"),
    };
    for (const theme of ["light", "dark", "sepia"] as const) {
      // 上書きは、用意したテーマごとに同じ変数をすべて書く (後の規則が前の規則の値を残さないように)
      expect(Object.keys(overrides[theme]).filter((name) => name !== "--focus-width" && name !== "--focus-color").sort(), theme).toEqual(
        ["--accent-ink", "--border-color", "--border-strong", "--danger-color", "--text-secondary"],
      );
      const vars = { ...themes[theme], ...overrides[theme] };
      const [primary, secondary, tertiary] = [vars["--bg-primary"], vars["--bg-secondary"], vars["--bg-tertiary"]];
      for (const surface of [primary, secondary]) {
        for (const name of ["--text-secondary", "--accent-ink", "--danger-color"]) {
          // 控えめな文字は、主な文字そのものの濃さが上限 (セピアは地の上で 6 台)
          const ceiling = Math.min(7, contrastRatio(vars["--text-primary"], surface));
          expect(contrastRatio(vars[name], surface), `${theme} ${name} on ${surface}`).toBeGreaterThanOrEqual(ceiling - 0.01);
        }
        expect(contrastRatio(vars["--border-color"], surface), `${theme} border on ${surface}`).toBeGreaterThanOrEqual(MORE_COMPONENT_CONTRAST);
        expect(contrastRatio(vars["--border-strong"], surface), `${theme} border-strong on ${surface}`).toBeGreaterThanOrEqual(MORE_COMPONENT_CONTRAST);
      }
      expect(contrastRatio(vars["--text-secondary"], tertiary), `${theme} text on tertiary`).toBeGreaterThanOrEqual(MIN_READABLE_CONTRAST);
    }
  });
});

describe("derivePalette with prefers-contrast: more", () => {
  it("raises borders to 4.5:1 and the chrome's text to 7:1, and still leaves the chosen colors alone", () => {
    const colors = { background: "#202030", text: "#c8c8e0", link: "#80a0ff" };
    const normal = derivePalette(colors);
    const more = derivePalette(colors, { moreContrast: true });
    const [primary, secondary] = surfaces(colors.background, colors.text);
    for (const surface of [primary, secondary]) {
      expect(contrastRatio(more["--border-color"], surface)).toBeGreaterThanOrEqual(MORE_COMPONENT_CONTRAST);
      expect(contrastRatio(more["--text-secondary"], surface)).toBeGreaterThanOrEqual(7);
      expect(contrastRatio(more["--accent-ink"], surface)).toBeGreaterThanOrEqual(7);
      expect(contrastRatio(more["--danger-color"], surface)).toBeGreaterThanOrEqual(7);
    }
    expect(contrastRatio(more["--border-color"], primary)).toBeGreaterThan(contrastRatio(normal["--border-color"], primary));
    expect(more["--bg-primary"]).toBe(colors.background);
    expect(more["--text-primary"]).toBe(colors.text);
    expect(more["--accent-color"]).toBe(colors.link);
  });
});
