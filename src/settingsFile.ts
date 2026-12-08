// この端末の設定を、アプリのデータフォルダのファイルに持つ (src-tauri/src/settings.rs)。
//
// 以前は localStorage だった。WebKit は localStorage をあとから書き出すので、プロセスの強制終了
// (OS のシャットダウン・kill) の直前の変更が失われた。ここは変えたらすぐ (短くまとめて)
// Rust 側へ渡し、Rust 側がファイルへ書く。閉じるときは書き切る (./hooks/useSettingsFile.ts)。
//
//   - 起動で `loadSettings()` を 1 度だけ待つ (src/main.tsx)。読めた欄は、どのフックも `savedSection`
//     で同期して読める。最初の描画の前に読むので、既定の値で一瞬出てから変わることはない
//   - 変えた欄は `saveSection`。しばらく書いていなかったなら、同じ瞬間の変更をまとめてすぐ書く
//     (変えてすぐ強制終了しても残る)。続けて変えるとき (スライダーを動かし続けるなど) は、
//     `SETTINGS_SAVE_DELAY_MS` ごとに 1 回にまとめる (ファイルを何十回も書き直さない)。同じ値は
//     書かない
//   - 書き込みは 1 つずつ順に。前の書き込みが終わる前に次を送ると、順番が入れ替わりうるため
//   - 失敗は、同じ理由を 1 度だけ画面に知らせる。成功すれば、次の失敗をまた知らせる
//
// 保存したものには何が入っていてもおかしくないので、読んだ値を整えるのは使う側 (useTheme の
// parseStoredSettings など)。

import { getSettings, saveSettings, type SettingsSections } from "./api";
import { toReaderError, type ReaderError } from "./i18n/errors";

/**
 * 続けて変えるときに、書く間隔の最短。しばらく書いていなければ最初の変更はすぐ書く。続く変更は
 * 最後に書いてからこれだけ経ってまとめて書くので、強制終了で失うのは、この間に続けて変えた
 * ぶんだけ。
 */
export const SETTINGS_SAVE_DELAY_MS = 250;

/**
 * 読んだ (または Rust へ渡した) 欄の、JSON にした値。同じ値を書き直さないための比べ先。渡した時点で
 * 更新する (書き終えるのを待たない)。書き込み中に元の値へ戻したとき、書き終えるまで元の値のままの
 * 比べ先と同じに見えて、戻した変更が捨てられ、ファイルに途中の値が残ってしまう
 */
let known = new Map<string, string>();
/** 保存してある欄の値。読んだままで、使う側が整える */
let loaded: SettingsSections = {};
/** まだ渡していない変更 */
const pending = new Map<string, unknown>();
/** 次の微小タスクで書く印 (タイマーを使わず、同じ瞬間の変更をまとめる) */
const IMMEDIATE = Symbol("immediate");
let timer: ReturnType<typeof setTimeout> | typeof IMMEDIATE | null = null;
/** 最後に変更を Rust へ渡した時刻 */
let lastFlushAt = 0;
/** 書き込みを 1 つずつ順に行うための、最後の書き込み */
let chain: Promise<void> = Promise.resolve();
let failureHandler: ((error: ReaderError) => void) | null = null;
let lastFailure: string | null = null;

/** 保存してある設定を読む。起動で 1 度だけ。読めなければ、何も保存していないものとして始める */
export async function loadSettings(): Promise<void> {
  try {
    loaded = (await getSettings()) ?? {};
  } catch (err) {
    console.error("Failed to read the settings:", err);
    loaded = {};
  }
  known = new Map(Object.entries(loaded).map(([name, value]) => [name, JSON.stringify(value)]));
}

/** 保存してある欄の値 (整えていない)。無ければ undefined */
export function savedSection(name: string): unknown {
  return pending.has(name) ? pending.get(name) : loaded[name];
}

/** 欄を変えた。ほかの変更とまとめて (最初の 1 回はすぐ) 書く */
export function saveSection(name: string, value: unknown): void {
  const json = JSON.stringify(value);
  if (json === undefined) return;
  const current = pending.has(name) ? JSON.stringify(pending.get(name)) : known.get(name);
  if (json === current) return;
  pending.set(name, value);
  if (timer === null) {
    const wait = Math.max(0, lastFlushAt + SETTINGS_SAVE_DELAY_MS - Date.now());
    if (wait === 0) {
      // しばらく書いていない: 同じ瞬間の変更 (1 つの操作で複数の欄が変わる) をまとめて、すぐ書く
      timer = IMMEDIATE;
      queueMicrotask(() => {
        if (timer === IMMEDIATE) flushSettings();
      });
    } else {
      timer = setTimeout(flushSettings, wait);
    }
  }
}

/** 貯めている変更を今すぐ渡す。書き込みが終わるのを待つには `settleSettings` */
export function flushSettings(): void {
  if (timer !== null && timer !== IMMEDIATE) clearTimeout(timer);
  timer = null;
  if (pending.size === 0) return;
  const changes = Object.fromEntries(pending);
  pending.clear();
  lastFlushAt = Date.now();
  for (const [name, value] of Object.entries(changes)) known.set(name, JSON.stringify(value));
  enqueueWrite(
    () => saveSettings(changes),
    undefined,
    () => {
      // 次の機会 (次の変更・窓を離れるとき・閉じるとき) にもう一度試す。その間に新しい値を
      // 渡していたら (比べ先が変わっている)、新しい方を使う
      for (const [name, value] of Object.entries(changes)) {
        if (!pending.has(name) && known.get(name) === JSON.stringify(value)) pending.set(name, value);
      }
    }
  );
}

/**
 * 書き込みを順に 1 つ足す。`write` が終わったら `onSaved`、失敗したら `onFailed` の後で画面に
 * 知らせる (同じ理由は 1 度だけ)。本ごとの設定 (../bookSettings.ts) の書き込みも同じ列に並べる。
 */
export function enqueueWrite(write: () => Promise<void>, onSaved?: () => void, onFailed?: () => void): void {
  chain = chain
    .then(write)
    .then(() => {
      onSaved?.();
      lastFailure = null;
    })
    .catch((err: unknown) => {
      console.error("Failed to save the settings:", err);
      onFailed?.();
      const error = toReaderError(err);
      if (lastFailure === error.code) return;
      lastFailure = error.code;
      failureHandler?.(error);
    });
}

/** 貯めているものを渡し、すべての書き込みが終わるまで待つ。閉じる前に呼ぶ。失敗は待つ側へ返さない */
export async function settleSettings(): Promise<void> {
  flushSettings();
  await chain;
}

/**
 * 並んでいる書き込みが終わるまで待つ。貯めている変更は渡さない (それも待つなら `settleSettings`)。
 * 本を開くとき、直前に選んだ本ごとの設定 (../bookSettings.ts) の書き込みより前の値を読まないために使う。
 * `chain` は失敗を受け止め済みなので、失敗は待つ側へ返らない
 */
export async function waitForWrites(): Promise<void> {
  await chain;
}

/** 保存に失敗したことを知らせる先 (画面の通知)。外すときは null */
export function setSettingsFailureHandler(handler: ((error: ReaderError) => void) | null): void {
  failureHandler = handler;
}

/** テストで、保存してある設定を差し替える・空に戻す */
export function resetSettingsForTests(sections: SettingsSections = {}): void {
  if (timer !== null && timer !== IMMEDIATE) clearTimeout(timer);
  timer = null;
  lastFlushAt = 0;
  pending.clear();
  loaded = sections;
  known = new Map(Object.entries(sections).map(([name, value]) => [name, JSON.stringify(value)]));
  chain = Promise.resolve();
  failureHandler = null;
  lastFailure = null;
}
