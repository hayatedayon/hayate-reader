// 言語の判定と保存。React を使わないので単体テストできる。
//
// 言語を足すには: messages/ja.ts を messages/<コード>.ts に写して訳し (足りないものは
// Messages の型が示す)、MESSAGES に登録する。設定パネルは登録したすべての言語を自動で並べる。

import { savedSection, saveSection } from "../settingsFile";
import en from "./messages/en";
import ja from "./messages/ja";
import type { Messages } from "./messages/ja";

export type { Messages };

export const MESSAGES = { ja, en } satisfies Record<string, Messages>;

export type Language = keyof typeof MESSAGES;
/** 利用者が選んだもの。言語か、システムに従う 'auto' */
export type LanguagePreference = Language | "auto";

export const LANGUAGES = Object.keys(MESSAGES) as Language[];
/** システムの言語がどれも扱えないときに使う */
export const FALLBACK_LANGUAGE: Language = "en";

/** 設定のファイルの、言語の選択を持つ欄 (../settingsFile.ts) */
const SECTION = "language";

export function isLanguage(value: unknown): value is Language {
  return typeof value === "string" && (LANGUAGES as string[]).includes(value);
}

/** "ja-JP" や "en-US" のようなタグから、扱える最初の言語を選ぶ。 */
export function detectLanguage(candidates: readonly string[]): Language {
  for (const tag of candidates) {
    const base = tag.toLowerCase().split("-")[0];
    if (isLanguage(base)) return base;
  }
  return FALLBACK_LANGUAGE;
}

export function normalizePreference(value: unknown): LanguagePreference {
  return isLanguage(value) ? value : "auto";
}

export function resolveLanguage(preference: LanguagePreference, candidates: readonly string[]): Language {
  return preference === "auto" ? detectLanguage(candidates) : preference;
}

export function systemLanguages(): readonly string[] {
  if (typeof navigator === "undefined") return [];
  return navigator.languages?.length ? navigator.languages : [navigator.language];
}

export function loadLanguagePreference(): LanguagePreference {
  return normalizePreference(savedSection(SECTION));
}

/** 選んだ言語を設定のファイルへ。保存できなくても、選んだものはアプリを閉じるまで効く */
export function saveLanguagePreference(preference: LanguagePreference): void {
  saveSection(SECTION, preference);
}
