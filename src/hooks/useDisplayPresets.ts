// 名前を付けて保存した表示の設定の一覧 (./displayPresets.ts)。変えたらすぐ設定のファイルへ
// (../settingsFile.ts)。切り替えは、保存した値を表示の設定にまとめて使うだけ。どれを使っているかは
// 持たず、今の表示と同じ値のものを「使用中」とする (あとから 1 つだけ変えれば、どれでもなくなる)。

import { useCallback, useEffect, useState } from "react";
import { savedSection, saveSection } from "../settingsFile";
import {
  addPreset,
  deletePreset,
  matchingPreset,
  newPresetId,
  normalizePresets,
  overwritePreset,
  renamePreset,
  type DisplayPreset,
} from "./displayPresets";
import { displayValuesOf, type DisplayValues, type ThemeSettings } from "./useTheme";

/** 設定のファイルの、名前付きの表示の設定を持つ欄 */
const SECTION = "presets";

export function useDisplayPresets(settings: ThemeSettings, apply: (values: DisplayValues) => void) {
  const [presets, setPresets] = useState<DisplayPreset[]>(() => normalizePresets(savedSection(SECTION)));

  useEffect(() => {
    saveSection(SECTION, presets);
  }, [presets]);

  const current = displayValuesOf(settings);
  const activePresetId = matchingPreset(presets, current)?.id ?? null;

  /** 今の表示に名前を付けて足す。いっぱいか名前が空なら false */
  const savePreset = useCallback(
    (name: string) => {
      const id = newPresetId();
      const next = addPreset(presets, id, name, displayValuesOf(settings));
      if (next === presets) return false;
      setPresets(next);
      return true;
    },
    [presets, settings]
  );

  /** 名前は変えず、値を今の表示に置き換える */
  const overwrite = useCallback(
    (id: string) => setPresets((prev) => overwritePreset(prev, id, displayValuesOf(settings))),
    [settings]
  );

  const rename = useCallback((id: string, name: string) => setPresets((prev) => renamePreset(prev, id, name)), []);
  const remove = useCallback((id: string) => setPresets((prev) => deletePreset(prev, id)), []);

  const use = useCallback(
    (id: string) => {
      const preset = presets.find((p) => p.id === id);
      if (preset) apply(displayValuesOf({ ...settings, ...preset }));
    },
    [presets, settings, apply]
  );

  return { presets, activePresetId, savePreset, overwrite, rename, remove, use };
}
