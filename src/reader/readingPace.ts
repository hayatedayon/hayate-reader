// 残りの量を、ページと時間で表す。
//
// 残りのページは画面のレイアウトで数える。章の残りは正確で、本の残りは本全体の数
// (./progress.ts を参照) と同じだけ正しい。すべての章を測り終えれば落ち着く。
//
// 残りの時間には読む速さが要る。単位にページは使えない。32px のページは 16px のページの 3
// 分の 1 しか入らない。そこで速さは 1 分あたりの字数で持ち、ページ送りそのものから覚える。
// 離れたばかりのページに何文字あり、どれだけ画面にあったか。ちらっと見ただけのページや、
// お茶を入れている間に画面に残したページは、どちらについても何も言わないので、
// ありそうな範囲の外のページ送りからは覚えない。十分にページをめくるまでは、一般的な速さを
// 使う。

/** 利用者自身の速さが分かるまで仮に置く、1 分あたりの字数 */
export const DEFAULT_CHARS_PER_MINUTE = 500;
/** 画面のページに数える文字が無いときに仮に置く、1 ページの字数 */
export const DEFAULT_CHARS_PER_PAGE = 400;

/** これより短く画面にあったページは、読まずに飛ばした */
const MIN_PAGE_MS = 2_000;
/** これより長ければ、利用者はほかのことをしていた */
const MAX_PAGE_MS = 10 * 60_000;
/** この範囲の外の速さは、流し読みしたページか止まった時計 */
const MIN_CHARS_PER_MINUTE = 60;
const MAX_CHARS_PER_MINUTE = 3_000;
/** 1 ページが速さに効く重み。約 10 ページの移動平均 */
const SMOOTHING = 0.1;
/** 速さを既定ではなく利用者自身のものにするまでに覚えるページの数 */
export const PAGES_TO_LEARN = 5;

/** 利用者について覚えたこと。次に使うときまで覚えておく形。 */
export interface ReadingPace {
  /** 1 分あたりの字数。移動平均 */
  charsPerMinute: number;
  /** 1 ページの字数。移動平均 (読んだときのレイアウトで) */
  charsPerPage: number;
  /** ここまでに覚えたページの数 */
  samples: number;
}

export const INITIAL_PACE: ReadingPace = {
  charsPerMinute: DEFAULT_CHARS_PER_MINUTE,
  charsPerPage: DEFAULT_CHARS_PER_PAGE,
  samples: 0,
};

/**
 * `chars` 文字のページが `ms` ミリ秒画面にあってから先へめくられたとき、利用者はそのページを
 * 読んだと言えるか。短すぎれば飛ばした、長すぎればほかのことをしていた、ありそうな速さの外なら
 * 流し読みか止まった時計。速さを覚えるのにも、読んだ字数を数える (./readingLog.ts) のにも、
 * これだけを使う。
 */
export function isReadPage(chars: number, ms: number): boolean {
  if (!Number.isFinite(chars) || !Number.isFinite(ms) || chars <= 0) return false;
  if (ms < MIN_PAGE_MS || ms > MAX_PAGE_MS) return false;
  const speed = chars / (ms / 60_000);
  return speed >= MIN_CHARS_PER_MINUTE && speed <= MAX_CHARS_PER_MINUTE;
}

/** 読んでいる間の操作と操作の間で、読んでいたと数える上限。`MAX_PAGE_MS` と同じ */
export const IDLE_LIMIT_MS = MAX_PAGE_MS;

/**
 * `chars` 文字のページが `ms` ミリ秒画面にあってから先へめくられた後の速さ。
 * そのページ送りが読む速さについて何も言わなければ、そのまま返す。
 */
export function learnFromPage(pace: ReadingPace, chars: number, ms: number): ReadingPace {
  if (!isReadPage(chars, ms)) return pace;
  const speed = chars / (ms / 60_000);
  // 最初のページほど平均を大きく動かし、既定からすぐに離れるようにする
  const weight = Math.max(SMOOTHING, 1 / (pace.samples + 1));
  return {
    charsPerMinute: pace.charsPerMinute + (speed - pace.charsPerMinute) * weight,
    charsPerPage: pace.charsPerPage + (chars - pace.charsPerPage) * weight,
    samples: pace.samples + 1,
  };
}

/** 覚えていた速さを直したもの。使えないものは最初の値。 */
export function parsePace(value: unknown): ReadingPace {
  if (typeof value !== "object" || value === null) return INITIAL_PACE;
  const { charsPerMinute, charsPerPage, samples } = value as Record<string, unknown>;
  const valid = (n: unknown, min: number, max: number): n is number =>
    typeof n === "number" && Number.isFinite(n) && n >= min && n <= max;
  if (!valid(charsPerMinute, MIN_CHARS_PER_MINUTE, MAX_CHARS_PER_MINUTE)) return INITIAL_PACE;
  if (!valid(charsPerPage, 1, 100_000) || !valid(samples, 0, Number.MAX_SAFE_INTEGER)) return INITIAL_PACE;
  return { charsPerMinute, charsPerPage, samples: Math.floor(samples) };
}

/** 画面のページより後ろにある、章のページの数。 */
export function pagesLeftInChapter(pageInChapter: number, paneCount: number, totalPagesInChapter: number): number {
  return Math.max(0, totalPagesInChapter - (pageInChapter + Math.max(1, paneCount)));
}

/** 画面のページより後ろにある、本のページの数 (本全体の番号。./progress.ts を参照)。 */
export function pagesLeftInBook(currentPage: number, paneCount: number, totalPages: number): number {
  return Math.max(0, totalPages - (currentPage + Math.max(1, paneCount)));
}

/**
 * この速さであと `pages` ページ読むのにかかりそうな分数。1 分単位に切り上げる。1 ページの
 * 字数は、画面のページに文字があればその字数を使う。残りを数えるのはそのレイアウトなので。
 */
export function minutesLeft(pages: number, pace: ReadingPace, charsOnScreen: number | null): number {
  if (pages <= 0) return 0;
  const perPage = charsOnScreen && charsOnScreen > 0 ? charsOnScreen : pace.charsPerPage;
  return Math.max(1, Math.ceil((pages * perPage) / pace.charsPerMinute));
}

/** 分を時間と分にしたもの。それを言う文言のため。 */
export function splitMinutes(minutes: number): { hours: number; minutes: number } {
  const whole = Math.max(0, Math.round(minutes));
  return { hours: Math.floor(whole / 60), minutes: whole % 60 };
}
