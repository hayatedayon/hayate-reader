// ページを送ったあとに、章の名前とページを 1 度だけ読み上げる、見えない aria-live の領域。
//
// 読み上げの利用者は、ページを送っても画面の変わったことが分からない (本文の枠にはフォーカスが入らず、
// 位置の表示は文字を読み上げるだけでは見つからない)。ただし、1 ページごとに読み上げると、速く送る人にも、
// 本文を読み進めている人にも邪魔になる。そこで次のように決めた。
// - 送るのを止めて 0.6 秒たってから、1 度だけ (連続して送っても最後の 1 回)。polite なので、読み上げの
//   途中には割り込まない
// - 本を開いたとき・ウィンドウの大きさや設定を変えて組み直したとき (ページ数も一緒に変わる)・
//   裏のページ数の更新では言わない。ページか章が変わったときだけ
// - 位置は常に位置スライダー (読み上げでは「何ページ中何ページ目」) と下の帯でも確かめられる
// 見た目には何も足さない。

import { useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n/useI18n";

interface PageAnnouncerProps {
  /** 本が開いていて、位置が分かるとき */
  active: boolean;
  chapterLabel: string;
  /** 0 から数える、本全体でのページ */
  currentPage: number;
  totalPages: number;
  isPageCountComplete: boolean;
  /** 本を開き直したことを知るための印 (本のパスなど) */
  bookKey: string;
}

/** 送り終えてから言うまでの間 */
export const ANNOUNCE_DELAY_MS = 600;
/** 言い終えた文字を領域から消すまでの間。消しておくと、次に同じ文を言うときも新しい知らせになる */
export const CLEAR_AFTER_MS = 5000;

export function PageAnnouncer({ active, chapterLabel, currentPage, totalPages, isPageCountComplete, bookKey }: PageAnnouncerProps) {
  const { m } = useI18n();
  const [text, setText] = useState("");
  // 前に見た位置。最初の描画と、本を開き直した直後の描画では言わない
  const seen = useRef<{ book: string; page: number; chapter: string; total: number } | null>(null);

  // タイマーが動くときの最新の値 (ページを送ったあとにページ数が確かになっても、言うのをやめない)
  const latest = useRef({ chapterLabel, totalPages, isPageCountComplete, m });
  useEffect(() => {
    latest.current = { chapterLabel, totalPages, isPageCountComplete, m };
  });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      if (clearTimer.current) clearTimeout(clearTimer.current);
    },
    [],
  );

  useEffect(() => {
    if (!active) {
      seen.current = null;
      return;
    }
    const previous = seen.current;
    seen.current = { book: bookKey, page: currentPage, chapter: chapterLabel, total: totalPages };
    if (!previous || previous.book !== bookKey) return;
    if (previous.page === currentPage && previous.chapter === chapterLabel) return;
    // ページの数が同時に変わったのは、利用者がページを送ったのではなく、組み直した (文字の大きさ・
    // ウィンドウの大きさなど) か、裏で数え直した
    if (previous.total !== totalPages) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const now = latest.current;
      const total = now.isPageCountComplete ? String(now.totalPages) : now.m.position.approximatePages(now.totalPages);
      setText(now.m.position.announce(now.chapterLabel, currentPage + 1, total));
      if (clearTimer.current) clearTimeout(clearTimer.current);
      clearTimer.current = setTimeout(() => setText(""), CLEAR_AFTER_MS);
    }, ANNOUNCE_DELAY_MS);
  }, [active, bookKey, chapterLabel, currentPage, totalPages]);

  return (
    <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
      {active ? text : ""}
    </div>
  );
}
