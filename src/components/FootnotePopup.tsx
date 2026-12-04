// クリックした番号のそばに出す脚注 (reader/footnotes.ts)。
//
// 選択のメニューと同じように置く。場所があれば番号の上、無ければ下で、
// ウィンドウからはみ出さない。ページ送りの領域の上に重なるので、中をクリックしても
// ページはめくれない。Esc、閉じるボタン、ページのほかの場所のクリックで閉じる。「注へ移動」
// は本の中の注へ飛ぶ (長い注を読むときや、周りの注を読むとき)。Backspace で戻る。
//
// 注の文字は信頼できない本から来るので、文字としてだけ出す。

import { useLayoutEffect, useRef, useState } from "react";
import type { Footnote } from "../reader/footnotes";
import { useDialogFocus } from "../hooks/useFocusTrap";
import { useI18n } from "../i18n/useI18n";

interface FootnotePopupProps {
  /** 番号の画面上の場所 */
  anchor: DOMRect;
  /** 注。読んでいる間は null */
  note: Footnote | null;
  onGoTo: (href: string) => void;
  onClose: () => void;
}

/** 窓と番号の間、窓とウィンドウの端の間にあける間隔 */
const GAP = 8;

export function FootnotePopup({ anchor, note, onGoTo, onClose }: FootnotePopupProps) {
  const { m } = useI18n();
  const popupRef = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  // 開いたら窓にフォーカスを移し (名前と注の文字が読まれる)、閉じたら元へ戻す
  useDialogFocus(true, popupRef);

  // 注が届いたら置き直す。「読み込み中…」より背が高い
  useLayoutEffect(() => {
    const popup = popupRef.current;
    if (!popup) return;
    const { width, height } = popup.getBoundingClientRect();
    const above = anchor.top - height - GAP;
    const below = anchor.bottom + GAP;
    const top =
      below + height <= window.innerHeight - GAP
        ? below
        : above >= GAP
          ? above
          : Math.max(GAP, window.innerHeight - height - GAP);
    const left = Math.min(Math.max(GAP, anchor.left + anchor.width / 2 - width / 2), window.innerWidth - width - GAP);
    setPlace({ left, top });
  }, [anchor, note]);

  // useLayoutEffect で付ける。Preact は useEffect を画面を描いた後まで遅らせるので、開いた
  // 直後に押した Esc が、受け手の付く前に届いて落ちる
  useLayoutEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    // キャプチャで受ける。Esc がリーダー自身のキー操作にまで届かないように
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose]);

  return (
    <div
      ref={popupRef}
      className="footnote-popup"
      role="dialog"
      aria-label={m.footnote.title}
      tabIndex={-1}
      style={place ? { left: place.left, top: place.top } : { visibility: "hidden" }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="footnote-body" aria-live="polite">
        {note ? (
          note.paragraphs.map((paragraph, i) => <p key={i}>{paragraph}</p>)
        ) : (
          <p className="footnote-loading">{m.footnote.loading}</p>
        )}
      </div>
      <div className="footnote-actions">
        {note && (
          <button type="button" className="selection-action" onClick={() => onGoTo(note.href)}>
            {m.footnote.goTo}
          </button>
        )}
        <button type="button" className="selection-action" onClick={onClose}>
          {m.common.close}
        </button>
      </div>
    </div>
  );
}
