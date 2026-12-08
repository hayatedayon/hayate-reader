// 設定パネル。アプリそのものの設定 (表示言語・端末間の同期・先読み) と、キーボード操作の一覧・
// ライセンス・アプリの版。本の見え方 (テーマ・文字・余白など) は「表示」のパネル (DisplayPanel) にある。

import { memo, useEffect, useRef, useState } from "react";
import { getVersionInfo, type VersionInfo } from "../api";
import type { ThemeSettings } from "../hooks/useTheme";
import { usePanelFocus } from "../hooks/usePanelFocus";
import { PRERENDER_AHEAD_MAX, PRERENDER_AHEAD_MIN } from "../hooks/useTheme";
import { LANGUAGES, MESSAGES, normalizePreference } from "../i18n/core";
import { useI18n } from "../i18n/useI18n";
import { SyncSettings } from "./SyncSettings";

interface SettingsPanelProps {
  isOpen: boolean;
  onClose: () => void;
  settings: ThemeSettings;
  onPrerenderAheadChange: (turns: number) => void;
  /** キーボード操作の一覧を開く */
  onShowKeyboardHelp: () => void;
  onShowLicenses: () => void;
  onCopyText: (text: string) => Promise<void>;
}

export const SettingsPanel = memo(function SettingsPanel({
  isOpen,
  onClose,
  settings,
  onPrerenderAheadChange,
  onShowKeyboardHelp,
  onShowLicenses,
  onCopyText,
}: SettingsPanelProps) {
  const { m, preference, setPreference } = useI18n();
  const panelRef = useRef<HTMLElement>(null);
  usePanelFocus(isOpen, panelRef);
  const [version, setVersion] = useState<VersionInfo | null>(null);

  useEffect(() => {
    if (!isOpen || version) return;
    let active = true;
    void getVersionInfo()
      .then((info) => {
        if (active) setVersion(info);
      })
      .catch((error: unknown) => console.error("Could not load version info:", error));
    return () => { active = false; };
  }, [isOpen, version]);

  return (
    <>
      <div className={`settings-overlay ${isOpen ? "open" : ""}`} onClick={onClose} />
      <aside
        ref={panelRef}
        id="settings-panel"
        className={`side-panel settings-panel ${isOpen ? "open" : ""}`}
        aria-label={m.settings.title}
        // 閉じている間は画面の外にあるだけなので、Tab が入らないようにする
        inert={!isOpen}
        // 開いたときにフォーカスを受け取る (usePanelFocus)
        tabIndex={-1}
      >
        <div className="settings-header">
          <h2>{m.settings.title}</h2>
          <button className="close-button" onClick={onClose} aria-label={m.common.close} title={m.common.close}>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        <div className="settings-content">
          <div className="setting-group">
            <label className="setting-label" htmlFor="language-select">
              <span>{m.settings.language}</span>
            </label>
            <select
              id="language-select"
              className="setting-select"
              value={preference}
              onChange={(e) => setPreference(normalizePreference(e.target.value))}
            >
              <option value="auto">{m.settings.languageAuto}</option>
              {LANGUAGES.map((code) => (
                <option key={code} value={code} lang={code}>
                  {MESSAGES[code].languageName}
                </option>
              ))}
            </select>
          </div>

          <SyncSettings isOpen={isOpen} />

          {/* 読み方には関わらない、描画の仕組みの設定。ふだんは畳んでおく */}
          <details className="setting-group setting-advanced">
            <summary className="setting-label">{m.settings.advanced}</summary>
            <label className="setting-label">
              <span>{m.settings.prerenderAhead}</span>
              <span className="setting-value">{settings.prerenderAhead}</span>
            </label>
            <div className="setting-control">
              <input
                type="range"
                min={PRERENDER_AHEAD_MIN}
                max={PRERENDER_AHEAD_MAX}
                step="1"
                value={settings.prerenderAhead}
                onChange={(e) => onPrerenderAheadChange(Number(e.target.value))}
                className="size-slider"
                aria-label={m.settings.prerenderAhead}
              />
            </div>
            <p className="setting-description">{m.settings.prerenderAheadDescription}</p>
          </details>

          <div className="setting-group settings-links">
            <button type="button" className="secondary-button" onClick={onShowKeyboardHelp}>
              {m.settings.keyboardHelp} (?)
            </button>
            <button type="button" className="secondary-button" onClick={onShowLicenses}>
              {m.settings.licenses}
            </button>
          </div>
          {version && (
            <div className="setting-group settings-version">
              <span>{version.label}</span>
              <button type="button" className="secondary-button" onClick={() => void onCopyText(version.report)}>
                {m.settings.copyForReport}
              </button>
            </div>
          )}
        </div>
      </aside>
    </>
  );
});
