// 縦スクロールの表示 (コミックのページを縦に続けて並べ、スクロールで読む)。
//
// 入れ物の中に、スクロールする枠 (`host`) を 1 つ置き、その中に本全体の高さの「トラック」を
// 敷く。ページは、窓の近くにあるものだけをトラックの中に置く (画像を読み込む)。遠くなったものは
// iframe ごと外す。数百ページの本でも、持っている iframe は窓の前後の数枚だけ。
// ページの高さは、読み込んだページの文書から分かるまでは見積もる (./scrollLayout.ts)。
//
// ページの文書は、窓に収める表示や幅に合わせる表示と同じ固定レイアウトの文書で (./views.ts の
// `createChapterIframeFromUrl`。章の HTML の組み立ては ./chapterHtml.ts だけ)、iframe の
// `sandbox` も同じ。このファイルはその DOM を置き、スクロールに合わせて出し入れするだけ。

import type { ChapterContent } from "../types/epub";
import type { ThemeSettings } from "../hooks/useTheme";
import { resolveThemeColors } from "../hooks/useTheme";
import { externalizeImages } from "./content";
import { ZOOM_STEP } from "./imageZoom";
import { wheelFactor, type PanIntent, type ZoomAction } from "./pageZoom";
import {
  anchorAt,
  clampScrollZoom,
  currentPage,
  estimateRatio,
  mountWindow,
  pageHeights,
  pageTops,
  scrollStep,
  scrollTopForAnchor,
  visibleRange,
  type Anchor,
  type PageSize,
} from "./scrollLayout";
import type { PageDirection, ViewportSize, WritingMode } from "./types";
import { buildChapterBlob, cleanupIframe, createChapterIframeFromUrl } from "./views";

export interface ScrollViewOptions {
  /** スクロールする枠を置く入れ物 */
  container: HTMLElement;
  total: number;
  /** ページの大きさがまだ分からないときの見積もり (本の最初のページの大きさ) */
  fallback: ViewportSize;
  settings: ThemeSettings;
  writingMode: WritingMode;
  pageDirection: PageDirection;
  language: string;
  /** ページの文書を取る (取れなければ拒む) */
  load: (index: number) => Promise<ChapterContent>;
  /** ページの文書が宣言する大きさ */
  sizeOf: (chapter: ChapterContent) => ViewportSize;
  /** ページの大きさだけを、まとめて先に知る (文書は持たない)。分かったものだけを返す */
  loadSizes: (indices: number[]) => Promise<Map<number, ViewportSize>>;
  /** いま読んでいるページ (スクロールで変わった) */
  onPage: (index: number) => void;
  /** 持っているページの iframe (リンクなどの当たり判定に使う) */
  onIframes: (iframes: HTMLIFrameElement[]) => void;
  /** 拡大 (幅の倍率) が変わった */
  onZoom: (zoom: number) => void;
}

/** ページの画像を同時にいくつまで読み込み始めるか */
const MAX_MOUNTING = 4;
/** ページの大きさを先に知るために、1 回に頼むページの数 */
const SIZE_BATCH = 40;
/** 先に知る頼みの間の、メインスレッドを空ける間隔 (ミリ秒) */
const SIZE_BATCH_GAP_MS = 30;
/** 画像を参照する小さな文書だけを覚える。大きな本でも持つバイト数と URL の数を制限する。 */
const MAX_CACHED_DOCUMENT_BYTES = 4 * 1024 * 1024;
const MAX_CACHED_DOCUMENTS = 2048;
const MAX_CACHED_PAGE_BYTES = 64 * 1024;

interface ScrollDocument {
  href: string;
  url: string;
}

interface Mounted {
  slot: HTMLDivElement;
  iframe: HTMLIFrameElement;
  urls: string[];
}

export class ScrollView {
  readonly host: HTMLDivElement;
  private readonly track: HTMLDivElement;
  private opts: ScrollViewOptions;
  private sizes: (PageSize | undefined)[];
  /** 正の大きさが分かっているページの数。全ページ分そろうと `estimateRatio` の計算を省ける */
  private knownSizes = 0;
  private heights: Float64Array = new Float64Array(0);
  private tops: Float64Array = new Float64Array(1);
  /** 幅の倍率 (1 が窓の幅) */
  private zoom = 1;
  private pageWidth = 0;
  private mounted = new Map<number, Mounted>();
  // WebKitGTK は章の blob URL を作り直すたび、ネットワーク側の使用メモリが増える。
  // 同じ表示設定で同じページに戻ったら同じ URL で新しい iframe を作る。
  private documents = new Map<number, ScrollDocument>();
  private documentBytes = 0;
  private mounting = new Set<number>();
  private failed = new Set<number>();
  private failedSizes = new Set<number>();
  /** 出し入れを作り直す (拡大・窓の大きさ・設定が変わった) たびに増やす。古い読み込みを捨てる */
  private epoch = 0;
  private reported = -1;
  /** スクロールで開いた (まだ利用者が動かしていない) ページ。そのページを「いま」とする */
  private forced: number | null = null;
  private forcedTop = 0;
  private lastTop = 0;
  private direction: 1 | -1 = 1;
  private frame = 0;
  private relayoutFrame = 0;
  private leftFrame = 0;
  private leftHeld: number | null = null;
  private destroyed = false;
  private sizeJob = false;
  private drag: { x: number; y: number; left: number; top: number } | null = null;
  private readonly onScroll = () => this.schedule();

  constructor(opts: ScrollViewOptions) {
    this.opts = opts;
    this.sizes = new Array(opts.total).fill(undefined);
    this.host = document.createElement("div");
    this.host.className = "scroll-view";
    this.host.dataset.scrollView = "";
    this.track = document.createElement("div");
    this.track.className = "scroll-track";
    this.host.append(this.track);
    this.paintHost();
    opts.container.append(this.host);
    this.host.addEventListener("scroll", this.onScroll, { passive: true });
    this.measure();
    this.layout();
    this.prefetchSizes();
  }

  // ---- 見た目・大きさ ----

  private paintHost() {
    this.host.style.background = resolveThemeColors(this.opts.settings).background;
  }

  /** ページの幅 (窓の幅に拡大の倍率をかけたもの) */
  private measure() {
    this.pageWidth = Math.max(1, this.host.clientWidth * this.zoom);
  }

  /** いまの大きさで高さと位置を決め直し、持っているページに写す */
  private layout() {
    // 全ページの大きさが分かっていれば見積もりの比は使われないのでソートを省く
    const ratio =
      this.knownSizes >= this.sizes.length
        ? this.opts.fallback.width > 0 && this.opts.fallback.height > 0
          ? this.opts.fallback.height / this.opts.fallback.width
          : 1.5
        : estimateRatio(this.sizes, this.opts.fallback);
    this.heights = pageHeights(this.sizes, this.pageWidth, ratio);
    this.tops = pageTops(this.heights);
    this.track.style.width = `${this.pageWidth}px`;
    this.track.style.height = `${this.tops[this.tops.length - 1]}px`;
    this.mounted.forEach(({ slot }, index) => this.place(slot, index));
  }

  private place(slot: HTMLDivElement, index: number) {
    slot.style.top = `${this.tops[index]}px`;
    slot.style.height = `${this.heights[index]}px`;
  }

  /**
   * 開いたページから、利用者が動かしたか。動かしていれば、そのページを「いま」とするのをやめる。
   * スクロールの知らせ (`update`) はフレームごとに 1 度なので、その前に組み直しや拡大が
   * 起きても、動いた後の位置を基準にできるよう、基準を使うたびに見直す。
   */
  private syncForced() {
    if (this.forced !== null && Math.abs(this.host.scrollTop - this.forcedTop) > 2) this.forced = null;
  }

  /** 基準の線 (窓の上から何割か)。開いたページを上端に置いている間は 0、読んでいる間は真ん中 */
  private get fraction(): number {
    this.syncForced();
    return this.forced !== null ? 0 : 0.5;
  }

  private anchor(): Anchor {
    this.syncForced();
    if (this.forced !== null) return { page: this.forced, offset: 0 };
    return anchorAt(this.tops, this.host.scrollTop, this.host.clientHeight, 0.5);
  }

  /** ページの高さや幅が変わった後、基準の点を同じ線に置いたまま組み直す */
  private relayout(anchor: Anchor = this.anchor()) {
    const fraction = this.fraction;
    const before = this.pageWidth;
    this.measure();
    this.layout();
    // ページの幅が変わると、ページの中の点までの距離も同じ割合で変わる
    const scaled = before > 0 && before !== this.pageWidth ? { ...anchor, offset: (anchor.offset * this.pageWidth) / before } : anchor;
    const top = scrollTopForAnchor(this.tops, scaled, this.host.clientHeight, fraction);
    if (Math.abs(this.host.scrollTop - top) >= 0.5) this.host.scrollTop = top;
    if (this.forced !== null) this.forcedTop = this.host.scrollTop;
  }

  /** ページの大きさが分かった。同じ見積もりでなければ、次のフレームで組み直す */
  private recordSize(index: number, size: ViewportSize) {
    const known = this.sizes[index];
    if (known && known.width === size.width && known.height === size.height) return;
    const wasValid = !!known && known.width > 0 && known.height > 0;
    const isValid = size.width > 0 && size.height > 0;
    if (!wasValid && isValid) this.knownSizes += 1;
    else if (wasValid && !isValid) this.knownSizes -= 1;
    this.sizes[index] = { width: size.width, height: size.height };
    if (this.relayoutFrame) return;
    this.relayoutFrame = requestAnimationFrame(() => {
      this.relayoutFrame = 0;
      if (this.destroyed) return;
      this.relayout();
      // 見積もりが変わると、窓にかかるページも変わる
      this.update();
    });
  }

  // ---- ページを置く・外す ----

  private stale(epoch: number, index: number): boolean {
    return this.destroyed || epoch !== this.epoch || !this.wantedNow(index);
  }

  /** いま持っておく範囲 (keep) にあるか */
  private wantedNow(index: number): boolean {
    const { first, last } = visibleRange(this.tops, this.host.scrollTop, this.host.clientHeight);
    const { keepFrom, keepTo } = mountWindow(first, last, this.opts.total, this.direction);
    return index >= keepFrom && index <= keepTo;
  }

  private async mount(index: number) {
    const epoch = this.epoch;
    this.mounting.add(index);
    try {
      let source = this.documents.get(index);
      let urls: string[] = [];
      if (!source) {
        const chapter = await this.opts.load(index);
        if (this.stale(epoch, index)) return;
        this.recordSize(index, this.opts.sizeOf(chapter));
        const images = await externalizeImages(chapter.content);
        urls = images.urls;
        if (this.stale(epoch, index)) {
          urls.forEach((url) => URL.revokeObjectURL(url));
          return;
        }
        const viewport = this.sizes[index] ?? this.opts.sizeOf(chapter);
        const blob = buildChapterBlob({ ...chapter, content: images.content }, this.opts.settings, this.opts.writingMode, {
          fixed: { viewport, scale: this.pageWidth / viewport.width },
          language: this.opts.language,
        });
        source = { href: chapter.href, url: URL.createObjectURL(blob) };
        if (urls.length === 0 && blob.size <= MAX_CACHED_PAGE_BYTES &&
            this.documents.size < MAX_CACHED_DOCUMENTS && this.documentBytes + blob.size <= MAX_CACHED_DOCUMENT_BYTES) {
          this.documents.set(index, source);
          this.documentBytes += blob.size;
        } else {
          urls.push(source.url);
        }
      }
      const iframe = createChapterIframeFromUrl(source.href, source.url);
      const slot = document.createElement("div");
      slot.className = "scroll-page";
      slot.dataset.page = String(index);
      this.place(slot, index);
      slot.append(iframe);
      this.track.append(slot);
      this.mounted.set(index, { slot, iframe, urls });
      this.publishIframes();
    } catch (err) {
      console.error(`Failed to show page ${index}:`, err);
      this.failed.add(index);
    } finally {
      this.mounting.delete(index);
      if (!this.destroyed) this.schedule();
    }
  }

  private unmount(index: number, publish = true): boolean {
    const entry = this.mounted.get(index);
    if (!entry) return false;
    this.mounted.delete(index);
    cleanupIframe(entry.iframe);
    entry.slot.remove();
    entry.urls.forEach((url) => URL.revokeObjectURL(url));
    if (publish) this.publishIframes();
    return true;
  }

  private unmountAll(publish = true) {
    let removed = false;
    for (const index of Array.from(this.mounted.keys())) {
      if (this.unmount(index, false)) removed = true;
    }
    this.documents.forEach(({ url }) => URL.revokeObjectURL(url));
    this.documents.clear();
    this.documentBytes = 0;
    if (publish && removed) this.publishIframes();
  }

  private publishIframes() {
    const indices = Array.from(this.mounted.keys()).sort((a, b) => a - b);
    this.opts.onIframes(indices.map((index) => this.mounted.get(index)!.iframe));
  }

  /** 持っているページの iframe。上から順 */
  iframes(): HTMLIFrameElement[] {
    return Array.from(this.mounted.keys())
      .sort((a, b) => a - b)
      .map((index) => this.mounted.get(index)!.iframe);
  }

  // ---- スクロールに合わせる ----

  private schedule() {
    if (this.frame || this.destroyed) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.update();
    });
  }

  /** 窓の位置に合わせて、ページを出し入れし、いまのページを知らせる */
  private update() {
    if (this.destroyed) return;
    const top = this.host.scrollTop;
    const height = this.host.clientHeight;
    if (top !== this.lastTop) {
      this.direction = top > this.lastTop ? 1 : -1;
      this.lastTop = top;
    }
    // 開いたページから利用者が動かしたら、真ん中の線で決める
    this.syncForced();

    const { first, last } = visibleRange(this.tops, top, height);
    const plan = mountWindow(first, last, this.opts.total, this.direction);
    let unmounted = false;
    for (const index of Array.from(this.mounted.keys())) {
      if (index < plan.keepFrom || index > plan.keepTo) {
        if (this.unmount(index, false)) unmounted = true;
      }
    }
    if (unmounted) this.publishIframes();
    for (const index of plan.wanted) {
      if (this.mounting.size >= MAX_MOUNTING) break;
      if (this.mounted.has(index) || this.mounting.has(index) || this.failed.has(index)) continue;
      void this.mount(index);
    }

    const page = this.forced ?? currentPage(this.tops, top, height);
    if (page !== this.reported) {
      this.reported = page;
      this.opts.onPage(page);
    }
  }

  /** ページ `index` の上端が窓の上端に来るようにスクロールして、そのページをいまのページとする。 */
  show(index: number) {
    const page = Math.min(Math.max(index, 0), this.opts.total - 1);
    this.forced = page;
    this.measure();
    this.layout();
    this.host.scrollTop = scrollTopForAnchor(this.tops, { page, offset: 0 }, this.host.clientHeight, 0);
    this.forcedTop = this.host.scrollTop;
    this.lastTop = this.host.scrollTop;
    this.update();
  }

  /** いまのページ (最後に知らせたもの)。まだ知らせていなければ -1 */
  get page(): number {
    return this.reported;
  }

  /** 設定 (色) や窓の大きさが変わった。持っているページを作り直し、読んでいた線を保つ */
  reconfigure(opts: Partial<Pick<ScrollViewOptions, "settings" | "writingMode" | "pageDirection" | "language" | "fallback">>) {
    this.opts = { ...this.opts, ...opts };
    this.paintHost();
    this.epoch += 1;
    this.unmountAll();
    this.failed.clear();
    this.relayout();
    this.update();
  }

  // ---- 移動・拡大 ----

  /** 窓の 0.9 倍ぶんスクロールする (Space・ページ送り)。動いたら true、端なら false */
  step(direction: 1 | -1): boolean {
    return this.scrollBy(0, scrollStep(this.host.clientHeight, direction));
  }

  /**
   * 見える部分を動かす (矢印キー・Space)。左右は拡大して横にはみ出しているときだけ動かし、
   * そうでなければ false (呼ぶ側が次・前のページ送り、つまり上下の 1 画面ぶんの移動にする)。
   */
  stepIntent(intent: PanIntent): boolean {
    const height = this.host.clientHeight;
    const width = this.host.clientWidth;
    switch (intent) {
      case "up":
      case "backward":
        return this.scrollBy(0, scrollStep(height, -1));
      case "down":
      case "forward":
        return this.scrollBy(0, scrollStep(height, 1));
      case "left":
        return this.scrollBy(-width * 0.8, 0);
      case "right":
        return this.scrollBy(width * 0.8, 0);
    }
  }

  private scrollBy(dx: number, dy: number): boolean {
    const { host } = this;
    const before = { left: host.scrollLeft, top: host.scrollTop };
    if (dx) this.releaseLeft();
    host.scrollLeft += dx;
    host.scrollTop += dy;
    return Math.abs(host.scrollLeft - before.left) > 0.5 || Math.abs(host.scrollTop - before.top) > 0.5;
  }

  /** ホイール。Ctrl なら拡大・縮小、そうでなければスクロール。いつも使う (ページ送りにはしない) */
  wheel(event: WheelEvent): boolean {
    if (event.ctrlKey) {
      const rect = this.host.getBoundingClientRect();
      this.setZoom(this.zoom * wheelFactor(event.deltaY, event.deltaMode), event.clientX - rect.left);
      return true;
    }
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.host.clientHeight : 1;
    const dx = (event.shiftKey ? event.deltaX || event.deltaY : event.deltaX) * unit;
    const dy = event.shiftKey ? 0 : event.deltaY * unit;
    this.scrollBy(dx, dy);
    return true;
  }

  /** ボタンとキーの拡大 */
  zoomAction(action: ZoomAction) {
    if (action === "reset") this.setZoom(1, this.host.clientWidth / 2);
    else this.setZoom(this.zoom * (action === "in" ? ZOOM_STEP : 1 / ZOOM_STEP), this.host.clientWidth / 2);
  }

  /** 幅の倍率を変える。`focusX` (窓の左から測る) の下にある点を保つ。読んでいた線も保つ */
  setZoom(zoom: number, focusX: number) {
    const next = clampScrollZoom(zoom);
    if (Math.abs(next - this.zoom) < 1e-6) return;
    const anchor = this.anchor();
    const ratio = next / this.zoom;
    const content = this.host.scrollLeft + focusX;
    this.zoom = next;
    this.epoch += 1;
    this.unmountAll();
    this.relayout(anchor);
    this.holdLeft(content * ratio - focusX);
    this.opts.onZoom(next);
    this.update();
  }

  /**
   * 拡大の後の横位置を置き、確定するまで見届ける。幅が変わった直後は、実装によってレイアウトが
   * 追いつかず、書いた値が古い幅で切り詰められて 0 に戻ることがある (Windows の WebView2 で、
   * 拡大の中心が左端に寄っていた)。読み戻して違えば、次のフレームから数回書き直す。
   * 利用者が横へ動かした・もう一度拡大した場合は、見届けをやめる。
   */
  private holdLeft(left: number) {
    cancelAnimationFrame(this.leftFrame);
    this.leftFrame = 0;
    this.leftHeld = left;
    this.setLeft(left);
    let tries = 0;
    const check = () => {
      this.leftFrame = 0;
      if (this.destroyed || this.leftHeld === null) return;
      if (Math.abs(this.host.scrollLeft - this.leftHeld) > 1) {
        this.setLeft(this.leftHeld);
        if (++tries < 5) this.leftFrame = requestAnimationFrame(check);
        else this.leftHeld = null;
      } else if (++tries < 3) this.leftFrame = requestAnimationFrame(check);
      else this.leftHeld = null;
    };
    this.leftFrame = requestAnimationFrame(check);
  }

  private setLeft(left: number) {
    this.host.scrollLeft = left;
  }

  private releaseLeft() {
    this.leftHeld = null;
  }

  /** 拡大の倍率 */
  get zoomLevel(): number {
    return this.zoom;
  }

  /** タッチパッドのピンチ。始めたときの倍率 `from` に比 `scale` をかける */
  pinch(from: number, scale: number, clientX: number) {
    const rect = this.host.getBoundingClientRect();
    this.setZoom(from * scale, clientX - rect.left);
  }

  // ---- ドラッグ ----

  beginPan(clientX: number, clientY: number) {
    this.drag = { x: clientX, y: clientY, left: this.host.scrollLeft, top: this.host.scrollTop };
  }

  movePan(clientX: number, clientY: number) {
    const drag = this.drag;
    if (!drag) return;
    this.releaseLeft();
    this.host.scrollLeft = drag.left - (clientX - drag.x);
    this.host.scrollTop = drag.top - (clientY - drag.y);
  }

  endPan() {
    this.drag = null;
  }

  // ---- ページの大きさを先に知る ----

  /**
   * まだ大きさの分からないページを、窓に近いものから、まとめて頼んで知る。分かるたびに高さが
   * 確かになり、遠いページへ飛んでも、そこへ着くまでの高さが合う。
   */
  private prefetchSizes() {
    if (this.sizeJob) return;
    this.sizeJob = true;
    void (async () => {
      try {
        while (!this.destroyed) {
          const near = Math.max(0, this.reported);
          const unknown: number[] = [];
          for (let index = 0; index < this.sizes.length; index++) {
            if (!this.sizes[index] && !this.failedSizes.has(index)) unknown.push(index);
          }
          if (unknown.length === 0) break;
          unknown.sort((a, b) => Math.abs(a - near) - Math.abs(b - near));
          const batch = unknown.slice(0, SIZE_BATCH);
          let got: Map<number, ViewportSize>;
          try {
            got = await this.opts.loadSizes(batch);
          } catch (err) {
            console.error("Failed to read the sizes of the pages:", err);
            batch.forEach((index) => this.failedSizes.add(index));
            continue;
          }
          if (this.destroyed) return;
          for (const index of batch) {
            const size = got.get(index);
            if (size) this.recordSize(index, size);
            else this.failedSizes.add(index);
          }
          await new Promise((resolve) => setTimeout(resolve, SIZE_BATCH_GAP_MS));
        }
      } finally {
        this.sizeJob = false;
      }
    })();
  }

  // ---- 終わり ----

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.epoch += 1;
    if (this.frame) cancelAnimationFrame(this.frame);
    if (this.relayoutFrame) cancelAnimationFrame(this.relayoutFrame);
    cancelAnimationFrame(this.leftFrame);
    this.host.removeEventListener("scroll", this.onScroll);
    this.unmountAll(false);
    this.sizes = [];
    this.heights = new Float64Array(0);
    this.tops = new Float64Array(0);
    this.failed.clear();
    this.failedSizes.clear();
    this.host.remove();
    this.opts.onIframes([]);
  }
}
