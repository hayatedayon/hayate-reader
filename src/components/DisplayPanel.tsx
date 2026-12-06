// 「表示」のパネル。テーマ・縦書きと横書き・見開き・文字の大きさ・行間・書体・余白など、本の
// 見え方を決めるもの。
//
// 見え方は変えながら見比べて決めるので、設定パネル (SettingsPanel) と違ってページを暗く
// しない。パネルの外をクリックすれば閉じる (覆いは透明)。

import { memo, useRef, useState } from "react";
import type { CustomThemeDraft, FontId, PageWidth, SpreadMode, Theme, ThemeSettings } from "../hooks/useTheme";
import {
  AUTO_THEME,
  BUILTIN_THEME_COLORS,
  BUILTIN_THEMES,
  DEFAULT_FONT_SIZE,
  FONT_OPTIONS,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  GUTTER_MAX,
  GUTTER_MIN,
  GUTTER_STEP,
  LETTER_SPACING_MAX,
  LETTER_SPACING_MIN,
  LETTER_SPACING_STEP,
  MAX_CUSTOM_THEMES,
  MARGIN_MAX,
  MARGIN_MIN,
  MARGIN_STEP,
  resolveFontStack,
  resolveThemeColors,
} from "../hooks/useTheme";
import { useSystemFonts } from "../hooks/useSystemFonts";
import { usePanelFocus } from "../hooks/usePanelFocus";
import type { FixedView, PageDirection, WritingMode } from "../reader/types";
import { useI18n } from "../i18n/useI18n";
import { RadioGroup } from "./RadioGroup";
import { DisplayPresets } from "./DisplayPresets";
import { ThemeEditor, ThemeOption } from "./ThemeEditor";
import type { DisplayPreset } from "../hooks/displayPresets";

/** ページの幅の選択肢。出す順に */
const PAGE_WIDTHS: PageWidth[] = ["book", "window"];

/** 書体の見本に出す文字。仮名・漢字・ラテン文字の形がそれぞれ分かるように */
const FONT_SAMPLE = "永あA";

interface DisplayPanelProps {
  isOpen: boolean;
  onClose: () => void;
  settings: ThemeSettings;
  /** 選んだテーマ (システムの設定に従う、なら AUTO_THEME)。settings.theme は実際に塗るもの */
  themeChoice: Theme;
  onThemeChange: (theme: Theme) => void;
  onSaveCustomTheme: (theme: CustomThemeDraft) => void;
  onDeleteCustomTheme: (id: string) => void;
  /** 本を開いていて、向きを変えられる本文があるか。固定ページの本には無い */
  canChangeWritingMode: boolean;
  writingMode: WritingMode;
  onWritingModeChange: (mode: WritingMode) => void;
  imagePageDirection?: { value: PageDirection; onChange: (direction: PageDirection) => void };
  onSpreadModeChange: (mode: SpreadMode) => void;
  /** ずらせる固定レイアウトの見開きなら、ずらしているか。 */
  fixedSpreadShifted: boolean | null;
  onFixedSpreadShiftToggle: () => void;
  /** 表示を選べる固定レイアウトの本なら、今の表示。選べない本 (文章の本) は null */
  fixedView: FixedView | null;
  onFixedViewChange: (view: FixedView) => void;
  onFontSizeChange: (size: number) => void;
  onLineHeightChange: (height: number) => void;
  onFontFamilyChange: (family: FontId) => void;
  onCustomFontChange: (name: string) => void;
  onMarginChange: (margin: number) => void;
  onGutterChange: (gutter: number) => void;
  onPageWidthChange: (width: PageWidth) => void;
  onLetterSpacingChange: (spacing: number) => void;
  onShowRubyChange: (show: boolean) => void;
  /** 名前を付けて保存した表示の設定 (hooks/useDisplayPresets.ts) */
  presets: readonly DisplayPreset[];
  activePresetId: string | null;
  onUsePreset: (id: string) => void;
  onSavePreset: (name: string) => boolean;
  onOverwritePreset: (id: string) => void;
  onRenamePreset: (id: string, name: string) => void;
  onDeletePreset: (id: string) => void;
}

export const DisplayPanel = memo(function DisplayPanel({
  isOpen,
  onClose,
  settings,
  themeChoice,
  onThemeChange,
  onSaveCustomTheme,
  onDeleteCustomTheme,
  canChangeWritingMode,
  writingMode,
  onWritingModeChange,
  imagePageDirection,
  onSpreadModeChange,
  fixedSpreadShifted,
  onFixedSpreadShiftToggle,
  fixedView,
  onFixedViewChange,
  onFontSizeChange,
  onLineHeightChange,
  onFontFamilyChange,
  onCustomFontChange,
  onMarginChange,
  onGutterChange,
  onPageWidthChange,
  onLetterSpacingChange,
  onShowRubyChange,
  presets,
  activePresetId,
  onUsePreset,
  onSavePreset,
  onOverwritePreset,
  onRenamePreset,
  onDeletePreset,
}: DisplayPanelProps) {
  const { m } = useI18n();
  const [editing, setEditing] = useState<CustomThemeDraft | null>(null);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const systemFonts = useSystemFonts(isOpen);
  const panelRef = useRef<HTMLElement>(null);
  const systemFontSelectRef = useRef<HTMLSelectElement>(null);
  usePanelFocus(isOpen, panelRef);
  // この端末のフォントは、同梱したフォントに切り替えても名前を覚えておき、タイル 1 つで戻れる
  // ようにする。選んだ後にアンインストールしたフォントも選択肢に残し、選択が空に見えないようにする
  const customFont = settings.customFont;
  const usingCustomFont = settings.fontFamily === "custom";
  const fontNames = customFont && !systemFonts.includes(customFont) ? [customFont, ...systemFonts] : systemFonts;
  // まだ選んだことが無ければ、タイルは一覧を指すだけ
  const chooseCustomFont = () => {
    if (customFont) onFontFamilyChange("custom");
    else systemFontSelectRef.current?.focus();
  };

  const close = () => {
    setEditing(null);
    setPendingDelete(null);
    onClose();
  };

  const startCreating = () => {
    setPendingDelete(null);
    setEditing({
      name: m.themes.defaultName(settings.customThemes.length + 1),
      ...resolveThemeColors(settings),
    });
  };

  return (
    <>
      <div className={`display-overlay ${isOpen ? "open" : ""}`} onClick={close} />
      <aside
        ref={panelRef}
        id="display-panel"
        className={`side-panel display-panel ${isOpen ? "open" : ""}`}
        aria-label={m.display.title}
        // 閉じている間は画面の外にあるだけなので、Tab が入らないようにする
        inert={!isOpen}
        // 開いたときにフォーカスを受け取る (usePanelFocus)
        tabIndex={-1}
      >
        <div className="settings-header">
          <h2>{m.display.title}</h2>
          <button className="close-button" onClick={close} aria-label={m.common.close} title={m.common.close}>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        <div className="settings-content">
          {/* コミックなどの画像を読むときによく使う設定を先に置く */}
          {imagePageDirection && (
            <div className="setting-group">
              <span className="setting-label">{m.display.pageDirection}</span>
              <div className="segmented page-direction-switcher" role="group" aria-label={m.display.pageDirection} aria-keyshortcuts="D">
                {(["rtl", "ltr"] as const).map((direction) => (
                  <button
                    key={direction}
                    type="button"
                    className={`mode-button ${imagePageDirection.value === direction ? "active" : ""}`}
                    aria-pressed={imagePageDirection.value === direction}
                    onClick={() => imagePageDirection.onChange(direction)}
                  >
                    {m.display[direction]}
                  </button>
                ))}
              </div>
            </div>
          )}
          {fixedView !== null && (
            <div className="setting-group">
              <span className="setting-label">
                <span>{m.display.fixedView}</span>
              </span>
              <div className="segmented fixed-view-switcher" role="group" aria-label={m.display.fixedView}>
                <button
                  type="button"
                  className={`mode-button ${fixedView === "fit" ? "active" : ""}`}
                  onClick={() => onFixedViewChange("fit")}
                  aria-pressed={fixedView === "fit"}
                  aria-keyshortcuts="W"
                >
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <rect x="3" y="3" width="18" height="18" rx="2" />
                    <rect x="8" y="6" width="8" height="12" rx="1" />
                  </svg>
                  <span>{m.display.fitWindow}</span>
                </button>
                <button
                  type="button"
                  className={`mode-button ${fixedView === "width" ? "active" : ""}`}
                  onClick={() => onFixedViewChange("width")}
                  aria-pressed={fixedView === "width"}
                  aria-keyshortcuts="W"
                >
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <rect x="3" y="3" width="18" height="18" rx="2" />
                    <path d="M3 12h18M6 9l-3 3 3 3M18 9l3 3-3 3" />
                  </svg>
                  <span>{m.display.fitWidth}</span>
                </button>
                <button
                  type="button"
                  className={`mode-button ${fixedView === "scroll" ? "active" : ""}`}
                  onClick={() => onFixedViewChange("scroll")}
                  aria-pressed={fixedView === "scroll"}
                  aria-keyshortcuts="W"
                >
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <rect x="6" y="2" width="12" height="9" rx="1" />
                    <rect x="6" y="13" width="12" height="9" rx="1" />
                    <path d="M3 8v8M2 10l1-1.5L4 10M2 14l1 1.5 1-1.5" />
                  </svg>
                  <span>{m.display.scrollPages}</span>
                </button>
              </div>
              <p className="setting-description">
                {fixedView === "width" ? m.display.fitWidthHint : fixedView === "scroll" ? m.display.scrollHint : m.display.fixedViewHint}
              </p>
            </div>
          )}

          <DisplayPresets
            presets={presets}
            activeId={activePresetId}
            onUse={onUsePreset}
            onSave={onSavePreset}
            onOverwrite={onOverwritePreset}
            onRename={onRenamePreset}
            onDelete={onDeletePreset}
          />

          <div className="setting-group">
            <label className="setting-label">
              <span>{m.settings.fontSize}</span>
              {/* 画素ではなく、標準の大きさに対する割合で出す */}
              <span className="setting-value">{Math.round((settings.fontSize / DEFAULT_FONT_SIZE) * 100)}%</span>
            </label>
            <div className="setting-control">
              <button
                className="size-button"
                onClick={() => onFontSizeChange(settings.fontSize - 2)}
                disabled={settings.fontSize <= FONT_SIZE_MIN}
                aria-label={m.settings.decreaseFontSize}
                title={m.settings.decreaseFontSize}
              >
                <span className="size-glyph small" aria-hidden="true">
                  A
                </span>
              </button>
              <input
                type="range"
                min={FONT_SIZE_MIN}
                max={FONT_SIZE_MAX}
                value={settings.fontSize}
                onChange={(e) => onFontSizeChange(Number(e.target.value))}
                className="size-slider"
                aria-label={m.settings.fontSize}
              />
              <button
                className="size-button"
                onClick={() => onFontSizeChange(settings.fontSize + 2)}
                disabled={settings.fontSize >= FONT_SIZE_MAX}
                aria-label={m.settings.increaseFontSize}
                title={m.settings.increaseFontSize}
              >
                <span className="size-glyph large" aria-hidden="true">
                  A
                </span>
              </button>
            </div>
          </div>

          <div className="setting-group">
            <div className="setting-label">
              <span>{m.themes.title}</span>
            </div>
            {editing ? (
              <ThemeEditor
                draft={editing}
                onSave={(theme) => {
                  onSaveCustomTheme(theme);
                  setEditing(null);
                }}
                onCancel={() => setEditing(null)}
              />
            ) : (
              <>
                {/* 用意したテーマは横に並べたタイル。自作のテーマは、編集と削除のボタンと一緒に下へ */}
                <RadioGroup className="theme-tiles" aria-label={m.themes.title}>
                  {/* 既定。システムの設定に合わせて、ライトかダークにする */}
                  <ThemeOption
                    name={m.themes.auto}
                    title={m.themes.autoDescription}
                    colors={BUILTIN_THEME_COLORS.light}
                    alternate={BUILTIN_THEME_COLORS.dark}
                    active={themeChoice === AUTO_THEME}
                    onSelect={() => onThemeChange(AUTO_THEME)}
                  />
                  {BUILTIN_THEMES.map((id) => (
                    <ThemeOption
                      key={id}
                      name={m.themes[id]}
                      colors={BUILTIN_THEME_COLORS[id]}
                      active={themeChoice === id}
                      onSelect={() => onThemeChange(id)}
                    />
                  ))}
                </RadioGroup>
                <RadioGroup className="theme-options" aria-label={m.themes.custom}>
                  {settings.customThemes.map((theme, index) => (
                    <div key={theme.id} className="custom-theme-row">
                      <ThemeOption
                        name={theme.name || m.themes.defaultName(index + 1)}
                        colors={theme}
                        active={themeChoice === theme.id}
                        onSelect={() => onThemeChange(theme.id)}
                      />
                      <div className="custom-theme-actions">
                        <button
                          type="button"
                          className="text-button"
                          onClick={() => {
                            setPendingDelete(null);
                            setEditing(theme);
                          }}
                        >
                          {m.themes.edit}
                        </button>
                        {pendingDelete === theme.id ? (
                          <button
                            type="button"
                            className="text-button danger"
                            onClick={() => {
                              onDeleteCustomTheme(theme.id);
                              setPendingDelete(null);
                            }}
                          >
                            {m.themes.confirmDelete}
                          </button>
                        ) : (
                          <button type="button" className="text-button" onClick={() => setPendingDelete(theme.id)}>
                            {m.themes.delete}
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </RadioGroup>
                {settings.customThemes.length < MAX_CUSTOM_THEMES ? (
                  <button type="button" className="create-theme-button" onClick={startCreating}>
                    + {m.themes.create}
                  </button>
                ) : (
                  <p className="setting-description">{m.themes.limitReached(MAX_CUSTOM_THEMES)}</p>
                )}
              </>
            )}
          </div>


          <div className="setting-group">
            <label className="setting-label">
              <span>{m.settings.lineHeight}</span>
              <span className="setting-value">{settings.lineHeight.toFixed(1)}</span>
            </label>
            <div className="setting-control">
              <input
                type="range"
                min="1.2"
                max="3"
                step="0.1"
                value={settings.lineHeight}
                onChange={(e) => onLineHeightChange(Number(e.target.value))}
                className="size-slider"
                aria-label={m.settings.lineHeight}
              />
            </div>
          </div>

          <div className="setting-group">
            <span className="setting-label">
              <span>{m.settings.font}</span>
            </span>
            <RadioGroup
              className={`font-options ${fontNames.length > 0 ? "" : "font-options--bundled-only"}`}
              aria-label={m.settings.font}
            >
              {FONT_OPTIONS.map((font) => (
                <button
                  key={font.id}
                  type="button"
                  role="radio"
                  aria-checked={settings.fontFamily === font.id}
                  className={`font-option ${settings.fontFamily === font.id ? "active" : ""}`}
                  onClick={() => onFontFamilyChange(font.id)}
                >
                  <span className="font-sample" style={{ fontFamily: font.stack }} aria-hidden="true">
                    {FONT_SAMPLE}
                  </span>
                  <span className="font-name">{m.settings.fonts[font.id]}</span>
                </button>
              ))}
              {fontNames.length > 0 && (
                <button
                  type="button"
                  role="radio"
                  aria-checked={usingCustomFont}
                  className={`font-option ${usingCustomFont ? "active" : ""}`}
                  onClick={chooseCustomFont}
                >
                  <span
                    className="font-sample"
                    style={{ fontFamily: resolveFontStack({ fontFamily: "custom", customFont }) }}
                    aria-hidden="true"
                  >
                    {FONT_SAMPLE}
                  </span>
                  <span className="font-name">{customFont || m.settings.systemFont}</span>
                </button>
              )}
            </RadioGroup>
            {fontNames.length > 0 && (
              <>
                <label className="setting-label system-font-label" htmlFor="system-font-select">
                  <span>{m.settings.systemFont}</span>
                </label>
                <select
                  id="system-font-select"
                  ref={systemFontSelectRef}
                  className={`setting-select ${usingCustomFont ? "active" : ""}`}
                  value={customFont}
                  onChange={(e) => onCustomFontChange(e.target.value)}
                  style={customFont ? { fontFamily: `"${customFont}"` } : undefined}
                >
                  {!customFont && (
                    <option value="" disabled>
                      {m.settings.systemFontPlaceholder}
                    </option>
                  )}
                  {fontNames.map((name) => (
                    <option key={name} value={name} style={{ fontFamily: `"${name}"` }}>
                      {name}
                    </option>
                  ))}
                </select>
                <p className="setting-description">{m.settings.systemFontDescription}</p>
              </>
            )}
          </div>

          {canChangeWritingMode && (
            <div className="setting-group">
              <span className="setting-label">
                <span>{m.toolbar.writingMode}</span>
              </span>
              <div className="segmented writing-mode-switcher" role="group" aria-label={m.toolbar.writingMode}>
                <button
                  type="button"
                  className={`mode-button ${writingMode === "vertical" ? "active" : ""}`}
                  onClick={() => onWritingModeChange("vertical")}
                  aria-pressed={writingMode === "vertical"}
                  title={m.toolbar.vertical}
                >
                  {/* 右から読む、文字の列 */}
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <line x1="18" y1="4" x2="18" y2="20" />
                    <line x1="12" y1="4" x2="12" y2="20" />
                    <line x1="6" y1="4" x2="6" y2="14" />
                  </svg>
                  <span>{m.display.vertical}</span>
                </button>
                <button
                  type="button"
                  className={`mode-button ${writingMode === "horizontal" ? "active" : ""}`}
                  onClick={() => onWritingModeChange("horizontal")}
                  aria-pressed={writingMode === "horizontal"}
                  title={m.toolbar.horizontal}
                >
                  {/* 上から読む、文字の行 */}
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <line x1="4" y1="6" x2="20" y2="6" />
                    <line x1="4" y1="12" x2="20" y2="12" />
                    <line x1="4" y1="18" x2="14" y2="18" />
                  </svg>
                  <span>{m.display.horizontal}</span>
                </button>
              </div>
            </div>
          )}

          <div className="setting-group">
            <span className="setting-label">
              <span>{m.display.pages}</span>
            </span>
            <div className="segmented spread-mode-switcher" role="group" aria-label={m.display.pages} aria-keyshortcuts="P">
              <button
                type="button"
                className={`mode-button ${settings.spreadMode === "none" ? "active" : ""}`}
                onClick={() => onSpreadModeChange("none")}
                aria-pressed={settings.spreadMode === "none"}
                aria-keyshortcuts="P"
                title={m.toolbar.singlePage}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <rect x="4" y="2" width="16" height="20" rx="2" />
                </svg>
                <span>{m.display.singlePage}</span>
              </button>
              <button
                type="button"
                className={`mode-button ${settings.spreadMode === "auto" ? "active" : ""}`}
                onClick={() => onSpreadModeChange("auto")}
                aria-pressed={settings.spreadMode === "auto"}
                aria-keyshortcuts="P"
                title={m.toolbar.spread}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <rect x="2" y="2" width="9" height="20" rx="1" />
                  <rect x="13" y="2" width="9" height="20" rx="1" />
                </svg>
                <span>{m.display.spread}</span>
              </button>
            </div>
            {settings.spreadMode === "auto" && <p className="setting-description">{m.display.spreadHint}</p>}
            {fixedView !== null && fixedView !== "fit" && (
              <p className="setting-description">{m.display.spreadOffInWidth}</p>
            )}
            {fixedSpreadShifted !== null && (
              <div className="segmented">
                <button
                  type="button"
                  className={`mode-button${fixedSpreadShifted ? " active" : ""}`}
                  onClick={onFixedSpreadShiftToggle}
                  aria-pressed={fixedSpreadShifted}
                  aria-keyshortcuts="S"
                >
                  {m.display.fixedSpreadShift}
                </button>
              </div>
            )}
          </div>

          <div className="setting-group">
            <label className="setting-label" htmlFor="letter-spacing-slider">
              <span>{m.settings.letterSpacing}</span>
              <span className="setting-value">
                {settings.letterSpacing > 0 ? `${settings.letterSpacing.toFixed(2)}em` : m.settings.letterSpacingNone}
              </span>
            </label>
            <div className="setting-control">
              <input
                id="letter-spacing-slider"
                type="range"
                min={LETTER_SPACING_MIN}
                max={LETTER_SPACING_MAX}
                step={LETTER_SPACING_STEP}
                value={settings.letterSpacing}
                onChange={(e) => onLetterSpacingChange(Number(e.target.value))}
                className="size-slider"
              />
            </div>
          </div>

          <div className="setting-group">
            <label className="setting-checkbox">
              <input
                id="show-ruby-checkbox"
                type="checkbox"
                checked={settings.showRuby}
                onChange={(e) => onShowRubyChange(e.target.checked)}
              />
              <span>{m.settings.showRuby}</span>
            </label>
            <p className="setting-description">{m.settings.showRubyDescription}</p>
          </div>

          <div className="setting-group">
            <span className="setting-label">
              <span>{m.settings.pageWidth}</span>
            </span>
            <div className="segmented page-width-switcher" role="group" aria-label={m.settings.pageWidth}>
              {PAGE_WIDTHS.map((width) => (
                <button
                  key={width}
                  id={`page-width-${width}`}
                  type="button"
                  className={`mode-button ${settings.pageWidth === width ? "active" : ""}`}
                  aria-pressed={settings.pageWidth === width}
                  onClick={() => onPageWidthChange(width)}
                >
                  {m.settings.pageWidths[width]}
                </button>
              ))}
            </div>
            <p className="setting-description">{m.settings.pageWidthDescription[settings.pageWidth]}</p>
          </div>

          <div className="setting-group">
            <label className="setting-label" htmlFor="margin-slider">
              <span>{m.settings.margin}</span>
              <span className="setting-value">{settings.margin}px</span>
            </label>
            <div className="setting-control">
              <input
                id="margin-slider"
                type="range"
                min={MARGIN_MIN}
                max={MARGIN_MAX}
                step={MARGIN_STEP}
                value={settings.margin}
                onChange={(e) => onMarginChange(Number(e.target.value))}
                className="size-slider"
              />
            </div>
            <p className="setting-description">{m.settings.marginDescription}</p>
          </div>

          {/* 中央があるのは見開きだけ。1 ページずつ出している間、この設定は待つ */}
          {settings.spreadMode === "auto" && (
            <div className="setting-group">
              <label className="setting-label" htmlFor="gutter-slider">
                <span>{m.settings.gutter}</span>
                <span className="setting-value">{settings.gutter}px</span>
              </label>
              <div className="setting-control">
                <input
                  id="gutter-slider"
                  type="range"
                  min={GUTTER_MIN}
                  max={GUTTER_MAX}
                  step={GUTTER_STEP}
                  value={settings.gutter}
                  onChange={(e) => onGutterChange(Number(e.target.value))}
                  className="size-slider"
                />
              </div>
              <p className="setting-description">{m.settings.gutterDescription}</p>
            </div>
          )}
        </div>
      </aside>
    </>
  );
});
