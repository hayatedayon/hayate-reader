// ページの上に出す小さな窓。メモの編集とキーボード操作の一覧が使う。
//
// Esc と、暗くしたページのクリックで閉じる。開いている間はキーをこの窓が受け取る (App が
// ページ送りを止める) ので、窓に打ち込んだ文字で後ろのページがめくれることはない。

import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { useFocusTrap } from "../hooks/useFocusTrap";
import { useI18n } from "../i18n/useI18n";

interface DialogProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** パネルに足すクラス。中身に合わせて大きさを決めるため */
  className?: string;
}

export function Dialog({ title, onClose, children, className }: DialogProps) {
  const { m } = useI18n();
  const panelRef = useRef<HTMLDivElement>(null);
  // 窓が開いている間、Tab は窓の中を巡る (後ろのページに出ていかない)
  useFocusTrap(true, panelRef);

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

  // 最初の入力欄がキーを受け取る。無ければパネルが受け取り、クリックしなくても Esc と
  // Tab が効くようにする
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    // 閉じたら、開く前にフォーカスのあった部品へ戻す (設定のパネルから開いたときは、その中へ)
    const returnTo = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const field = panel.querySelector<HTMLElement>("textarea, input, [data-autofocus]");
    (field ?? panel).focus();
    return () => {
      const active = document.activeElement;
      const lost = !active || active === document.body || panel.contains(active);
      if (lost && returnTo?.isConnected) returnTo.focus({ preventScroll: true });
    };
  }, []);

  return (
    <div className="dialog-overlay" onClick={onClose}>
      <div
        ref={panelRef}
        className={`dialog${className ? ` ${className}` : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="dialog-header">
          <h2>{title}</h2>
          <button className="close-button" onClick={onClose} aria-label={m.common.close} title={m.common.close}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
        <div className="dialog-body">{children}</div>
      </div>
    </div>
  );
}
