import { describe, expect, it } from "vitest";
import {
  MAX_PRESETS,
  MAX_PRESET_NAME_LENGTH,
  addPreset,
  deletePreset,
  matchingPreset,
  normalizePresetName,
  normalizePresets,
  overwritePreset,
  renamePreset,
} from "./displayPresets";
import { clampFontSize, clampLineHeight, displayValuesOf, parseStoredSettings } from "./useTheme";

const base = displayValuesOf(parseStoredSettings(null));
const novel = { ...base, fontFamily: "ud-mincho", spreadMode: "auto", margin: 16 } as const;
const technical = { ...base, fontFamily: "ud-gothic", spreadMode: "none", lineHeight: 2.2, margin: 64 } as const;

describe("a named display setting", () => {
  it("holds the look of the page and not the theme, the lookahead or the per-book choices", () => {
    expect(Object.keys(base).sort()).toEqual(
      ["customFont", "fontFamily", "fontSize", "gutter", "letterSpacing", "lineHeight", "margin", "pageWidth", "showRuby", "spreadMode"]
    );
  });

  it("is added, renamed, overwritten and deleted", () => {
    let presets = addPreset([], "preset-a", "  小説 ", novel);
    presets = addPreset(presets, "preset-b", "技術書", technical);
    expect(presets.map((p) => p.name)).toEqual(["小説", "技術書"]);

    presets = renamePreset(presets, "preset-a", "文庫");
    expect(presets[0]).toMatchObject({ id: "preset-a", name: "文庫", margin: 16 });
    presets = overwritePreset(presets, "preset-a", { ...novel, margin: 24 });
    expect(presets[0]).toMatchObject({ name: "文庫", margin: 24 });
    expect(presets[1]).toMatchObject({ name: "技術書", margin: 64 });

    presets = deletePreset(presets, "preset-a");
    expect(presets.map((p) => p.id)).toEqual(["preset-b"]);
  });

  it("does not take an empty name, and keeps names short", () => {
    expect(addPreset([], "preset-a", "   ", novel)).toEqual([]);
    expect(renamePreset(addPreset([], "preset-a", "x", novel), "preset-a", " ")[0].name).toBe("x");
    expect(normalizePresetName("a".repeat(100))).toHaveLength(MAX_PRESET_NAME_LENGTH);
    expect(normalizePresetName("a \n  b")).toBe("a b");
    expect(normalizePresetName(7)).toBe("");
  });

  it("stops at the limit", () => {
    let presets: ReturnType<typeof addPreset> = [];
    for (let i = 0; i < MAX_PRESETS + 5; i++) presets = addPreset(presets, `preset-${i}`, `n${i}`, novel);
    expect(presets).toHaveLength(MAX_PRESETS);
  });

  it("is the one in use when the page looks the same, and none after one change", () => {
    const presets = addPreset(addPreset([], "preset-a", "小説", novel), "preset-b", "技術書", technical);
    expect(matchingPreset(presets, technical)?.id).toBe("preset-b");
    expect(matchingPreset(presets, { ...technical, margin: 68 })).toBeUndefined();
  });
});

describe("normalizePresets", () => {
  it("keeps the well-formed ones and mends their values like the display settings", () => {
    const presets = normalizePresets([
      { id: "preset-ok", name: "小説", fontSize: 999, lineHeight: "x", margin: 31, spreadMode: "weird", fontFamily: "nope" },
      { id: "preset-ok", name: "same id" },
      { id: "custom-x", name: "wrong prefix" },
      { id: "preset-noname", name: "  " },
      null,
      "text",
    ]);
    expect(presets).toHaveLength(1);
    expect(presets[0]).toMatchObject({
      id: "preset-ok",
      name: "小説",
      fontSize: 32,
      lineHeight: base.lineHeight,
      margin: 32,
      spreadMode: "auto",
      fontFamily: "ud-mincho",
    });
    expect(presets[0]).not.toHaveProperty("theme");
  });

  it("is empty for anything that is not a list, and never longer than the limit", () => {
    expect(normalizePresets(undefined)).toEqual([]);
    expect(normalizePresets({ id: "preset-a" })).toEqual([]);
    const many = Array.from({ length: 50 }, (_, i) => ({ id: `preset-${i}`, name: `n${i}` }));
    expect(normalizePresets(many)).toHaveLength(MAX_PRESETS);
  });
});

describe("the values a preset applies", () => {
  it("are mended the same way when the settings are read", () => {
    expect(clampFontSize("big")).toBe(18);
    expect(clampFontSize(5)).toBe(12);
    expect(clampLineHeight(9)).toBe(3);
    expect(clampLineHeight(1.84)).toBe(1.8);
    expect(parseStoredSettings({ spreadMode: "x", fontSize: "20" })).toMatchObject({ spreadMode: "auto", fontSize: 18 });
  });
});
