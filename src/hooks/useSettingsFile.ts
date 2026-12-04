// 設定のファイル (../settingsFile.ts) へ、いつ書き出すかを、画面の生き死にに結ぶ。
//
// 変えた設定は短くまとめてから書く (SETTINGS_SAVE_DELAY_MS)。ウィンドウから離れる・隠れるときは
// すぐ書き、ウィンドウを閉じるときは書き終えるまで待つ (./useCloseFlush.ts に `settle` を渡す)。
// 書けなかったときは、理由を画面に知らせる。

import { useEffect } from "react";
import type { ReaderError } from "../i18n/errors";
import { flushSettings, setSettingsFailureHandler, settleSettings } from "../settingsFile";

/** 貯めた設定を書き終えるまで待つ。閉じる前に呼ぶ */
export const settleSettingsFile = settleSettings;

export function useSettingsFile(onSaveFailed: (error: ReaderError) => void) {
  useEffect(() => {
    setSettingsFailureHandler(onSaveFailed);
    return () => setSettingsFailureHandler(null);
  }, [onSaveFailed]);

  // 消えていく webview では pagehide が起き、アンマウントの effect は動かないことがある
  useEffect(() => {
    const onHide = () => flushSettings();
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flushSettings();
    };
    window.addEventListener("pagehide", onHide);
    window.addEventListener("blur", onHide);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", onHide);
      window.removeEventListener("blur", onHide);
      document.removeEventListener("visibilitychange", onVisibility);
      flushSettings();
    };
  }, []);
}
