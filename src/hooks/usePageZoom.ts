// コミック・固定レイアウトのページの拡大と移動。画面に出している固定ページのビューの並び
// (`row`) に、倍率と位置の `transform` を重ね、ホイール・ピンチ・キー・ドラッグで動かす。
// 幾何は reader/pageZoom.ts (純関数)。
//
// 倍率はページをめくっても保つ (拡大して読み進めるため)。位置は、ページごとに読み始める角
// (右から左の本は右上) に戻す。戻って来たときは、そのページを読み終わる角に置く。
// リフローの本では何もしない (呼ばれない)。ページの文書そのものは変えず、並びを
// 動かすだけなので、本の DOM と文字は触らない。

import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { measureFixedBlock } from "../reader/views";
import {
  HOME,
  ZOOM_STEP,
  cameraAt,
  canPan,
  clampCamera,
  isZoomed,
  panBy,
  stepCamera,
  wheelFactor,
  zoomAt,
  zoomBy,
  type Block,
  type Camera,
  type Edge,
  type PanIntent,
  type Size,
  type ZoomAction,
} from "../reader/pageZoom";
import type { PageDirection } from "../reader/types";

export interface PageZoomContext {
  pageDirection: PageDirection;
}

/** 画面が見る、拡大の状態 */
export interface PageZoomState {
  /** 倍率 (基準の大きさが 1)。拡大の表示に使う */
  scale: number;
  /** 拡大している */
  zoomed: boolean;
  /** 窓からはみ出していて、ドラッグで動かせる */
  pannable: boolean;
}

const OFF: PageZoomState = { scale: 1, zoomed: false, pannable: false };

/** Rust 側 (lib.rs の block_pinch_zoom) が送るタッチパッドのピンチ */
interface TouchpadPinch {
  phase: "begin" | "update" | "end";
  scale: number;
  x: number;
  y: number;
}

interface Geometry {
  row: HTMLElement;
  block: Block;
  viewport: Size;
}

export function usePageZoom(ctxRef: React.RefObject<PageZoomContext>) {
  /** 今画面に出している固定ページのビューの並び。リフローのビューなら null */
  const rowRef = useRef<HTMLElement | null>(null);
  const cameraRef = useRef<Camera>(HOME);
  /** ページをめくっても保つ倍率 */
  const scaleRef = useRef(1);
  const [state, setState] = useState<PageZoomState>(OFF);
  const stateRef = useRef<PageZoomState>(OFF);
  /** ドラッグの始まりのカメラ */
  const dragRef = useRef<{ x: number; y: number; origin: Camera } | null>(null);

  /** 並びの大きさ (窓)・組んだ塊の場所。測れなければ null */
  const geometry = useCallback((): Geometry | null => {
    const row = rowRef.current;
    if (!row || !row.isConnected) return null;
    const block = measureFixedBlock(row);
    if (!block) return null;
    return { row, block, viewport: { width: row.clientWidth, height: row.clientHeight } };
  }, []);

  /** カメラを並びに写す。動いていなければ `transform` を持たない (拡大していない本のまま) */
  const apply = useCallback((geo: Geometry, camera: Camera) => {
    cameraRef.current = camera;
    const { style } = geo.row;
    if (camera.scale === 1 && camera.x === 0 && camera.y === 0) {
      style.transform = "";
      style.transformOrigin = "";
    } else {
      const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
      const x = camera.scale === 1 ? Math.round(camera.x * dpr) / dpr : camera.x;
      const y = camera.scale === 1 ? Math.round(camera.y * dpr) / dpr : camera.y;
      style.transformOrigin = `${geo.block.left + geo.block.width / 2}px ${geo.block.top + geo.block.height / 2}px`;
      style.transform = `translate(${x}px, ${y}px) scale(${camera.scale})`;
    }
    scaleRef.current = camera.scale;
    const next: PageZoomState = {
      scale: camera.scale,
      zoomed: isZoomed(camera),
      pannable: canPan(camera, geo.block, geo.viewport),
    };
    const previous = stateRef.current;
    if (previous.scale !== next.scale || previous.zoomed !== next.zoomed || previous.pannable !== next.pannable) {
      stateRef.current = next;
      setState(next);
    }
  }, []);

  /**
   * 固定ページのビューを出した。倍率は前のページのままで、位置はそのページの読み始める角
   * (戻ってきたときは読み終わる角)。
   */
  const showFixedView = useCallback(
    (row: HTMLElement, edge: Edge) => {
      rowRef.current = row;
      dragRef.current = null;
      const geo = geometry();
      if (!geo) return;
      apply(geo, cameraAt(scaleRef.current, edge, geo.block, geo.viewport, ctxRef.current.pageDirection));
    },
    [apply, geometry, ctxRef]
  );

  /** 固定ページのビューではなくなった (リフローの章・本を閉じた) */
  const clear = useCallback(() => {
    rowRef.current = null;
    dragRef.current = null;
    cameraRef.current = HOME;
    if (stateRef.current !== OFF) {
      stateRef.current = OFF;
      setState(OFF);
    }
  }, []);

  /** 本を替えた・閉じた。次の本は拡大しないで始める */
  const reset = useCallback(() => {
    scaleRef.current = 1;
    clear();
  }, [clear]);

  /** ボタン・キーの拡大。窓の中心に向かって倍率を変える。拡大の操作として扱ったら true */
  const zoom = useCallback(
    (action: ZoomAction): boolean => {
      const geo = geometry();
      if (!geo) return false;
      const camera = cameraRef.current;
      if (action === "reset") {
        apply(geo, cameraAt(1, "start", geo.block, geo.viewport, ctxRef.current.pageDirection));
      } else {
        apply(geo, zoomBy(camera, action === "in" ? ZOOM_STEP : 1 / ZOOM_STEP, geo.block, geo.viewport));
      }
      return true;
    },
    [apply, geometry, ctxRef]
  );

  /** 見える部分を動かす (矢印キー・Space・端のクリック)。動かしたら true、端なら false */
  const step = useCallback(
    (intent: PanIntent): boolean => {
      const geo = geometry();
      if (!geo) return false;
      const next = stepCamera(cameraRef.current, intent, geo.block, geo.viewport, ctxRef.current.pageDirection);
      if (!next) return false;
      apply(geo, next);
      return true;
    },
    [apply, geometry, ctxRef]
  );

  /**
   * ホイール。Ctrl を押していれば、ポインタに向かって拡大・縮小する。そうでなければ、ページが
   * はみ出しているときに限り、見える部分を動かす (Shift で横)。動かしたら true、端で動かせない
   * ときは false (呼ぶ側がページをめくる)。
   */
  const wheel = useCallback(
    (event: WheelEvent): boolean => {
      const geo = geometry();
      if (!geo) return false;
      const rect = geo.row.getBoundingClientRect();
      // 並びの transform で縮尺が変わるので、窓の大きさ (拡大前) で測った相対位置にそろえる
      const camera = cameraRef.current;
      if (event.ctrlKey) {
        const container = geo.row.parentElement?.getBoundingClientRect() ?? rect;
        const focus = { x: event.clientX - container.left, y: event.clientY - container.top };
        apply(geo, zoomAt(camera, camera.scale * wheelFactor(event.deltaY, event.deltaMode), focus, geo.block, geo.viewport));
        return true;
      }
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? geo.viewport.height : 1;
      // Shift を押した回転は、プラットフォームによって deltaY・deltaX のどちらで届く
      const dx = (event.shiftKey ? event.deltaX || event.deltaY : event.deltaX) * unit;
      const dy = event.shiftKey ? 0 : event.deltaY * unit;
      // 動かすと見える部分は deltaY の向き (下へ回すと下が見える = 塊は上へ)
      const next = panBy(camera, -dx, -dy, geo.block, geo.viewport);
      if (next.x === camera.x && next.y === camera.y) return false;
      apply(geo, next);
      return true;
    },
    [apply, geometry]
  );

  // ---- ドラッグで動かす ----

  /** ドラッグを始める。動かせなければ false (選択など、ほかの処理に任せる) */
  const beginPan = useCallback(
    (clientX: number, clientY: number): boolean => {
      const geo = geometry();
      if (!geo || !canPan(cameraRef.current, geo.block, geo.viewport)) return false;
      dragRef.current = { x: clientX, y: clientY, origin: cameraRef.current };
      return true;
    },
    [geometry]
  );

  const movePan = useCallback(
    (clientX: number, clientY: number) => {
      const drag = dragRef.current;
      const geo = geometry();
      if (!drag || !geo) return;
      apply(geo, panBy(drag.origin, clientX - drag.x, clientY - drag.y, geo.block, geo.viewport));
    },
    [apply, geometry]
  );

  const endPan = useCallback(() => {
    dragRef.current = null;
  }, []);

  // ---- タッチパッドのピンチ ----

  useEffect(() => {
    let start: Camera | null = null;
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    listen<TouchpadPinch>("touchpad-pinch", ({ payload }) => {
      const geo = geometry();
      if (!geo) return;
      if (payload.phase === "begin") {
        start = cameraRef.current;
      } else if (payload.phase === "update" && start) {
        const container = geo.row.parentElement?.getBoundingClientRect();
        const focus = { x: payload.x - (container?.left ?? 0), y: payload.y - (container?.top ?? 0) };
        apply(geo, zoomAt(start, start.scale * payload.scale, focus, geo.block, geo.viewport));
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
  }, [apply, geometry]);

  /** ウィンドウの大きさが変わったとき等に、今のカメラを範囲に収め直す */
  const refit = useCallback(() => {
    const geo = geometry();
    if (geo) apply(geo, clampCamera(cameraRef.current, geo.block, geo.viewport));
  }, [apply, geometry]);

  return { pageZoom: state, showFixedView, clear, reset, zoom, step, wheel, beginPan, movePan, endPan, refit };
}
