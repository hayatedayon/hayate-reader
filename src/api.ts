// Rust 側のコマンド (src-tauri/src/lib.rs の invoke_handler) を呼ぶ唯一の場所。
//
// コマンドの名前・引数・返り値の型はここにだけ書く。画面のほかの場所は `invoke` を直接
// 呼ばず (ESLint の no-restricted-imports が検出する)、ここの関数を呼ぶ。Rust 側でコマンドの
// 名前や引数を変えたら、ここだけを直せばよく、食い違えば型チェックがそれを使う場所を
// 見つける。返り値の型は Rust の serde の構造と対応する (Rust から来る本の型は
// src/types/epub.ts)。

import { Channel, invoke } from "@tauri-apps/api/core";
import type { ChapterContent, Creator, EpubBookInfo } from "./types/epub";
import type { BookAnnotations } from "./reader/annotations";
import type { BookReadingState } from "./reader/readingState";
import type { SearchEvent } from "./reader/search";

/** 本を見分けるもの。ファイルが移動していても、識別子と指紋で記録を見つけ直せる */
export interface BookId {
  path: string;
  identifier: string;
  fingerprint: string;
}

/** 開いた本の記録 (lib.rs の BookRecords) */
export interface BookRecords {
  /** 前回読んだところ。まだ読んでいなければ null */
  state: BookReadingState | null;
  /** しおり・メモ・マーカー。無ければ null */
  annotations: BookAnnotations | null;
  /** 読書の記録の状態 (reading_log.rs の Status)。読み終えた回の数と、読み終えた後に前半へ戻ったか */
  readingLog?: { finishes: number; restarted: boolean; lastFinishDay?: string };
}

/** 読書の記録に足す分 (reading_log.rs の Delta)。日付はその端末のローカルの日付 */
export interface ReadingLogDelta {
  fingerprint: string;
  identifier: string;
  title: string;
  author: string;
  day: string;
  seconds: number;
  chars: number;
  finishes: { at: string; day: string }[];
  /** 今の値。変わったときだけ入れる */
  restarted?: boolean;
}

/** 最初の画面の「最近読んだ本」の 1 項目 (reading_state.rs の RecentBook) */
export interface RecentBook {
  path: string;
  title: string;
  author: string;
  /** 表示用の著者・訳者などの一覧 (共有ファイルの `authors`)。空 (相手の古い書き方) なら `author` を出す */
  authors: Creator[];
  /** 0..1。最後に本を置いたときに記録したもの */
  progress: number;
  finished: boolean;
  lastReadAt: string;
  /** ファイルが、読んだときの場所にもう無い */
  missing: boolean;
}

/** OS が渡した本と、Hayate Library が開くように頼んだしおり (lib.rs の PendingFile) */
export interface PendingFile {
  path: string;
  bookmarkId?: string;
}

/** Hayate Library が書いたシリーズの次の巻 (next_volume.rs の NextVolume) */
export interface NextVolume {
  path: string;
  title: string;
}

/** 端末間の同期の設定 (lib.rs の SyncStatus) */
export interface SyncStatus {
  /** 同期に使うフォルダ。同期をオフにしていれば空 */
  folder: string;
}

/** licenses.rs の Licenses */
export interface Licenses {
  app: string;
  thirdParty: string;
  /** AppImage で動いているときだけ */
  bundledLibraries: string | null;
}

// ---- 本 ----

/** WebView 初期化時に Rust 側で現行クライアント ID を確定させる */
export function beginBookClient(): Promise<number> {
  return invoke<number>("begin_book_client");
}

/** 本を開き、書誌と目次を返す (章の中身は返さない)。`(clientId, requestSeq)` で逆順完了の上書きを防ぐ */
export function openBook(path: string, requestSeq?: number, clientId?: number): Promise<EpubBookInfo> {
  return invoke<EpubBookInfo>("open_book", { path, clientId, requestSeq });
}

/** 本を閉じて、Rust 側が持っているものを放す。`openId` を渡すとその世代の本だけを閉じる */
export function closeBook(path: string, openId?: number, requestSeq?: number, clientId?: number): Promise<void> {
  return invoke<void>("close_book", { path, openId, clientId, requestSeq });
}

export function getChapter(path: string, index: number): Promise<ChapterContent> {
  return invoke<ChapterContent>("get_chapter", { path, index });
}

/** いくつかの章をまとめて読む。読めなかった章は含まれない */
export function getChaptersBatch(path: string, indices: number[]): Promise<Record<number, ChapterContent>> {
  return invoke<Record<number, ChapterContent>>("get_chapters_batch", { path, indices });
}

/** 本文を探す。見つけた一致は `onEvent` に届く。新しい検索を始めると、前の検索は止まる */
export function searchBook(path: string, query: string, onEvent: Channel<SearchEvent>): Promise<void> {
  return invoke<void>("search_book", { path, query, onEvent });
}

/** OS が開くように渡した本があれば、それを受け取る (1 回だけ渡される) */
export function takePendingFile(): Promise<PendingFile | null> {
  return invoke<PendingFile | null>("take_pending_file");
}

// ---- 本の記録 ----

/**
 * 開いた本の記録をまとめて読む。ほかの端末の記録は、ここで 1 度だけ合わせる。
 */
export function openBookRecords(book: BookId): Promise<BookRecords> {
  return invoke<BookRecords>("open_book_records", {
    path: book.path,
    identifier: book.identifier,
    fingerprint: book.fingerprint,
  });
}

export function saveReadingState(entry: BookReadingState): Promise<void> {
  return invoke<void>("save_reading_state", { entry });
}

/** 読んだ時間と読み終えた日を、読書の記録に足す */
export function recordReading(delta: ReadingLogDelta): Promise<void> {
  return invoke<void>("record_reading", { delta });
}

export function saveAnnotations(entry: BookAnnotations): Promise<void> {
  return invoke<void>("save_annotations", { entry });
}

// ---- ウィンドウを閉じる ----

/** Rust 側が、ウィンドウを閉じる前に画面へ知らせるイベント (src-tauri/src/closing.rs) */
export const CLOSE_REQUESTED_EVENT = "close-requested";

/** 画面が閉じる要求のイベントを受け取れる間は true にする。そうでなければ、待たずに閉じる */
export function armCloseGuard(armed: boolean): Promise<void> {
  return invoke<void>("arm_close_guard", { armed });
}

/** 貯めた記録を書き終えた。ウィンドウを閉じる */
export function finishClose(): Promise<void> {
  return invoke<void>("finish_close", {});
}

/** この端末で最近読んだ本。すぐに返る */
export function listRecentBooks(): Promise<RecentBook[]> {
  return invoke<RecentBook[]>("list_recent_books", {});
}

/** 最近読んだ本を、ほかの端末の記録に合わせる。何か変わったら true (一覧を取り直す) */
export function pullRecentBooks(): Promise<boolean> {
  return invoke<boolean>("pull_recent_books", {});
}

export function forgetRecentBook(path: string, forgottenAt: string): Promise<void> {
  return invoke<void>("forget_recent_book", { path, forgottenAt });
}

/** 最後のページで、Hayate Library が書いた次の巻を聞く */
export function getNextVolume(path: string): Promise<NextVolume | null> {
  return invoke<NextVolume | null>("get_next_volume", { path });
}

/**
 * メモを Markdown で書き出す。保存先のダイアログは Rust 側が開く。書いたら true
 * (取り消したら false)
 */
export function exportNotes(title: string, fileName: string, markdown: string): Promise<boolean> {
  return invoke<boolean>("export_notes", { title, fileName, markdown });
}

// ---- 設定 ----

export function getSyncSettings(): Promise<SyncStatus> {
  return invoke<SyncStatus>("get_sync_settings");
}

/** 同期のフォルダを、Rust 側が開くダイアログで選ぶ。取り消したら null */
export function chooseSyncFolder(title: string): Promise<SyncStatus | null> {
  return invoke<SyncStatus | null>("choose_sync_folder", { title });
}

export function stopSync(): Promise<SyncStatus> {
  return invoke<SyncStatus>("stop_sync");
}

/**
 * この端末の設定 (src-tauri/src/settings.rs)。欄の名前 (`display`・`language`・`pace`・`presets`) と、
 * 画面が決めた形の値。画面は読んだ値を整えて使う (../settingsFile.ts)。
 */
export type SettingsSections = Record<string, unknown>;

/** 起動のときに 1 度だけ読む保存した設定。無い欄は入っていない */
export function getSettings(): Promise<SettingsSections> {
  return invoke<SettingsSections>("get_settings");
}

/** 変えた欄を保存する。ほかの欄は変わらない */
export function saveSettings(changes: SettingsSections): Promise<void> {
  return invoke<void>("save_settings", { changes });
}

/** 本に覚えてある設定 (settings.rs の BookSettingsView)。`book` は ../reader/writingModeChoices.ts の choiceKey */
export interface BookSettings {
  /** 利用者が選んだ向き。本自身の向きのままなら null */
  writingMode: "vertical" | "horizontal" | null;
  /** 固定レイアウトの見開きを 1 ページずらしている */
  spreadShift: boolean;
  /** 固定レイアウトの表示。窓に収める (既定) なら null */
  fixedView: "width" | "scroll" | null;
  reversePageDirection: boolean;
}

export function getBookSettings(book: string): Promise<BookSettings> {
  return invoke<BookSettings>("get_book_settings", { book });
}

/** 本に選んだ向きを覚える。null なら忘れる */
export function setBookWritingMode(book: string, mode: "vertical" | "horizontal" | null): Promise<void> {
  return invoke<void>("set_book_writing_mode", { book, mode });
}

/** 固定レイアウトの表示を覚える。null (窓に収める) なら忘れる */
export function setBookFixedView(book: string, view: "width" | "scroll" | null): Promise<void> {
  return invoke<void>("set_book_fixed_view", { book, view });
}

export function setBookSpreadShift(book: string, shifted: boolean): Promise<void> {
  return invoke<void>("set_book_spread_shift", { book, shifted });
}

export function setBookReversePageDirection(book: string, reversed: boolean): Promise<void> {
  return invoke<void>("set_book_reverse_page_direction", { book, reversed });
}

export function listSystemFonts(): Promise<string[]> {
  return invoke<string[]>("list_system_fonts");
}

export function getLicenses(): Promise<Licenses> {
  return invoke<Licenses>("get_licenses");
}

export interface VersionInfo {
  label: string;
  report: string;
}

export function getVersionInfo(): Promise<VersionInfo> {
  return invoke<VersionInfo>("get_version_info");
}

/** 裏で行う同期フォルダへの書き出し。null は成功、エラーは端末への保存後の同期の失敗。 */
export const SYNC_SAVE_RESULT_EVENT = "records-sync-result";
