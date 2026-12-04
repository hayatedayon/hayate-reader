// Rust 側から返ったエラーを、画面に出す形にする。
//
// Tauri のコマンドは `{ code, detail }` で失敗する (src-tauri/src/error.rs)。code は
// `errors` の下の文言を指し、detail (英語の技術的な説明) は不具合の報告のために残す。
// catch に届くそのほかのもの (投げられた Error や、ただの文字列) は、その文字を detail に
// 持つ不明なエラーとして運び、画面に届くまでに何も落とさない。

import type { Messages } from "./core";

export interface ReaderError {
  code: string;
  detail?: string;
}

/** 失敗した `invoke` (やほかの何か) が投げたものを ReaderError にする */
export function toReaderError(err: unknown): ReaderError {
  if (err && typeof err === "object" && typeof (err as { code?: unknown }).code === "string") {
    const { code, detail } = err as { code: string; detail?: unknown };
    return typeof detail === "string" ? { code, detail } : { code };
  }
  if (err instanceof Error) return { code: "unknown", detail: err.message };
  return { code: "unknown", detail: String(err) };
}

/** エラーの、画面の言語での文言 */
export function errorMessage(error: ReaderError, m: Messages): string {
  const messages: Record<string, string> = m.errors;
  return Object.hasOwn(messages, error.code) ? messages[error.code] : m.errors.unknown;
}
