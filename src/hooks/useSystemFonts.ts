// この端末にインストールされたフォントファミリー。設定パネルの選択のため。
//
// 一覧は起動時ではなく、はじめてパネルを開いたときに聞く。システムのすべての
// フォントファイルを読むには時間がかかり、最初のページまでの道から外しておく価値がある。
// 用意したフォントで満足する人は、その手間を一切払わない。Rust 側は最初の呼び出しの後は
// キャッシュから答える (`src-tauri/src/fonts.rs`)。

import { useEffect, useRef, useState } from "react";
import { listSystemFonts } from "../api";
import { sanitizeFontName } from "./useTheme";

export function useSystemFonts(enabled: boolean): string[] {
  const [fonts, setFonts] = useState<string[]>([]);
  const asked = useRef(false);

  useEffect(() => {
    if (!enabled || asked.current) return;
    asked.current = true;
    let cancelled = false;

    listSystemFonts()
      .then((names) => {
        if (!cancelled) setFonts(names.map(sanitizeFontName).filter(Boolean));
      })
      .catch((err) => {
        console.error("Failed to list the fonts installed on this machine:", err);
      });

    return () => {
      cancelled = true;
    };
  }, [enabled]);

  return fonts;
}
