// 拡大したコミック・固定レイアウトのページの倍率と、拡大・縮小・戻すボタン。拡大している間だけ
// 出す (hooks/usePageZoom.ts)。キーボードは + - 0 で同じことができ、?の一覧にある。

import { useI18n } from "../i18n/useI18n";

interface PageZoomControlsProps {
  /** 倍率 (基準の大きさが 1) */
  scale: number;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onReset: () => void;
}

export function PageZoomControls({ scale, onZoomIn, onZoomOut, onReset }: PageZoomControlsProps) {
  const { m } = useI18n();
  return (
    <div className="page-zoom-controls" role="group" aria-label={m.pageZoom.label}>
      <button type="button" onClick={onZoomOut} aria-label={m.pageZoom.zoomOut} title={m.pageZoom.zoomOut}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <line x1="5" y1="12" x2="19" y2="12" />
        </svg>
      </button>
      <button type="button" className="page-zoom-percent" onClick={onReset} title={m.pageZoom.reset}>
        {Math.round(scale * 100)}%
      </button>
      <button type="button" onClick={onZoomIn} aria-label={m.pageZoom.zoomIn} title={m.pageZoom.zoomIn}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <line x1="12" y1="5" x2="12" y2="19" />
          <line x1="5" y1="12" x2="19" y2="12" />
        </svg>
      </button>
    </div>
  );
}
