// ウィンドウの下に沿った読書位置のスライダー。
//
// ポインタが画面の下に近づくまでは邪魔にならないようにし、ポインタが離れると
// 少ししてまた消える。その間合いは ../hooks/useSliderVisibility.ts にあり、
// このコンポーネントはスライダーを並べるだけ。
//
// 右綴じの本ではスライダーは逆に進む。軌道を反転し、両端の表示を入れ替え、塗りを
// 右から伸ばす。ページと同じように、綴じの側へドラッグすると先へ進む。

import { useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n/useI18n";
import type { PageDirection } from "../reader/types";
import type { PaceEstimate } from "../hooks/useReadingPace";
import { splitMinutes } from "../reader/readingPace";

interface PositionSliderProps {
  isVisible: boolean;
  /** スライダーを出したままにする (ポインタがスライダーか、それを出す領域の上にある)。 */
  onKeepVisible: () => void;
  /** ポインタがスライダーから離れた。 */
  onLeave: () => void;
  currentPage: number;
  totalPages: number;
  /** まだ見積もっただけの章があれば false で、合計はおよその値。 */
  isPageCountComplete: boolean;
  pageDirection: PageDirection;
  onSeek: (page: number) => void;
  /** 残りの量。ページと時間で (hooks/useReadingPace.ts を参照) */
  pace: PaceEstimate;
  /** 増えるたびにページ番号の直接入力欄を開いてフォーカスする (Ctrl+G) */
  jumpRequest?: number;
}

export function PositionSlider({
  isVisible,
  onKeepVisible,
  onLeave,
  currentPage,
  totalPages,
  isPageCountComplete,
  pageDirection,
  onSeek,
  pace,
  jumpRequest = 0,
}: PositionSliderProps) {
  const { m } = useI18n();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const handledJumpRef = useRef(jumpRequest);

  useEffect(() => {
    if (jumpRequest > 0 && jumpRequest !== handledJumpRef.current) {
      handledJumpRef.current = jumpRequest;
      setDraft(String(currentPage + 1));
      setEditing(true);
    }
  }, [jumpRequest, currentPage]);

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editing]);

  const startJump = () => {
    onKeepVisible();
    setDraft(String(currentPage + 1));
    setEditing(true);
  };

  const commitJump = () => {
    const normalized = draft.trim().replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
    if (/^\d+$/.test(normalized)) {
      const page = Number.parseInt(normalized, 10);
      const clamped = Math.min(Math.max(page, 1), Math.max(totalPages, 1));
      onSeek(clamped - 1);
    }
    setEditing(false);
    onLeave();
  };

  const cancelJump = () => {
    setEditing(false);
    onLeave();
  };

  const duration = (minutes: number) => {
    const { hours, minutes: rest } = splitMinutes(minutes);
    return m.position.duration(hours, rest);
  };
  const isRtl = pageDirection === "rtl";
  const lastPage = Math.max(totalPages - 1, 0);
  // スライダーの塗り: 本の中での今のページの位置
  const progressPercent = (currentPage / Math.max(lastPage, 1)) * 100;

  // 読んでいるページの番号と、本のページの数。すべての章を測り終えるまで、合計はおよその値。
  const currentLabel = editing ? (
    <form
      className="page-jump-form"
      onSubmit={(e) => {
        e.preventDefault();
        commitJump();
      }}
    >
      <input
        ref={inputRef}
        type="text"
        inputMode="numeric"
        className="page-jump-input"
        value={draft}
        aria-label={m.position.jumpInput}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            cancelJump();
          }
        }}
        onBlur={() => setEditing(false)}
      />
    </form>
  ) : (
    <button
      type="button"
      className="position-label position-jump-button"
      onClick={startJump}
      title={m.position.jumpButton(currentPage + 1)}
      aria-label={m.position.jumpButton(currentPage + 1)}
      aria-keyshortcuts="Control+G"
    >
      {currentPage + 1}
    </button>
  );
  const totalLabel = (
    <span className="position-label">
      {isPageCountComplete ? totalPages : m.position.approximatePages(totalPages)}
    </span>
  );

  const track = (
    <input
      type="range"
      className={`position-slider${isRtl ? " rtl" : ""}`}
      min={0}
      max={lastPage}
      // 右から左の軌道は逆に数えるので、値は入れるときも出すときも反転する
      value={isRtl ? lastPage - currentPage : currentPage}
      // 右綴じの値は逆に数える (左へ進む) ので、数字のままだと読み上げが「18 中 15」のように、今のページと
      // 逆に聞こえる。読み上げには、名前とページの言葉を渡す
      aria-label={m.position.slider}
      aria-valuetext={m.position.sliderValue(
        currentPage + 1,
        isPageCountComplete ? String(totalPages) : m.position.approximatePages(totalPages),
        Math.round(((currentPage + 1) / Math.max(totalPages, 1)) * 100),
      )}
      onChange={(e) => {
        const value = parseInt(e.target.value, 10);
        onSeek(isRtl ? lastPage - value : value);
      }}
      style={{
        background: `linear-gradient(to ${isRtl ? "left" : "right"}, var(--accent-color) 0%, var(--accent-color) ${progressPercent}%, var(--border-strong) ${progressPercent}%, var(--border-strong) 100%)`,
      }}
    />
  );

  return (
    <>
      {/* 画面の下の、スライダーを出す見えない領域 */}
      <div className="slider-trigger-area" onMouseEnter={onKeepVisible} />
      <div
        className={`position-slider-container ${isVisible ? "visible" : ""}${editing ? " editing" : ""} ${isRtl ? "rtl" : ""}`}
        onMouseEnter={onKeepVisible}
        onMouseLeave={() => {
          if (!editing) onLeave();
        }}
      >
        <div className="position-pace" title={pace.learnt ? undefined : m.position.estimateHint}>
          <span>
            {m.position.chapterPagesLeft(pace.chapterPagesLeft)}
            {pace.chapterPagesLeft > 0 && m.position.chapterTimeLeft(duration(pace.chapterMinutesLeft))}
          </span>
          {pace.bookMinutesLeft > 0 && <span>{m.position.bookTimeLeft(duration(pace.bookMinutesLeft))}</span>}
        </div>
        <div className="position-slider-wrapper">
          {isRtl ? (
            <>
              {totalLabel}
              {track}
              {currentLabel}
            </>
          ) : (
            <>
              {currentLabel}
              {track}
              {totalLabel}
            </>
          )}
          <span className="position-percent">
            {Math.round(((currentPage + 1) / Math.max(totalPages, 1)) * 100)}%
          </span>
        </div>
      </div>
    </>
  );
}
