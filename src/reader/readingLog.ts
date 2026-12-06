// 読書の記録を決める純関数: 本を読んでいた時間と、読み終えた回。
//
// 記録そのものは Rust 側が持ち (src-tauri/src/reading_log.rs。形は shared-format/README.md)、
// Hayate Library が統計にする。ここは、何を数えるかを決めるだけで、ウィンドウ無しで試せる。
//
// ## 読んでいた時間
//
// 窓が前にあって見えていて、操作 (キー・クリック・ホイール・タッチ) が続いている間だけ数える。
// 操作と操作の間が上限 (`IDLE_LIMIT_MS`) 以内なら、その間を読んでいたと数え、超えたら、その間
// は数えない (席を離れていた)。上限は、読む速さを覚えるときの「10 分を超えて画面に残ったページは、
// ほかのことをしていた」(./readingPace.ts) と同じ値。先の分を見込んで数えることはしないので、
// 強制終了で失うのは、最後の操作より後の分だけ。窓が後ろへ回る・隠れる・閉じるときは、そこまでを
// 同じ規則で数えて止め、戻ったときは、戻った時刻から数え直す (離れていた間は数えない)。
//
// ## 読み終えた回
//
// 「読み終えた」の判定は `finished` (./readingState.ts の `isFinished`) と同じ。ただし最後のページと
// 前のページを行き来するたびに `finished` は入れ替わるので、そのたびには数えない。同じ読み通しは
// 1 回で、最後に読み終えた後に、本の前半 (`RESTART_BELOW`) へ戻ったときだけ、次に最後へ着いたら
// 新しい 1 回として数える。さらに同じ日付 (`day`) のうちは 1 冊につき 1 回までとし、同日に
// 先頭と末尾を行き来しても重複して数えない。この「前半へ戻った」は記録に残す (`restarted`)。
// 閉じて開き直しても変わらないため。読み終えたことのない本は、最初に最後へ着いたときに数える。
// 保存してある読書位置の `finished` は、一度立てたら下ろさない値 (./readingState.ts の
// `withPosition`) なので使わず、画面が今測った値を使う。
//
// ## 日付
//
// その端末のローカルの日付で、数えた時点のもの。日をまたぐ前に区切って送る。ほかの端末の記録を
// 足すときも日付は変換せず、書かれたままで足す (旅行先の端末はそこの日付で書く)。

import { IDLE_LIMIT_MS } from "./readingPace";

export { IDLE_LIMIT_MS };

/** これより前半へ戻ると、次に最後へ着いたときに新しい読み終えた回として数える */
export const RESTART_BELOW = 0.5;
/** 貯めた時間を書き出すまでの長さ。強制終了で失う分の目安 (閉じる・隠れる・本を替えるときは待たずに書く) */
export const FLUSH_AFTER_MS = 60_000;

// ---- 時間 ----

/** 数えている最中なら、最後の操作 (か、戻った) 時刻。止まっていれば null */
export interface Clock {
  last: number | null;
}

export const STOPPED: Clock = { last: null };

function credited(last: number | null, now: number): number {
  if (last === null || !Number.isFinite(now) || !Number.isFinite(last)) return 0;
  const gap = now - last;
  return gap > 0 && gap <= IDLE_LIMIT_MS ? gap : 0;
}

/** 操作があった。前の操作から上限以内ならその間を数える。止まっていれば、ここから数え始める */
export function operate(clock: Clock, now: number): { clock: Clock; ms: number } {
  return { clock: { last: now }, ms: credited(clock.last, now) };
}

/** 窓が後ろへ回った・隠れた・本を閉じた。そこまでを数えて止める */
export function pause(clock: Clock, now: number): { clock: Clock; ms: number } {
  return { clock: STOPPED, ms: credited(clock.last, now) };
}

/** 窓が前に戻った・本を開いた。離れていた間は数えず、今から数え始める */
export function resume(now: number): Clock {
  return { last: now };
}

/** その端末のローカルの日付 (`YYYY-MM-DD`)。UTC ではなく、利用者がその時刻に見ていた日付 */
export function localDay(date: Date): string {
  const pad = (n: number, width = 2) => String(n).padStart(width, "0");
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// ---- 読み終えた回 ----

export interface FinishTracker {
  /** 記録にある読み終えた回の数 */
  finishes: number;
  /** 最後に読み終えたローカルの日付 (`YYYY-MM-DD`)。同じ日の再読は数えない */
  lastFinishDay: string | null;
  /** 最後に読み終えた後で、前半へ戻ったか */
  restarted: boolean;
  /** 前に測ったとき、最後に着いていたか (入れ替わりを見るため) */
  atEnd: boolean;
}

/** 本を開いたときの追い始め。`status` は Rust 側が記録から読んだもの */
export function startTracking(
  status: { finishes: number; restarted: boolean; lastFinishDay?: string | null } | null | undefined
): FinishTracker {
  return {
    finishes: status?.finishes ?? 0,
    lastFinishDay: status?.lastFinishDay ?? null,
    restarted: status?.restarted ?? false,
    atEnd: false,
  };
}

/**
 * 画面が今測った位置を見て、読み終えた回を数えるか決める。`counted` なら新しい 1 回。
 * `progress` は本のどのあたりか (0..1)、`finished` は最後のページに着いて、ページ数が確かか。
 * `day` は今のローカルの日付 (`YYYY-MM-DD`) で、同じ日にすでに読み終えていれば数えない。
 */
export function observePosition(
  tracker: FinishTracker,
  progress: number,
  finished: boolean,
  day?: string
): { tracker: FinishTracker; counted: boolean } {
  // まだ読み終えたことのない本は、最初に最後へ着いたときに数えるので、前半へ戻ったかは要らない
  const restarted =
    tracker.finishes > 0 && (tracker.restarted || (Number.isFinite(progress) && progress < RESTART_BELOW));
  const arrived = finished && !tracker.atEnd;
  const alreadyFinishedToday = day !== undefined && tracker.lastFinishDay === day;
  if (arrived && alreadyFinishedToday) {
    return { tracker: { ...tracker, restarted: false, atEnd: true }, counted: false };
  }
  const counted = arrived && (tracker.finishes === 0 || restarted);
  if (counted) {
    return {
      tracker: {
        finishes: tracker.finishes + 1,
        lastFinishDay: day ?? tracker.lastFinishDay,
        restarted: false,
        atEnd: true,
      },
      counted,
    };
  }
  return { tracker: { ...tracker, restarted, atEnd: finished }, counted };
}
