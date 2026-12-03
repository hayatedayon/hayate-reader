// ページの上の短い知らせ (hooks/useNotice.ts を参照)。

import type { ReaderNotice } from "../hooks/useNotice";
import { errorMessage } from "../i18n/errors";
import { useI18n } from "../i18n/useI18n";

interface NoticeBannerProps {
  notice: ReaderNotice;
  onDismiss: () => void;
  /** 本の外へのリンクのアドレスをコピーする */
  onCopy?: (text: string) => void;
}

export function NoticeBanner({ notice, onDismiss, onCopy }: NoticeBannerProps) {
  const { m } = useI18n();
  const failed = notice.kind === "error";
  const text = notice.kind === "error" ? errorMessage(notice.error, m) : m.notice[notice.kind];

  return (
    <div className={`notice-banner${failed ? " failed" : ""}`} role={failed ? "alert" : "status"}>
      {notice.kind === "externalLink" ? (
        // アドレスは本が書いた文字列。文字としてだけ出す
        <div className="notice-lines">
          <span className="notice-text">{text}</span>
          <span className="notice-address">{notice.address}</span>
        </div>
      ) : (
        <div className="notice-lines">
          <span className="notice-text">{text}</span>
          {notice.kind === "error" && notice.error.detail && <span className="error-detail">{notice.error.detail}</span>}
        </div>
      )}
      {notice.kind === "externalLink" && onCopy && (
        <button type="button" className="chapter-error-retry" onClick={() => onCopy(notice.address)}>
          {m.notice.copyAddress}
        </button>
      )}
      <button type="button" className="chapter-error-close" onClick={onDismiss} aria-label={m.common.close} title={m.common.close}>
        ×
      </button>
    </div>
  );
}
