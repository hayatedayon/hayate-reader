// @vitest-environment jsdom
// 表示パネルのフォントの選択。この端末のフォントと同梱したフォントを、選び直さずに行き来できる
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderComponent } from "../testing/render";
import { useTheme } from "../hooks/useTheme";
import { resetSettingsForTests, settleSettings } from "../settingsFile";
import { DisplayPanel } from "./DisplayPanel";

const saved = vi.hoisted(() => ({ calls: [] as Record<string, unknown>[] }));
vi.mock("../api", () => ({
  saveSettings: (changes: Record<string, unknown>) => {
    saved.calls.push(changes);
    return Promise.resolve();
  },
}));

vi.mock("../hooks/useSystemFonts", () => ({
  useSystemFonts: () => ["IPAexMincho", "Noto Sans CJK JP"],
}));

beforeEach(() => {
  resetSettingsForTests();
  saved.calls.length = 0;
  // jsdom に無い (パネルを開くと中身を先頭に戻す)
  Element.prototype.scrollTo ??= () => {};
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
});

afterEach(() => {
  cleanup();
});

/** 本物の useTheme で設定を持つ表示パネル */
function Panel() {
  const theme = useTheme();
  const noop = () => {};
  return (
    <DisplayPanel
      isOpen
      onClose={noop}
      settings={theme.settings}
      themeChoice={theme.settings.theme}
      onThemeChange={noop}
      onSaveCustomTheme={noop}
      onDeleteCustomTheme={noop}
      canChangeWritingMode={false}
      writingMode="vertical"
      onWritingModeChange={noop}
      onSpreadModeChange={noop}
      fixedSpreadShifted={null}
      onFixedSpreadShiftToggle={noop}
      fixedView={null}
      onFixedViewChange={noop}
      onFontSizeChange={noop}
      onLineHeightChange={noop}
      onFontFamilyChange={theme.setFontFamily}
      onCustomFontChange={theme.setCustomFont}
      onMarginChange={noop}
      onGutterChange={noop}
      onPageWidthChange={noop}
      onLetterSpacingChange={noop}
      onShowRubyChange={noop}
      presets={[]}
      activePresetId={null}
      onUsePreset={noop}
      onSavePreset={() => true}
      onOverwritePreset={noop}
      onRenamePreset={noop}
      onDeletePreset={noop}
    />
  );
}

function setup() {
  const { container } = renderComponent(<Panel />);
  const tiles = () => [...container.querySelectorAll<HTMLButtonElement>(".font-options > .font-option")];
  const checked = () => tiles().map((t) => t.getAttribute("aria-checked") === "true");
  const select = () => container.querySelector<HTMLSelectElement>("#system-font-select")!;
  const pick = (name: string) =>
    act(() => {
      select().value = name;
      select().dispatchEvent(new Event("change", { bubbles: true }));
    });
  return { tiles, checked, select, pick };
}

describe("DisplayPanel fonts", () => {
  it("shows the three bundled fonts and the font of this computer as four tiles", () => {
    const { tiles, checked } = setup();
    expect(tiles().map((t) => t.querySelector(".font-name")?.textContent)).toEqual([
      "読書 UD明朝",
      "読書 UDゴシック",
      "倫明朝",
      "この端末のフォント",
    ]);
    expect(checked()).toEqual([true, false, false, false]);
  });

  it("goes back and forth between a bundled font and the chosen font of this computer", async () => {
    const { tiles, checked, select, pick } = setup();
    pick("IPAexMincho");
    expect(checked()).toEqual([false, false, false, true]);
    expect(tiles()[3].querySelector(".font-name")?.textContent).toBe("IPAexMincho");

    act(() => tiles()[2].click());
    expect(checked()).toEqual([false, false, true, false]);
    // 覚えたまま。「使わない」には戻らない
    expect(select().value).toBe("IPAexMincho");
    expect(tiles()[3].querySelector(".font-name")?.textContent).toBe("IPAexMincho");

    act(() => tiles()[3].click());
    expect(checked()).toEqual([false, false, false, true]);
    // 選んだフォントは、設定のファイルへ渡す (localStorage ではない)
    await settleSettings();
    expect(saved.calls.at(-1)?.display).toMatchObject({ fontFamily: "custom", customFont: "IPAexMincho" });
  });

  it("points at the list when no font of this computer has been chosen yet", () => {
    const { tiles, checked, select } = setup();
    act(() => tiles()[3].click());
    expect(checked()).toEqual([true, false, false, false]);
    expect(document.activeElement).toBe(select());
  });
});
