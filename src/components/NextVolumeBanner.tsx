// 「これが最後のページ」と、Hayate Library が次の巻を書いていれば、そこへの案内
// (hooks/useNextVolume.ts を参照)。

import type { NextVolume } from "../api";
import { useI18n } from "../i18n/useI18n";

interface NextVolumeBannerProps {
  next: NextVolume;
  onOpen: (path: string) => void;
  onDismiss: () => void;
}

export function NextVolumeBanner({ next, onOpen, onDismiss }: NextVolumeBannerProps) {
  const { m } = useI18n();
  return (
    <div className="next-volume" role="status">
      <span className="next-volume-text">{m.nextVolume.atEnd}</span>
      <button type="button" className="primary-button" onClick={() => onOpen(next.path)}>
        {m.nextVolume.open(next.title || m.book.untitled)}
      </button>
      <button
        type="button"
        className="chapter-error-close"
        onClick={onDismiss}
        aria-label={m.nextVolume.dismiss}
        title={m.nextVolume.dismiss}
      >
        ×
      </button>
    </div>
  );
}
