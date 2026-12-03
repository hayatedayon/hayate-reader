import { describe, expect, it } from "vitest";
import {
  BUILTIN_THEME_COLORS,
  FONT_OPTIONS,
  MAX_FONT_NAME_LENGTH,
  MAX_CUSTOM_THEMES,
  MAX_THEME_NAME_LENGTH,
  clampPrerenderAhead,
  newCustomThemeId,
  normalizeCustomThemes,
  normalizeFontFamily,
  normalizeTheme,
  parseStoredSettings,
  clampGutter,
  clampLetterSpacing,
  clampMargin,
  resolveFontStack,
  usesBundledFont,
  resolveThemeColors,
  sanitizeFontName,
  AUTO_THEME,
  effectiveTheme,
} from "./useTheme";

describe("usesBundledFont", () => {
  it("is true only for the fonts bundled with the app", () => {
    for (const id of ["rin-mincho", "ud-mincho", "ud-gothic"] as const) {
      expect(usesBundledFont({ fontFamily: id, customFont: "" })).toBe(true);
    }
    expect(usesBundledFont({ fontFamily: "custom", customFont: "RinMincho" })).toBe(false);
  });

  it("puts the bundled Dokusho UD fonts first for the UD presets, whatever the computer has", () => {
    expect(resolveFontStack({ fontFamily: "ud-mincho", customFont: "" })).toMatch(
      /^"Dokusho UD Mincho", "Noto Serif CJK JP", .*, serif$/
    );
    expect(resolveFontStack({ fontFamily: "ud-gothic", customFont: "" })).toMatch(
      /^"Dokusho UD Gothic", "Noto Sans CJK JP", .*, sans-serif$/
    );
  });

  it("puts RinMincho first, then Dokusho UD Mincho and the mincho fonts for characters it lacks", () => {
    // 倫明朝は JIS 第 2 水準ほどまで。鷗・剝 などは、同じく同梱した読書 UD明朝で出す
    expect(resolveFontStack({ fontFamily: "rin-mincho", customFont: "" })).toMatch(
      /^"RinMincho", "Dokusho UD Mincho", "Noto Serif CJK JP", .*, serif$/
    );
  });

  it("offers only the bundled fonts as presets, Dokusho UD Mincho first", () => {
    expect(FONT_OPTIONS.map((f) => f.id)).toEqual(["ud-mincho", "ud-gothic", "rin-mincho"]);
    expect(FONT_OPTIONS.every((f) => f.bundled)).toBe(true);
  });
});

describe("resolveFontStack", () => {
  it("returns the stack of the selected font", () => {
    for (const font of FONT_OPTIONS) {
      expect(resolveFontStack({ fontFamily: font.id, customFont: "" })).toBe(font.stack);
    }
  });

  it("falls back to the first font for an unknown id", () => {
    expect(resolveFontStack({ fontFamily: "comic-sans" as never, customFont: "" })).toBe(
      FONT_OPTIONS[0].stack
    );
  });

  it("puts a font chosen off this machine in front of the mincho fonts of the computer", () => {
    // 同梱したフォントは @font-face を入れないので、並びに残さない
    expect(resolveFontStack({ fontFamily: "custom", customFont: "BIZ UDPMincho" })).toMatch(
      /^"BIZ UDPMincho", "Noto Serif CJK JP", .*, serif$/
    );
    expect(resolveFontStack({ fontFamily: "custom", customFont: "BIZ UDPMincho" })).not.toContain("Dokusho");
  });

  it("falls back when the chosen font is gone or unusable", () => {
    expect(resolveFontStack({ fontFamily: "custom", customFont: "" })).toBe(FONT_OPTIONS[0].stack);
    expect(resolveFontStack({ fontFamily: "custom", customFont: 'a"; color: red' })).toBe(
      FONT_OPTIONS[0].stack
    );
  });
});

describe("sanitizeFontName", () => {
  it.each(["Noto Serif CJK JP", "BIZ UDPMincho", "游明朝"])("keeps %s", (name) => {
    expect(sanitizeFontName(name)).toBe(name);
  });

  it("trims the surrounding space", () => {
    expect(sanitizeFontName("  Yu Mincho  ")).toBe("Yu Mincho");
  });

  it.each([
    'a"; color: red',
    "a'; color: red",
    "a\\b",
    "a;b",
    "a{b}",
    "<script>",
    "a\nb",
    "",
    "   ",
  ])("drops %s", (name) => {
    expect(sanitizeFontName(name)).toBe("");
  });

  it("drops a name that is too long, or not a string", () => {
    expect(sanitizeFontName("x".repeat(MAX_FONT_NAME_LENGTH + 1))).toBe("");
    expect(sanitizeFontName(42)).toBe("");
    expect(sanitizeFontName(undefined)).toBe("");
  });
});

describe("normalizeFontFamily", () => {
  it("keeps a known font id", () => {
    expect(normalizeFontFamily("ud-gothic")).toBe("ud-gothic");
  });

  it("defaults a value that is not a font id", () => {
    expect(normalizeFontFamily(undefined)).toBe("ud-mincho");
    expect(normalizeFontFamily(42)).toBe("ud-mincho");
    expect(normalizeFontFamily('"Noto Sans CJK JP", sans-serif')).toBe("ud-mincho");
  });

  it("reads the retired fonts of the computer as the bundled Dokusho UD fonts", () => {
    expect(normalizeFontFamily("mincho")).toBe("ud-mincho");
    expect(normalizeFontFamily("gothic")).toBe("ud-gothic");
  });
});

describe("clampPrerenderAhead", () => {
  it.each([
    [0, 1],
    [100, 8],
    [3.6, 4],
    [6, 6],
  ])("clamps %s to %s", (value, expected) => {
    expect(clampPrerenderAhead(value)).toBe(expected);
  });

  it.each([Number.NaN, "5", null])("uses the default for %s", (value) => {
    expect(clampPrerenderAhead(value)).toBe(4);
  });
});

const mint = { id: "custom-mint", name: "Mint", background: "#E8F5EE", text: "#1f3a2e", link: "#2a7f62" };

describe("normalizeCustomThemes", () => {
  it("keeps well-formed themes and lowercases their colors", () => {
    expect(normalizeCustomThemes([mint])).toEqual([{ ...mint, background: "#e8f5ee" }]);
  });

  it("drops themes whose colors could break out of the injected CSS", () => {
    const hostile = { ...mint, id: "custom-evil", background: "#fff; } body { background: url(https://example.com/x)" };
    expect(normalizeCustomThemes([hostile, { ...mint, text: "red" }])).toEqual([]);
  });

  it("drops malformed or duplicate ids and non-objects", () => {
    const themes = normalizeCustomThemes([
      mint,
      { ...mint },
      { ...mint, id: "light" },
      { ...mint, id: "custom-<script>" },
      null,
      "custom-mint",
    ]);
    expect(themes.map((theme) => theme.id)).toEqual(["custom-mint"]);
  });

  it("trims long names and caps the number of themes", () => {
    const many = Array.from({ length: MAX_CUSTOM_THEMES + 5 }, (_, i) => ({
      ...mint,
      id: `custom-${i}`,
      name: `  ${"x".repeat(MAX_THEME_NAME_LENGTH + 10)}  `,
    }));
    const themes = normalizeCustomThemes(many);
    expect(themes).toHaveLength(MAX_CUSTOM_THEMES);
    expect(themes[0].name).toHaveLength(MAX_THEME_NAME_LENGTH);
  });

  it("returns nothing for a value that is not a list", () => {
    expect(normalizeCustomThemes({ mint })).toEqual([]);
  });
});

describe("theme selection", () => {
  const customThemes = normalizeCustomThemes([mint]);

  it("keeps built-in and existing custom themes, and falls back to following the system", () => {
    expect(normalizeTheme("sepia", customThemes)).toBe("sepia");
    expect(normalizeTheme("custom-mint", customThemes)).toBe("custom-mint");
    expect(normalizeTheme(AUTO_THEME, customThemes)).toBe(AUTO_THEME);
    expect(normalizeTheme("custom-deleted", customThemes)).toBe(AUTO_THEME);
    expect(normalizeTheme(undefined, customThemes)).toBe(AUTO_THEME);
  });

  it("follows the system with light or dark, and leaves a chosen theme alone", () => {
    expect(effectiveTheme(AUTO_THEME, true)).toBe("dark");
    expect(effectiveTheme(AUTO_THEME, false)).toBe("light");
    expect(effectiveTheme("sepia", true)).toBe("sepia");
    expect(effectiveTheme("custom-mint", false)).toBe("custom-mint");
  });

  it("resolves the colors to paint", () => {
    expect(resolveThemeColors({ theme: "dark", customThemes })).toEqual(BUILTIN_THEME_COLORS.dark);
    expect(resolveThemeColors({ theme: "custom-mint", customThemes })).toMatchObject({ link: "#2a7f62" });
    expect(resolveThemeColors({ theme: "custom-deleted", customThemes })).toEqual(BUILTIN_THEME_COLORS.light);
  });

  it("creates ids that pass validation", () => {
    const id = newCustomThemeId();
    expect(normalizeCustomThemes([{ ...mint, id }])).toHaveLength(1);
  });
});

describe("parseStoredSettings", () => {
  it("restores custom themes and the selected one", () => {
    const settings = parseStoredSettings({ theme: "custom-mint", customThemes: [mint], fontSize: 20 });
    expect(settings.theme).toBe("custom-mint");
    expect(settings.customThemes).toHaveLength(1);
    expect(settings.fontSize).toBe(20);
  });

  it("fills in what is missing and replaces a font that is not one of the choices", () => {
    const settings = parseStoredSettings({ theme: "dark", fontFamily: '"Noto Sans CJK JP"' });
    expect(settings).toMatchObject({ theme: "dark", customThemes: [], fontFamily: "ud-mincho" });
  });

  it("falls back to defaults for missing or broken data", () => {
    expect(parseStoredSettings(null).theme).toBe(AUTO_THEME);
    expect(parseStoredSettings("{not json").theme).toBe(AUTO_THEME);
    expect(parseStoredSettings({ theme: "custom-gone", customThemes: "oops" })).toMatchObject({
      theme: AUTO_THEME,
      customThemes: [],
    });
  });
});

describe("margins and letter spacing", () => {
  it("keeps them on the steps and inside the range", () => {
    expect(clampMargin(41)).toBe(40);
    expect(clampMargin(0)).toBe(0);
    expect(clampMargin(-3)).toBe(0);
    expect(clampMargin(500)).toBe(96);
    expect(clampGutter(0)).toBe(0);
    expect(clampGutter(10)).toBe(12);
    expect(clampGutter(999)).toBe(160);
    expect(clampLetterSpacing(0.07000000001)).toBe(0.07);
    expect(clampLetterSpacing(-1)).toBe(0);
    expect(clampLetterSpacing(9)).toBe(0.2);
  });

  it("takes anything but a number as the default, since it goes into CSS", () => {
    expect(clampMargin("40px; color: red")).toBe(32);
    expect(clampGutter("0; color: red")).toBe(64);
    expect(clampLetterSpacing(Number.NaN)).toBe(0);
  });

  it("restores them, the page width and ruby being hidden, from saved settings", () => {
    const settings = parseStoredSettings({ margin: 0, gutter: 0, pageWidth: "window", letterSpacing: 0.05, showRuby: false });
    expect(settings).toMatchObject({ margin: 0, gutter: 0, pageWidth: "window", letterSpacing: 0.05, showRuby: false });
    expect(parseStoredSettings({ showRuby: "no", margin: "9", pageWidth: "huge" })).toMatchObject({
      showRuby: true,
      margin: 32,
      pageWidth: "book",
    });
  });

  it("turns the page margin of older settings into a margin that looks about the same", () => {
    const settings = parseStoredSettings({ pageMargin: 40 });
    expect(settings).toMatchObject({ margin: 32, gutter: 64, pageWidth: "book" });
    expect(settings).not.toHaveProperty("pageMargin");
    expect(parseStoredSettings({ pageMargin: 80 }).margin).toBe(64);
  });
});
