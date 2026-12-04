// 表示の設定に名前を付けて保存したもの (「小説」は明朝・見開き・狭い余白、のように)。
//
// 含めるのは、書体・端末のフォント・文字の大きさ・行間・文字間・余白・見開きの中央の余白・ページの幅・
// 1 ページか見開きか・ルビの表示。含めないのは、テーマ (昼夜で変えるので、切り替えで明るさが
// 変わらないように) と先読みの数 (性能の設定)、本ごとに覚える縦書き・横書きと見開きのずれ。
// 一覧は端末のもので、設定のファイル (../settingsFile.ts) の `presets` に持つ。
import { DISPLAY_VALUE_KEYS, displayValuesOf, newId, parseStoredSettings, type DisplayValues } from "./useTheme";

export const MAX_PRESETS = 20;
export const MAX_PRESET_NAME_LENGTH = 40;
const PRESET_ID = /^preset-[a-z0-9-]{1,40}$/;

export interface DisplayPreset extends DisplayValues {
  id: string;
  name: string;
}

export function normalizePresetName(value: unknown): string {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ").slice(0, MAX_PRESET_NAME_LENGTH) : "";
}

/** 保存したものから、形の正しい名前付きの設定だけを残す。値は表示の設定と同じ決まりで整える */
export function normalizePresets(value: unknown): DisplayPreset[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const presets: DisplayPreset[] = [];
  for (const item of value) {
    if (presets.length >= MAX_PRESETS) break;
    if (typeof item !== "object" || item === null) continue;
    const { id, name } = item as Record<string, unknown>;
    const cleaned = normalizePresetName(name);
    if (typeof id !== "string" || !PRESET_ID.test(id) || seen.has(id) || !cleaned) continue;
    seen.add(id);
    presets.push({ id, name: cleaned, ...displayValuesOf(parseStoredSettings(item)) });
  }
  return presets;
}

export function newPresetId(): string {
  return `preset-${newId()}`;
}

const sameValues = (a: DisplayValues, b: DisplayValues) => DISPLAY_VALUE_KEYS.every((key) => a[key] === b[key]);

/** 今の表示と同じ値の、最初の名前付きの設定 (今どれを使っているか) */
export function matchingPreset(presets: readonly DisplayPreset[], current: DisplayValues): DisplayPreset | undefined {
  return presets.find((preset) => sameValues(preset, current));
}

/** 末尾に足す。いっぱいなら足さない */
export function addPreset(presets: DisplayPreset[], id: string, name: string, values: DisplayValues): DisplayPreset[] {
  const cleaned = normalizePresetName(name);
  if (presets.length >= MAX_PRESETS || !cleaned) return presets;
  return [...presets, { id, name: cleaned, ...values }];
}

export function renamePreset(presets: DisplayPreset[], id: string, name: string): DisplayPreset[] {
  const cleaned = normalizePresetName(name);
  if (!cleaned) return presets;
  return presets.map((preset) => (preset.id === id ? { ...preset, name: cleaned } : preset));
}

/** 名前は変えずに、値を今の表示に置き換える */
export function overwritePreset(presets: DisplayPreset[], id: string, values: DisplayValues): DisplayPreset[] {
  return presets.map((preset) => (preset.id === id ? { ...preset, ...values } : preset));
}

export function deletePreset(presets: DisplayPreset[], id: string): DisplayPreset[] {
  return presets.filter((preset) => preset.id !== id);
}
