// 本ごとに覚える設定 (縦書き・横書き、ページ送りの向き、見開きのずれ、固定レイアウトの表示)。
//
// 本の数だけ増えるので、冊数の上限は置かない (数万冊でも、古い本から消えない)。Rust 側
// (src-tauri/src/settings.rs) がメモリに持ち、本を開くときの読み出しはファイルを読まない (ただし、
// 列に残っている書き込みが終わるのを待ってから読む)。ファイルの大きさの上限を超えるときだけ、
// 書かずにそう知らせる。本は、指紋 (無ければパス) で見分ける
// (./reader/writingModeChoices.ts の choiceKey)。
//
// 読めない・書けない選択は、本が自身のレイアウトで開くだけ。書けなかったときは、開いている本では
// 選んだ組み方を使い続ける。

import { getBookSettings, setBookFixedView, setBookReversePageDirection, setBookSpreadShift, setBookWritingMode, type BookSettings } from "./api";
import { enqueueWrite, waitForWrites } from "./settingsFile";
import type { FixedView, WritingMode } from "./reader/types";

const OWN: BookSettings = { writingMode: null, spreadShift: false, fixedView: null, reversePageDirection: false };

/** 本に覚えてある設定。読めなければ本自身の組み方 */
export async function loadBookSettings(book: string): Promise<BookSettings> {
  try {
    // 直前に選んだ向きなどの書き込みが列に残っていることがある。終わる前に読むと、開き直した本が古い値で開く
    await waitForWrites();
    const saved = await getBookSettings(book);
    return {
      writingMode: saved.writingMode === "vertical" || saved.writingMode === "horizontal" ? saved.writingMode : null,
      spreadShift: saved.spreadShift === true,
      fixedView: saved.fixedView === "width" || saved.fixedView === "scroll" ? saved.fixedView : null,
      reversePageDirection: saved.reversePageDirection === true,
    };
  } catch (err) {
    console.error("Failed to read the settings of the book:", err);
    return OWN;
  }
}

/** 本に選んだ向きを覚える。null なら忘れる */
export function rememberWritingMode(book: string, mode: WritingMode | null): void {
  enqueueWrite(() => setBookWritingMode(book, mode));
}

/** 見開きをずらしたかを覚える */
export function rememberFixedSpreadShift(book: string, shifted: boolean): void {
  enqueueWrite(() => setBookSpreadShift(book, shifted));
}

/** 固定レイアウトの表示を覚える。窓に収める (既定) なら忘れる */
export function rememberFixedView(book: string, view: FixedView): void {
  enqueueWrite(() => setBookFixedView(book, view === "fit" ? null : view));
}

export function rememberReversePageDirection(book: string, reversed: boolean): void {
  enqueueWrite(() => setBookReversePageDirection(book, reversed));
}
