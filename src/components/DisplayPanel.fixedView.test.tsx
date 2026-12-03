// @vitest-environment jsdom
// 表示パネルの「ページの大きさ」(窓に収める・幅に合わせる)。表示を選べる固定レイアウトの本にだけ出す
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderComponent } from "../testing/render";
import { useTheme } from "../hooks/useTheme";
import { resetSettingsForTests } from "../settingsFile";
import type { FixedView } from "../reader/types";
import { DisplayPanel } from "./DisplayPanel";

vi.mock("../api", () => ({ saveSettings: () => Promise.resolve() }));
vi.mock("../hooks/useSystemFonts", () => ({ useSystemFonts: () => [] }));

beforeEach(() => {
  resetSettingsForTests();
  Element.prototype.scrollTo ??= () => {};
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
});
afterEach(cleanup);

function Panel({ fixedView, onChange }: { fixedView: FixedView | null; onChange: (view: FixedView) => void }) {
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
      fixedView={fixedView}
      onFixedViewChange={onChange}
      onFontSizeChange={noop}
      onLineHeightChange={noop}
      onFontFamilyChange={noop}
      onCustomFontChange={noop}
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

describe("the page size choice", () => {
  it("is not offered for a book of text", () => {
    const { container } = renderComponent(<Panel fixedView={null} onChange={() => {}} />);
    expect(container.querySelector(".fixed-view-switcher")).toBeNull();
  });

  it("shows which one is chosen, tells the width one apart, and changes the choice", () => {
    const onChange = vi.fn();
    const { container, rerender } = renderComponent(<Panel fixedView="fit" onChange={onChange} />, "en");
    const buttons = () => [...container.querySelectorAll<HTMLButtonElement>(".fixed-view-switcher .mode-button")];
    expect(buttons().map((b) => b.textContent)).toEqual(["Fit to window", "Fit to width", "Scroll vertically"]);
    expect(buttons().map((b) => b.getAttribute("aria-pressed"))).toEqual(["true", "false", "false"]);
    // キーボードで使う印
    expect(buttons().every((b) => b.getAttribute("aria-keyshortcuts") === "W")).toBe(true);
    expect(container.textContent).not.toContain("Fitting the width or scrolling shows one page at a time");

    act(() => buttons()[1].click());
    expect(onChange).toHaveBeenCalledWith("width");

    rerender(<Panel fixedView="width" onChange={onChange} />);
    expect(buttons().map((b) => b.getAttribute("aria-pressed"))).toEqual(["false", "true", "false"]);
    rerender(<Panel fixedView="scroll" onChange={onChange} />);
    expect(buttons().map((b) => b.getAttribute("aria-pressed"))).toEqual(["false", "false", "true"]);
    act(() => buttons()[2].click());
    expect(onChange).toHaveBeenLastCalledWith("scroll");
    expect(container.textContent).toContain("Fitting the width or scrolling shows one page at a time");
  });

  it("speaks Japanese too", () => {
    const { container } = renderComponent(<Panel fixedView="fit" onChange={() => {}} />, "ja");
    expect([...container.querySelectorAll(".fixed-view-switcher .mode-button")].map((b) => b.textContent)).toEqual([
      "窓に収める",
      "幅に合わせる",
      "縦に続ける",
    ]);
  });
});
