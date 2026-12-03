// @vitest-environment jsdom
// 表示・言語・読む速さの設定が、設定のファイルへ渡ること (localStorage ではなく)。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "../testing/render";

const saved = vi.hoisted(() => ({ calls: [] as Record<string, unknown>[] }));
vi.mock("../api", () => ({
  saveSettings: (changes: Record<string, unknown>) => {
    saved.calls.push(structuredClone(changes));
    return Promise.resolve();
  },
}));

import { loadLanguagePreference, saveLanguagePreference } from "../i18n/core";
import { resetSettingsForTests, settleSettings } from "../settingsFile";
import { useReadingPace } from "./useReadingPace";
import { useTheme } from "./useTheme";

beforeEach(() => {
  resetSettingsForTests();
  saved.calls.length = 0;
  localStorage.clear();
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
});
afterEach(() => cleanup());

describe("the display settings", () => {
  it("start from the saved ones and are saved when changed, not kept in localStorage", async () => {
    resetSettingsForTests({ display: { fontSize: 24, theme: "sepia" } });
    const { result } = renderHook(() => useTheme());
    expect(result.current.settings).toMatchObject({ fontSize: 24, theme: "sepia" });

    act(() => result.current.setFontSize(26));
    await settleSettings();
    expect(saved.calls.at(-1)?.display).toMatchObject({ fontSize: 26, theme: "sepia" });
    expect(localStorage.length).toBe(0);
  });

  it("do not write the settings that were just read", async () => {
    // 読んだ値が、整えても変わらなければ、起動のたびにファイルを書き直さない
    const { result } = renderHook(() => useTheme());
    await settleSettings();
    const first = saved.calls.length;
    resetSettingsForTests({ display: saved.calls.at(-1)?.display });
    saved.calls.length = 0;
    renderHook(() => useTheme());
    await settleSettings();
    expect(first).toBe(1);
    expect(saved.calls).toEqual([]);
    expect(result.current.settings.fontSize).toBe(18);
  });
});

describe("the language", () => {
  it("is read from, and saved to, the settings file", async () => {
    resetSettingsForTests({ language: "en" });
    expect(loadLanguagePreference()).toBe("en");
    saveLanguagePreference("ja");
    expect(loadLanguagePreference()).toBe("ja");
    saveLanguagePreference("auto");
    await settleSettings();
    expect(saved.calls).toEqual([{ language: "auto" }]);
    expect(localStorage.length).toBe(0);
  });

  it("is automatic when the file says something else", () => {
    resetSettingsForTests({ language: "klingon" });
    expect(loadLanguagePreference()).toBe("auto");
  });
});

describe("the reading pace", () => {
  const position = {
    bookPath: "/b.epub",
    chapterIndex: 0,
    pageInChapter: 0,
    totalPagesInChapter: 10,
    paneCount: 1,
    spineItems: 1,
    currentPage: 1,
    totalPages: 10,
    textRange: { start: 0, end: 399 },
  };

  it("is saved to the settings file, and starts from the saved one", async () => {
    renderHook(() => useReadingPace(position));
    await settleSettings();
    expect(saved.calls.at(-1)).toHaveProperty("pace");
    expect(localStorage.length).toBe(0);
  });
});
