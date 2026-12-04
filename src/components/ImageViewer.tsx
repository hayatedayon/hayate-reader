// 本の画像を、ページの上に拡大して出す。
//
// 画像をクリックすると開く。Viewer.tsx のページ送りの領域が imageSourceAt
// (reader/views.ts) で画像を探す。ホイールとタッチパッドのピンチでポインタに向かって
// 拡大・縮小し、ドラッグで画像を動かし、ダブルクリックで画面に合わせた大きさと画像自身の
// 画素の大きさを切り替える。幾何は reader/imageZoom.ts にある。

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import type { PointerEvent as ReactPointerEvent, MouseEvent as ReactMouseEvent } from "react";
import type { Size, ZoomState } from "../reader/imageZoom";
import { clampPan, fittedState, fitScale, toggleZoom, zoomTo, ZOOM_STEP } from "../reader/imageZoom";
import { useDialogFocus } from "../hooks/useFocusTrap";
import { useI18n } from "../i18n/useI18n";

interface ImageViewerProps {
  /** 出す画像。null なら閉じたまま */
  src: string | null;
  onClose: () => void;
}

/**
 * Rust 側 (lib.rs の block_pinch_zoom) が送るタッチパッドのピンチ。Rust 側は、
 * webview がそれでウィンドウ全体を拡大しないようにしている。`scale` はピンチを
 * 始めたときからの比。
 */
interface TouchpadPinch {
  phase: "begin" | "update" | "end";
  scale: number;
  x: number;
  y: number;
}

/** 倍率を 2 倍にするホイールの量。小さいほど速い。 */
const WHEEL_PX_PER_DOUBLING = 400;
/** これより動かなければ、押したのはドラッグではなくクリック。 */
const DRAG_THRESHOLD_PX = 4;

const windowSize = (): Size => ({ width: window.innerWidth, height: window.innerHeight });

export function ImageViewer({ src, onClose }: ImageViewerProps) {
  const { m } = useI18n();
  const overlayRef = useRef<HTMLDivElement>(null);
  // 開いたら窓へ、閉じたら元の部品へ。開いている間、Tab は窓の中だけを巡る
  useDialogFocus(src !== null, overlayRef, { trap: true });
  /** ここで読み込んだ画像とその大きさ。展開するまでは null */
  const [picture, setPicture] = useState<{ size: Size } | null>(null);
  /** 展開した要素そのもの。これを画面に出す (下を参照) */
  const elementRef = useRef<HTMLImageElement | null>(null);
  /** 画像の要素を画面に置く場所 */
  const holderRef = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState<Size>(windowSize);
  const [zoom, setZoom] = useState<ZoomState>({ scale: 1, x: 0, y: 0 });
  const dragRef = useRef<{ startX: number; startY: number; origin: ZoomState; moved: boolean } | null>(null);
  /** 次のクリックで終わる押し込みが画像を動かしたか */
  const draggedRef = useRef(false);
  /** 最後に描いた倍率。ピンチの出発点にする */
  const zoomRef = useRef(zoom);
  useEffect(() => {
    zoomRef.current = zoom;
  }, [zoom]);

  // blob URL は出どころの章のビューのもので、そのビューを落とすと無効になる。拡大表示を
  // 開いている間に、ウィンドウの大きさを変えるとそうなることがある。ここで
  // 展開した要素はその後も画像を持つので、画面に出すのは要素そのもので、URL を読み込み直す
  // 2 つ目の <img> は使わない。(fetch() でバイトを写すことはできない。CSP の connect-src は
  // blob: を許しておらず、このために広げる必要もない)
  useEffect(() => {
    if (!src) return;
    let cancelled = false;
    const load = async () => {
      const img = new Image();
      img.src = src;
      await img.decode();
      if (cancelled) return;
      // 自分の大きさを持たない画像 (一部の SVG) は正方形で出す
      const size = img.naturalWidth > 0 && img.naturalHeight > 0
        ? { width: img.naturalWidth, height: img.naturalHeight }
        : { width: 1000, height: 1000 };
      const current = windowSize();
      setViewport(current);
      setZoom(fittedState(size, current));
      img.className = "image-viewer-picture";
      img.alt = "";
      img.draggable = false;
      elementRef.current = img;
      setPicture({ size });
    };
    load().catch(() => {
      if (!cancelled) onClose();
    });
    return () => {
      cancelled = true;
      elementRef.current = null;
      setPicture(null);
    };
  }, [src, onClose]);

  // React が作った要素ではないので、置き場所と大きさは手で決める
  useLayoutEffect(() => {
    const holder = holderRef.current;
    const element = elementRef.current;
    if (!holder || !element || !picture) return;
    holder.replaceChildren(element);
    return () => holder.replaceChildren();
  }, [picture]);

  useLayoutEffect(() => {
    const element = elementRef.current;
    if (!element || !picture) return;
    const { style } = element;
    style.width = `${picture.size.width * zoom.scale}px`;
    style.height = `${picture.size.height * zoom.scale}px`;
    style.transform = `translate(calc(-50% + ${zoom.x}px), calc(-50% + ${zoom.y}px))`;
  }, [picture, zoom]);

  // ウィンドウの大きさが変わったら、画像を合わせ直す
  useEffect(() => {
    if (!picture) return;
    const onResize = () => {
      const current = windowSize();
      setViewport(current);
      setZoom(fittedState(picture.size, current));
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [picture]);

  /** 画面の点。倍率のずれと同じく、ビューポートの中心から測る */
  const fromCentre = useCallback(
    (clientX: number, clientY: number) => ({ x: clientX - viewport.width / 2, y: clientY - viewport.height / 2 }),
    [viewport]
  );

  const zoomBy = useCallback(
    (factor: number, focus = { x: 0, y: 0 }) => {
      if (!picture) return;
      setZoom((z) => zoomTo(z, z.scale * factor, focus, picture.size, viewport));
    },
    [picture, viewport]
  );

  const fit = useCallback(() => {
    if (picture) setZoom(fittedState(picture.size, viewport));
  }, [picture, viewport]);

  // ホイールはネイティブの受け手でとる。React のものは passive で、webview 自身のページの
  // 拡大も動いてはならない。
  useEffect(() => {
    const overlay = overlayRef.current;
    if (!overlay || !picture) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      zoomBy(Math.pow(2, -delta / WHEEL_PX_PER_DOUBLING), fromCentre(e.clientX, e.clientY));
    };
    overlay.addEventListener("wheel", onWheel, { passive: false });
    return () => overlay.removeEventListener("wheel", onWheel);
  }, [picture, zoomBy, fromCentre]);

  // ピンチは、始めたときの倍率を指に向かって変える
  useEffect(() => {
    if (!picture) return;
    let start: ZoomState | null = null;
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    listen<TouchpadPinch>("touchpad-pinch", ({ payload }) => {
      if (payload.phase === "begin") {
        start = zoomRef.current;
      } else if (payload.phase === "update" && start) {
        const from = start;
        setZoom(zoomTo(from, from.scale * payload.scale, fromCentre(payload.x, payload.y), picture.size, viewport));
      } else {
        start = null;
      }
    })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => {
        // アプリの外 (Vite の開発サーバーだけ) では、受けるものが何も無い
      });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [picture, viewport, fromCentre]);

  // useLayoutEffect で付ける。Preact は useEffect を画面を描いた後まで遅らせるので、開いた
  // 直後に押した Esc が、受け手の付く前に届いて落ちる
  useLayoutEffect(() => {
    if (!src) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      switch (e.key) {
        case "Escape":
          onClose();
          break;
        case "+":
        case "=":
          zoomBy(ZOOM_STEP);
          break;
        case "-":
          zoomBy(1 / ZOOM_STEP);
          break;
        case "0":
          fit();
          break;
        default:
          return;
      }
      e.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [src, onClose, zoomBy, fit]);

  if (!src) return null;

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as Element).closest("button")) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { startX: e.clientX, startY: e.clientY, origin: zoom, moved: false };
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || !picture) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
    drag.moved = true;
    setZoom(clampPan({ ...drag.origin, x: drag.origin.x + dx, y: drag.origin.y + dy }, picture.size, viewport));
  };

  const handlePointerUp = () => {
    draggedRef.current = dragRef.current?.moved ?? false;
    dragRef.current = null;
  };

  // 閉じるのは、ポインタが上がったときではなくクリックを待つ。そのとき拡大表示が
  // 消えていると、クリックが下のページ送りの領域に落ちてページがめくれる。
  const handleClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    const dragged = draggedRef.current;
    draggedRef.current = false;
    if (dragged) return;
    const target = e.target as Element;
    if (!target.closest(".image-viewer-picture, .image-viewer-controls")) onClose();
  };

  const handleDoubleClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (!picture || (e.target as Element).closest("button")) return;
    setZoom((z) => toggleZoom(z, fromCentre(e.clientX, e.clientY), picture.size, viewport));
  };

  const fitted = picture ? zoom.scale <= fitScale(picture.size, viewport) * 1.01 : true;
  const percent = Math.round(zoom.scale * 100);

  return (
    <div
      ref={overlayRef}
      className={`image-viewer ${fitted ? "" : "zoomed"}`}
      role="dialog"
      aria-modal="true"
      aria-label={m.imageViewer.title}
      tabIndex={-1}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onClick={handleClick}
      onPointerCancel={() => (dragRef.current = null)}
      onDoubleClick={handleDoubleClick}
    >
      <div ref={holderRef} className="image-viewer-holder" />
      <div className="image-viewer-controls">
        <button onClick={() => zoomBy(1 / ZOOM_STEP)} aria-label={m.imageViewer.zoomOut} title={m.imageViewer.zoomOut}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <line x1="5" y1="12" x2="19" y2="12" />
          </svg>
        </button>
        <button className="image-viewer-percent" onClick={fit} title={m.imageViewer.fit}>
          {percent}%
        </button>
        <button onClick={() => zoomBy(ZOOM_STEP)} aria-label={m.imageViewer.zoomIn} title={m.imageViewer.zoomIn}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <line x1="12" y1="5" x2="12" y2="19" />
            <line x1="5" y1="12" x2="19" y2="12" />
          </svg>
        </button>
        <button onClick={onClose} aria-label={m.common.close} title={m.common.close}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>
      </div>
    </div>
  );
}
