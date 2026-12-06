// キーボード・ホイール・スワイプでページをめくる。
//
// キーボードとホイールは要素ではなくウィンドウで受ける。本文は、フォーカスを受け取らない
// iframe の中にあるため。どちらのフックも、本を開くまでは何もしない。
//
// ウィンドウの受け手は 1 度だけ付け、有効かどうかと呼ぶ関数は、描くたびに ref に入れて
// 受けたときに読む。受け手を useEffect で付け直すと、Preact は useEffect を画面を描いた後
// まで遅らせるので、その間 (拡大表示やメモを閉じた直後) に押したキーが受け手の無いまま
// 落ちる。useLayoutEffect は描いた直後、次のキーより前に動く。スワイプはページを
// 覆うページ送りの領域 (components/Viewer.tsx) で読み取り、ここにあるのは、スワイプと
// タップを見分ける幾何だけ。

import { useEffect, useLayoutEffect, useRef } from "react";
import type { PageDirection } from "../reader/types";
import { panIntent, zoomKey, type PanIntent, type ZoomAction } from "../reader/pageZoom";

/** ホイールがどれだけ回ったらページ送りとして数えるか。 */
const WHEEL_THRESHOLD = 100;
/** 1 回のホイールの操作が終わったとみなす、静かな時間。 */
const WHEEL_SETTLE_MS = 50;
/**
 * 拡大したページをホイールで動かしている間とその直後は、ページの端に着いても、続きの回転を
 * ページめくりに数えない (タッチパッドの慣性で、読んでいたページが勢いで飛ばないように)。
 */
const PAN_LOCK_MS = 400;
/**
 * 自分でスクロールするパネル (目次・表示・設定)。その上のホイールはパネルをスクロールし、後ろの
 * ページには届いてはならない。右から出るパネルはどれも .side-panel を持つ
 */
export const SCROLLING_PANELS = ".sidebar, .side-panel";

export interface ReaderNavigation {
  goToNext: () => void;
  goToPrev: () => void;
  goToPage: (page: number) => void;
  /** 読んでいるページに印を付ける。または外す (b) */
  toggleBookmark: () => void;
  /** 最後の移動を始めた場所へ戻る (Backspace) */
  goBack: () => void;
  /** 本文の検索を開く (Ctrl+F、/) */
  openSearch: () => void;
  /** 読んでいるページにメモを書く (m) */
  openNote: () => void;
  /** キーボード操作の一覧を出す (?) */
  openHelp: () => void;
  /** 本文を縦書きと横書きの間で切り替える (v) */
  toggleWritingMode: () => void;
  /** 1 ページ表示と見開き表示を切り替える (p) */
  toggleSpreadMode: () => void;
  /** コミック・固定レイアウトのページ送りの方向を切り替える (d) */
  togglePageDirection: () => void;
  toggleFixedSpreadShift: () => void;
  /** コミック・固定レイアウトの表示を、窓に収める・幅に合わせる・縦に続けるで順に替える (w) */
  toggleFixedView: () => void;
  /** ページ番号を直接入力して移動する (Ctrl+G) */
  openPageJump?: () => void;
  /** 本文の検索の次の一致へ移る (n・F3)。一致があれば true */
  nextSearchHit?: () => boolean;
  /** 本文の検索の前の一致へ移る (N・Shift+F3)。一致があれば true */
  prevSearchHit?: () => boolean;
  /**
   * コミック・固定レイアウトの拡大 (+・-・0)。拡大の操作として使ったら true (hooks/usePageZoom.ts)。
   * 固定レイアウトの本でなければ false を返す
   */
  zoom?: (action: ZoomAction) => boolean;
  /**
   * 拡大した (幅に合わせた) ページの、見える部分を動かす。動かしたら true。端まで来ていて動かせない
   * ときは false で、ページをめくる
   */
  panStep?: (intent: PanIntent) => boolean;
}

/**
 * ホイールでの移動。1 回の操作の量を足し合わせ、落ち着いてから 1 回だけ動く。
 * トラックパッドを払っても、何ページもではなく 1 ページだけめくる。
 */
export function useWheelNavigation(
  enabled: boolean,
  nav: Pick<ReaderNavigation, "goToNext" | "goToPrev"> & {
    /**
     * ホイールで固定ページを拡大・移動する (hooks/usePageZoom.ts)。使ったら true。拡大の
     * ためのホイール (Ctrl) は、ページをめくらない。固定レイアウトの本でなければ false を返す
     */
    wheelPage?: (event: WheelEvent) => boolean;
  }
) {
  const latest = useRef({ enabled, nav });
  useLayoutEffect(() => {
    latest.current = { enabled, nav };
  });

  useEffect(() => {
    let wheelTimeout: ReturnType<typeof setTimeout> | null = null;
    let accumulatedDelta = 0;
    /** ページを動かした最後の時刻。回し続けている間に端へ着いても、続きでページをめくらない */
    let pannedAt = -Infinity;

    const handleWheel = (e: WheelEvent) => {
      if (!latest.current.enabled) return;
      if ((e.target as Element | null)?.closest?.(SCROLLING_PANELS)) return;
      if (latest.current.nav.wheelPage?.(e)) {
        // webview 自身のページの拡大やスクロールを起こさない
        e.preventDefault();
        // 拡大・縮小の回転は、ページの移動の続きではない
        if (!e.ctrlKey) pannedAt = e.timeStamp;
        accumulatedDelta = 0;
        if (wheelTimeout) clearTimeout(wheelTimeout);
        return;
      }
      if (e.timeStamp - pannedAt < PAN_LOCK_MS) {
        pannedAt = e.timeStamp;
        return;
      }
      accumulatedDelta += e.deltaY;

      if (wheelTimeout) clearTimeout(wheelTimeout);

      wheelTimeout = setTimeout(() => {
        const { enabled: stillEnabled, nav: current } = latest.current;
        // 回している間に拡大表示などが開いたら、めくらない
        if (stillEnabled && Math.abs(accumulatedDelta) > WHEEL_THRESHOLD) {
          // 下へのスクロールはいつも次へ、上へのスクロールはいつも前へ (goToNext・
          // goToPrev が中で右綴じを扱う)
          if (accumulatedDelta > 0) current.goToNext();
          else current.goToPrev();
        }
        accumulatedDelta = 0;
      }, WHEEL_SETTLE_MS);
    };

    // 拡大のためのホイールは webview 自身の拡大を止めるので、受け手は passive にしない
    window.addEventListener("wheel", handleWheel, { passive: false });
    return () => {
      window.removeEventListener("wheel", handleWheel);
      if (wheelTimeout) clearTimeout(wheelTimeout);
    };
  }, []);
}

/** スワイプとして数える、指が横に動く距離 (CSS ピクセル)。 */
const SWIPE_MIN_DISTANCE = 50;
/** これより遅いドラッグは、スワイプではなく指を置いているだけ。 */
const SWIPE_MAX_MS = 800;

/**
 * `ms` の間に (dx, dy) 動いたタッチが、どちらにスワイプされたか。タップや、主に上下に
 * 動いたドラッグなら null。
 */
export function swipeDirection(dx: number, dy: number, ms: number): "left" | "right" | null {
  if (ms > SWIPE_MAX_MS || Math.abs(dx) < SWIPE_MIN_DISTANCE) return null;
  if (Math.abs(dx) < Math.abs(dy) * 1.5) return null;
  return dx < 0 ? "left" : "right";
}

/** 1 つだけの `g` が、`gg` になるかを見るために待つ時間。 */
const GG_WINDOW_MS = 800;

export type KeyAction =
  | "next"
  | "prev"
  | "first"
  | "last"
  | "bookmark"
  | "note"
  | "writingMode"
  | "spreadMode"
  | "pageDirection"
  | "fixedSpreadShift"
  | "fixedView"
  | "back"
  | "search"
  | "nextSearchHit"
  | "prevSearchHit"
  | "help";

/** 通すとブラウザがスクロールに使うキー */
const PAGING_KEYS = new Set([" ", "PageDown", "PageUp", "Home", "End"]);

/**
 * キーがすること (`gg` は除く。2 回押すので、フックが追う)。左右は綴じ方向に従う。右綴じの
 * 本では次のページは左にある。
 */
export function keyAction(key: string, shiftKey: boolean, pageDirection: PageDirection): KeyAction | null {
  const rtl = pageDirection === "rtl";
  switch (key) {
    case "G":
      return "last";
    case "g":
      return shiftKey ? "last" : null;
    case " ":
      return shiftKey ? "prev" : "next";
    case "PageDown":
    case "ArrowDown":
    case "j":
      return "next";
    case "PageUp":
    case "ArrowUp":
    case "k":
      return "prev";
    case "Home":
      return "first";
    case "End":
      return "last";
    case "ArrowLeft":
    case "h":
      return rtl ? "next" : "prev";
    case "ArrowRight":
    case "l":
      return rtl ? "prev" : "next";
    case "b":
      return "bookmark";
    case "m":
      return "note";
    case "v":
      return "writingMode";
    case "p":
      return "spreadMode";
    case "d":
      return "pageDirection";
    case "s":
      return "fixedSpreadShift";
    case "w":
      return "fixedView";
    case "n":
      return shiftKey ? "prevSearchHit" : "nextSearchHit";
    case "N":
      return "prevSearchHit";
    case "F3":
      return shiftKey ? "prevSearchHit" : "nextSearchHit";
    case "?":
      return "help";
    case "Backspace":
      return "back";
    case "/":
      return "search";
    default:
      return null;
  }
}

/**
 * キーボードでの移動。/ と Ctrl+F で検索を開く。hjkl は、それぞれが下に並ぶ矢印キーと同じで、
 * 同じように本の綴じ方向に従う。gg と G は vim と同じく本の両端へ飛ぶ。Space と Page
 * Down は先へ読み進め、Shift+Space と Page Up は戻り、Home と End は両端へ行く。ブラウザと
 * 同じ。b はページに印を付け、m はページにメモを書き、v は本文を縦書きと横書きで切り替え、
 * Backspace はブラウザの戻るボタンがリンクを戻すように移動を戻す。? でこれらを一覧にする
 * (components/KeyboardHelp.tsx。新しいキーはここにも足す)。
 */
export function useKeyboardNavigation(
  enabled: boolean,
  pageDirection: PageDirection,
  totalPages: number,
  nav: ReaderNavigation
) {
  const latest = useRef({ enabled, pageDirection, totalPages, nav });
  useLayoutEffect(() => {
    latest.current = { enabled, pageDirection, totalPages, nav };
  });
  /** 1 つだけの `g` の時刻。`gg` になるかを見るために待つ */
  const pendingGRef = useRef(0);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const { enabled, pageDirection, totalPages, nav } = latest.current;
      if (!enabled) return;
      const { goToNext, goToPrev, goToPage, toggleBookmark, goBack, openSearch, openNote, openHelp,
        toggleWritingMode, toggleSpreadMode, togglePageDirection, toggleFixedSpreadShift, toggleFixedView,
        openPageJump, nextSearchHit, prevSearchHit, zoom, panStep } = nav;
      // 設定パネルのスライダーとメニューは自分のキーを持つ。位置スライダーは
      // ドラッグした後もフォーカスを持つので、通しておき、下で自分の矢印キーの刻みを止めて
      // ページの移動に使う。
      const target = e.target as HTMLElement | null;
      const onPositionSlider = !!target?.closest(".position-slider");
      if (!onPositionSlider && target?.closest("input, select, textarea")) return;
      // Ctrl+F (Cmd+F) で探す。ほかのどこでもそうなので
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        openSearch();
        return;
      }
      // Ctrl+G (Cmd+G) でページ番号を指定して移動する
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "g" && openPageJump) {
        e.preventDefault();
        openPageJump();
        return;
      }
      if (e.ctrlKey || e.altKey || e.metaKey) return;

      // 固定ページの拡大 (+・-・0) と、拡大したページの見える部分の移動 (端まで来たらページをめくる)
      const zoomAction = zoomKey(e.key);
      if (zoomAction && zoom?.(zoomAction)) {
        e.preventDefault();
        return;
      }
      const intent = panIntent(e.key, e.shiftKey);
      if (intent && !onPositionSlider && !(e.key === " " && target?.closest("button")) && panStep?.(intent)) {
        e.preventDefault();
        return;
      }

      // Shift+g は、キーボードの配列によって "G" か、shift の付いた "g" で届く。どちらも
      // `gg` を待ち受けてはならない。
      const plainG = e.key === "g" && !e.shiftKey;
      // `gg` は最初の g がまだ新しい間だけ数える。はぐれた g がいつまでも
      // 飛ぶ準備をしたままにならないように
      const secondG = plainG && Date.now() - pendingGRef.current < GG_WINDOW_MS;
      pendingGRef.current = plainG && !secondG ? Date.now() : 0;

      const action = secondG ? "first" : keyAction(e.key, e.shiftKey, pageDirection);
      if (!action) return;
      // フォーカスのあるボタンの上の Space はボタンを押す。そのままにする
      if (e.key === " " && target?.closest("button")) return;

      switch (action) {
        case "next":
          goToNext();
          break;
        case "prev":
          goToPrev();
          break;
        case "first":
          goToPage(0);
          break;
        case "last":
          goToPage(Math.max(totalPages - 1, 0));
          break;
        case "bookmark":
          toggleBookmark();
          break;
        case "note":
          // そうしないと m が、開いたメモに打ち込まれてしまう
          e.preventDefault();
          openNote();
          break;
        case "writingMode":
          toggleWritingMode();
          break;
        case "spreadMode":
          if (!e.repeat) toggleSpreadMode();
          break;
        case "pageDirection":
          if (!e.repeat) togglePageDirection();
          break;
        case "fixedSpreadShift":
          if (!e.repeat) toggleFixedSpreadShift();
          break;
        case "fixedView":
          if (!e.repeat) toggleFixedView();
          break;
        case "nextSearchHit":
          if (nextSearchHit?.() || e.key === "F3") e.preventDefault();
          break;
        case "prevSearchHit":
          if (prevSearchHit?.() || e.key === "F3") e.preventDefault();
          break;
        case "help":
          openHelp();
          break;
        case "back":
          goBack();
          break;
        case "search":
          // そうしないとスラッシュが、開いた欄に打ち込まれてしまう
          e.preventDefault();
          openSearch();
          break;
      }
      // そうしないと Space とページのキーはスクロールし、位置スライダーの上ではどれも
      // スライダーも動かす
      if (onPositionSlider || PAGING_KEYS.has(e.key)) e.preventDefault();
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);
}
