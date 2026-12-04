// ページの下の余白に重ねる 1 行。今の章と、章の残り、本の中の位置 (%) をいつも出しておく。
//
// 位置のスライダー (PositionSlider) はポインタを画面の下に置いたときだけ出るので、それを
// 出さなくても、どこを読んでいるかが分かるようにする。場所は取らず (本文の領域は狭めない)、
// 本文の下の余白の中に置く。余白が狭くて文字が本文に重なるときと、ページいっぱいの画像の
// 本 (固定レイアウト) では出さない (App.tsx)。

import type { PaceEstimate } from "../hooks/useReadingPace";
import { useI18n } from "../i18n/useI18n";

/** これより狭い余白には置かない (文字が本文に重なる) */
export const READING_STATUS_MIN_MARGIN = 20;

interface ReadingStatusProps {
  /** 本文の下の余白 (設定の余白)。この高さの中に置く */
  margin: number;
  /** 今の章の見出し (目次から)。分からなければ空 */
  chapterLabel: string;
  currentPage: number;
  totalPages: number;
  pace: PaceEstimate;
}

export function ReadingStatus({ margin, chapterLabel, currentPage, totalPages, pace }: ReadingStatusProps) {
  const { m } = useI18n();
  const percent = Math.round(((currentPage + 1) / Math.max(totalPages, 1)) * 100);
  return (
    <footer className="reading-status" aria-label={m.position.status} style={{ height: `${margin}px` }}>
      {/* 広いウィンドウでも、本文の近くに寄せる (端に離すと目が遠くまで動く) */}
      <div className="reading-status-inner">
        <span className="reading-status-chapter">{chapterLabel}</span>
        <span className="reading-status-position">
          <span className="reading-status-pace">{m.position.chapterPagesLeft(pace.chapterPagesLeft)}</span>
          <span className="reading-status-percent">{percent}%</span>
        </span>
      </div>
    </footer>
  );
}
