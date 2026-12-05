// キーボードで、いま見えているページのリンクと注の番号を選んで開く。
//
// 章の iframe はフォーカスを受けない (`tabIndex = -1`。views.ts) ので Tab は本文に届かない。
// そこでアプリの側に「リンクを選ぶ」状態を持つ。f で入り、Tab / Shift+Tab で読む順に 1 つずつ選び
// (端で折り返す)、Enter で開き (クリックと同じ処理。reader/pageClick.ts)、Esc か f で抜ける。
// ページをめくる・窓やパネルが開く・ウィンドウの大きさが変わるといった、選んだものの場所が
// 変わる出来事でも抜ける。ただし Enter で注の窓やマーカーのメニューを開いたときは、開いた
// ものを Esc か閉じるボタンで閉じたあと、呼ぶ側が `resume` を呼べば、同じものを選んだ状態に戻る
// (ページが変わった・ウィンドウの大きさが変わった・マウスを使った・f で入り直したときは戻らない)。選んだものの枠は親の文書に重ねて描く (components/LinkFocus.tsx。本の DOM
// は変えない)。対象の集め方と順序は reader/linkTargets.ts。
//
// 受け手はウィンドウに、キャプチャで 1 度だけ付ける (Esc を、ほかの Esc の受け手 (useEscape) や
// ページ送りより先に取るため。値は ref から読む。useReaderInput.ts と同じ理由で useLayoutEffect)。
// 状態の間に押した Tab・Enter・Esc・f 以外のキーは、いつもどおりに働く。

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { LinkTarget } from "../reader/linkTargets";

/** 選べるものが無かったとき、その知らせを出しておく時間 */
export const EMPTY_NOTICE_MS = 3000;

/** Enter で開く注の窓とマーカーのメニュー (components/FootnotePopup.tsx、SelectionMenu.tsx) */
const OPENED_POPUPS = ".footnote-popup, .selection-menu";

export interface LinkSelection {
  targets: LinkTarget[];
  /** 選んでいるもの。targets が空なら -1 */
  index: number;
}

/** index から step (±1) 進めた位置。端で折り返す。空なら -1 */
export function stepIndex(index: number, step: 1 | -1, count: number): number {
  if (count === 0) return -1;
  return (index + step + count) % count;
}

export function useLinkSelection(options: {
  /** 本を読んでいて、窓・メニュー・パネルが開いていない */
  enabled: boolean;
  /** ページが変わると変わる値 (抜けるきっかけ) */
  pageKey: string;
  collect: () => LinkTarget[];
  open: (target: LinkTarget) => void;
}) {
  // 選んだときのページも覚える。ページが変わった・選べなくなった (窓やパネルが開いた) とき、
  // 選んでいないものとして扱う (状態を直接消さず、見かけの値を決める)
  const [raw, setSelection] = useState<(LinkSelection & { pageKey: string }) | null>(null);
  const selection = raw && options.enabled && raw.pageKey === options.pageKey ? raw : null;
  // 見かけだけでなく、状態も捨てる (同じページに戻っても、前の選びを出さない)
  if (raw && !selection) setSelection(null);
  const latest = useRef({ ...options, selection });
  useLayoutEffect(() => {
    latest.current = { ...options, selection };
  });

  // Enter で開いたときの選び。窓やメニューを閉じたあと戻るために覚えておく
  const resumeRef = useRef<(LinkSelection & { pageKey: string }) | null>(null);
  useLayoutEffect(() => {
    resumeRef.current = null;
  }, [options.pageKey]);

  useEffect(() => {
    const onResize = () => {
      resumeRef.current = null;
      setSelection(null);
    };
    // 窓・メニューの外でマウスを使い始めたら、キーボードの流れは終わったものとして、戻らない
    // (窓の閉じるボタンを押すのは流れの中)
    const onMouse = (e: MouseEvent) => {
      if ((e.target as HTMLElement | null)?.closest?.(OPENED_POPUPS)) return;
      resumeRef.current = null;
    };
    window.addEventListener("resize", onResize);
    window.addEventListener("mousedown", onMouse, true);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("mousedown", onMouse, true);
    };
  }, []);

  /** 窓・メニューを Esc か閉じるボタンで閉じたあと、同じページなら、Enter で開く前の選びに戻る */
  const resume = useCallback(() => {
    const saved = resumeRef.current;
    resumeRef.current = null;
    if (saved && saved.pageKey === latest.current.pageKey) setSelection(saved);
  }, []);

  // 選べるものが無いと知らせた後は、しばらくして抜ける
  const empty = selection !== null && selection.targets.length === 0;
  useEffect(() => {
    if (!empty) return;
    const timer = setTimeout(() => setSelection(null), EMPTY_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [empty]);

  useLayoutEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const { enabled, selection, collect, open } = latest.current;
      if (!enabled || e.ctrlKey || e.altKey || e.metaKey) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest?.("input, select, textarea, [contenteditable='true']")) return;

      if (!selection) {
        if (e.key !== "f" && e.key !== "F") return;
        // ボタンにフォーカスが残っていると、Enter がそのボタンを押してしまう
        (document.activeElement as HTMLElement | null)?.blur?.();
        resumeRef.current = null;
        const targets = collect();
        setSelection({ targets, index: targets.length > 0 ? 0 : -1, pageKey: latest.current.pageKey });
        e.preventDefault();
        return;
      }

      switch (e.key) {
        case "Escape":
        case "f":
        case "F":
          setSelection(null);
          break;
        case "Tab":
          setSelection({
            targets: selection.targets,
            index: stepIndex(selection.index, e.shiftKey ? -1 : 1, selection.targets.length),
            pageKey: selection.pageKey,
          });
          break;
        case "Enter": {
          const chosen = selection.targets[selection.index];
          setSelection(null);
          if (chosen && !e.repeat) {
            resumeRef.current = selection;
            open(chosen);
          }
          break;
        }
        default:
          // ほかのキーは、いつもどおり (ページをめくれば、ここで抜ける)
          return;
      }
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  return { selection: selection && { targets: selection.targets, index: selection.index }, resume };
}
