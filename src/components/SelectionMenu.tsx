// 選んだ文字かマーカーのそばの小さなメニュー。
//
// 選択の上では、各色のマーカーとコピーと、選んだ文字をこの本で検索することを出す。クリックしたマーカーの上では、新しい色、メモ、
// コピー、消すことを出す (マーカーを引いたリンクの文字なら、リンクへ移動も。注の番号の文字なら、注を開くも)。ページ送りの領域の上に重なるので、中をクリックしても
// ページはめくれない。Esc かほかの場所のクリックで閉じる (App は選択も外す)。

import { useLayoutEffect, useRef, useState } from "react";
import { HIGHLIGHT_COLORS, type HighlightColor } from "../reader/annotations";
import { HIGHLIGHT_PAINT } from "../reader/chapterHtml";
import { useDialogFocus } from "../hooks/useFocusTrap";
import { useI18n } from "../i18n/useI18n";
import { GAP, menuPlace } from "./menuPlace";

interface SelectionMenuProps {
  /** 言葉の画面上の場所。メニューはそのすぐ上か下に置く */
  anchor: DOMRect;
  /** クリックしたマーカーの色。新しい選択の上なら undefined */
  current?: HighlightColor;
  onColor: (color: HighlightColor) => void;
  onCopy: () => void;
  /** 選んだ文字を検索の言葉にして、本文を検索する (検索の言葉にできる新しい選択の上だけ) */
  onSearchSelection?: () => void;
  /** Ctrl+F・/ が押された。選んだ文字があれば、それを検索の言葉にして検索を開く */
  onOpenSearch?: () => void;
  /** マーカーにメモを書く (マーカーのときだけ) */
  onNote?: () => void;
  /** マーカーを消す (マーカーのときだけ) */
  onRemove?: () => void;
  /** 押した位置のリンクをたどる (マーカーを引いたリンクの文字を押したときだけ) */
  onFollowLink?: () => void;
  /** 押した位置の注の番号の注を開く (マーカーを引いた注の番号の文字を押したときだけ) */
  onOpenNote?: () => void;
  onClose: () => void;
}

export function SelectionMenu({ anchor, current, onColor, onCopy, onSearchSelection, onOpenSearch, onNote, onRemove, onFollowLink, onOpenNote: onOpenFootnote, onClose }: SelectionMenuProps) {
  const { m } = useI18n();
  const menuRef = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  const [stacked, setStacked] = useState(false);
  // 置き場所が決まって見えるようになったら、最初のボタンにフォーカスを移す (キーボードと読み上げの
  // 利用者が開いたことに気づき、矢印で選べる)。閉じたら元へ戻す
  useDialogFocus(place !== null, menuRef, { target: (menu) => menu.querySelector("button") });

  // 1 行に並べた幅がウィンドウに収まらなければ (最小の幅 400px の英語など)、色の行と操作の行の
  // 2 段にする。そのうえで、場所があれば言葉の上、無ければ下で、ウィンドウからはみ出さない
  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    // 段を戻して、1 行のときの幅を測る (表示は変えない: 同じ同期の処理の中で戻す)
    menu.classList.remove("stacked");
    const fits = menu.getBoundingClientRect().width <= window.innerWidth - 2 * GAP;
    if (stacked === fits) {
      menu.classList.toggle("stacked", stacked);
      setStacked(!fits);
      return;
    }
    menu.classList.toggle("stacked", stacked);
    const { width, height } = menu.getBoundingClientRect();
    setPlace(menuPlace(anchor, { width, height }, { width: window.innerWidth, height: window.innerHeight }));
  }, [anchor, stacked]);

  // useLayoutEffect で付ける。Preact は useEffect を画面を描いた後まで遅らせるので、開いた
  // 直後に押した Esc が、受け手の付く前に届いて落ちる
  useLayoutEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const menu = menuRef.current;
      if (menu && ["ArrowRight", "ArrowLeft", "Home", "End"].includes(e.key) && menu.contains(document.activeElement)) {
        // ツールバーの作法: 矢印キーでボタンの間を動く (端では反対の端へ)
        const buttons = [...menu.querySelectorAll<HTMLButtonElement>("button")];
        const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const to =
          e.key === "Home" ? 0 : e.key === "End" ? buttons.length - 1 : (at + (e.key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length;
        e.preventDefault();
        e.stopPropagation();
        buttons[to]?.focus();
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c") {
        e.preventDefault();
        onCopy();
      } else if (onOpenSearch && !e.altKey && ((e.ctrlKey || e.metaKey) ? e.key.toLowerCase() === "f" : e.key === "/")) {
        // メニューが開いている間、ページのキーは止まっている (hooks/useReaderInput.ts) ので、
        // ここで受ける。止めないと、同じキーがもう 1 度検索を開く
        e.preventDefault();
        e.stopPropagation();
        onOpenSearch();
      }
    };
    // キャプチャで受ける。Esc がリーダー自身のキー操作にまで届かないように
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose, onCopy, onOpenSearch]);

  const colorName = (color: HighlightColor) => m.highlight.colors[color];

  return (
    <div
      ref={menuRef}
      className={`selection-menu${stacked ? " stacked" : ""}`}
      role="toolbar"
      aria-label={current ? m.highlight.menuForHighlight : m.highlight.menuForSelection}
      style={place ? { left: place.left, top: place.top } : { visibility: "hidden" }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      {HIGHLIGHT_COLORS.map((color) => (
        <button
          key={color}
          type="button"
          className={`selection-color${current === color ? " active" : ""}`}
          style={{ backgroundColor: HIGHLIGHT_PAINT[color] }}
          aria-pressed={current ? current === color : undefined}
          aria-label={current ? m.highlight.recolor(colorName(color)) : m.highlight.add(colorName(color))}
          title={current ? m.highlight.recolor(colorName(color)) : m.highlight.add(colorName(color))}
          onClick={() => onColor(color)}
        />
      ))}
      <span className="selection-menu-divider" />
      {onFollowLink && (
        <button type="button" className="selection-action follow-link" onClick={onFollowLink}>
          {m.highlight.followLink}
        </button>
      )}
      {onOpenFootnote && (
        <button type="button" className="selection-action open-note" onClick={onOpenFootnote}>
          {m.highlight.openNote}
        </button>
      )}
      {onNote && (
        <button type="button" className="selection-action" onClick={onNote}>
          {m.highlight.note}
        </button>
      )}
      <button type="button" className="selection-action" onClick={onCopy}>
        {m.highlight.copy}
      </button>
      {onSearchSelection && (
        <button type="button" className="selection-action search-book" onClick={onSearchSelection}>
          {m.highlight.searchBook}
        </button>
      )}
      {onRemove && (
        <button type="button" className="selection-action danger" onClick={onRemove}>
          {m.highlight.remove}
        </button>
      )}
    </div>
  );
}
