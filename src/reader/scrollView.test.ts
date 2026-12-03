// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseStoredSettings } from "../hooks/useTheme";
import type { ChapterContent } from "../types/epub";
import { ScrollView, type ScrollViewOptions } from "./scrollView";

const settings = parseStoredSettings(null);

/** jsdom は組まないので、スクロールする枠の大きさは決める。scrollTop は代入がそのまま効く */
function sizeHost(host: HTMLElement, width: number, height: number) {
  Object.defineProperty(host, "clientWidth", { value: width, configurable: true });
  Object.defineProperty(host, "clientHeight", { value: height, configurable: true });
}

let blobs: string[];
let revoked: string[];
let frames: FrameRequestCallback[];

beforeEach(() => {
  blobs = [];
  revoked = [];
  frames = [];
  URL.createObjectURL = vi.fn(() => {
    const url = `blob:test/${blobs.length}`;
    blobs.push(url);
    return url;
  });
  URL.revokeObjectURL = vi.fn((url: string) => {
    revoked.push(url);
  });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
  vi.stubGlobal("cancelAnimationFrame", () => {});
  // 組まない文書の中の size は、clientWidth が 0 のまま。枠の大きさは、作った後に決める
  const original = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function () {
    return original.call(this);
  };
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

/** 次のフレームを全部動かす */
const flushFrames = () => {
  const pending = frames.splice(0);
  pending.forEach((callback) => callback(0));
};

const settle = async (ms = 0) => {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, ms));
    flushFrames();
  }
};

interface Harness {
  view: ScrollView;
  container: HTMLDivElement;
  pages: number[];
  iframes: HTMLIFrameElement[];
  zooms: number[];
  loaded: number[];
  sized: number[][];
}

function make(total: number, over: Partial<ScrollViewOptions> = {}, hostSize = { width: 600, height: 800 }): Harness {
  const container = document.createElement("div");
  document.body.append(container);
  const harness: Harness = {
    view: undefined as unknown as ScrollView,
    container,
    pages: [],
    iframes: [],
    zooms: [],
    loaded: [],
    sized: [],
  };
  const options: ScrollViewOptions = {
    container,
    total,
    fallback: { width: 1000, height: 1500 },
    settings,
    writingMode: "horizontal",
    pageDirection: "rtl",
    language: "ja",
    load: async (index): Promise<ChapterContent> => {
      harness.loaded.push(index);
      return { id: `p${index}`, href: `p${index}.xhtml`, content: `<html><body><img src="book-resource://localhost/t/${index}.png"/></body></html>` };
    },
    // 3 ページごとに縦に倍長いページ
    sizeOf: (chapter) => ({ width: 1000, height: Number(chapter.id.slice(1)) % 3 === 0 ? 3000 : 1500 }),
    loadSizes: async (indices) => {
      harness.sized.push(indices);
      return new Map(indices.map((index) => [index, { width: 1000, height: index % 3 === 0 ? 3000 : 1500 }]));
    },
    onPage: (index) => harness.pages.push(index),
    onIframes: (iframes) => {
      harness.iframes = iframes;
    },
    onZoom: (zoom) => harness.zooms.push(zoom),
    ...over,
  };
  // 枠の大きさは、作る前に決まっていなければならない (入れ物の中に置いた直後に測る)
  const create = document.createElement.bind(document);
  const spy = vi.spyOn(document, "createElement").mockImplementation((tag: string, ...rest: [ElementCreationOptions?]) => {
    const element = create(tag, ...rest);
    if (tag === "div") sizeHost(element, hostSize.width, hostSize.height);
    return element;
  });
  harness.view = new ScrollView(options);
  spy.mockRestore();
  return harness;
}

describe("ScrollView", () => {
  it("lays the whole book out as one track, estimating until the sizes are known", async () => {
    const h = make(100);
    const track = h.container.querySelector<HTMLElement>(".scroll-track")!;
    // 幅 600。最初は本の最初のページの比 (1.5) で 100 ページ
    expect(parseFloat(track.style.height)).toBeCloseTo(600 * 1.5 * 100);
    // 大きさを先に知る頼みは 40 ページずつ、間を空けて届く
    await settle(60);
    // 大きさを先に知る頼みが届くと、3 ページごとの倍長いページが入る (34 ページ)
    const expected = (66 * 1.5 + 34 * 3) * 600;
    expect(parseFloat(track.style.height)).toBeCloseTo(expected);
    h.view.destroy();
  });

  it("puts only the pages near the window in, and the first one is the page it was asked to show", async () => {
    const h = make(300);
    h.view.show(150);
    await settle();
    const pages = Array.from(h.container.querySelectorAll<HTMLElement>(".scroll-page")).map((el) => Number(el.dataset.page));
    expect(pages.length).toBeGreaterThan(0);
    expect(pages.length).toBeLessThanOrEqual(10);
    expect(pages).toContain(150);
    for (const index of pages) expect(Math.abs(index - 150)).toBeLessThanOrEqual(7);
    expect(h.pages[h.pages.length - 1]).toBe(150);
    expect(h.view.page).toBe(150);
    // 何も読み込まなかったページは、文書も取っていない
    expect(h.loaded.every((index) => Math.abs(index - 150) <= 7)).toBe(true);
    // 本の一番上のページは、まだ iframe が無い
    expect(h.container.querySelector('.scroll-page[data-page="0"]')).toBeNull();
    h.view.destroy();
  });

  it("drops distant iframes, reuses their chapter URLs, and revokes them when the view is rebuilt or closed", async () => {
    const h = make(300);
    h.view.show(10);
    await settle();
    const first = Array.from(h.container.querySelectorAll<HTMLElement>(".scroll-page")).map((el) => Number(el.dataset.page));
    expect(first).toContain(10);
    const pageTen = () => h.container.querySelector<HTMLIFrameElement>('.scroll-page[data-page="10"] iframe')!;
    const oldFrame = pageTen();
    const oldUrl = oldFrame.src;
    h.view.show(200);
    await settle();
    const later = Array.from(h.container.querySelectorAll<HTMLElement>(".scroll-page")).map((el) => Number(el.dataset.page));
    expect(later.some((index) => index <= 20)).toBe(false);
    expect(later).toContain(200);
    expect(oldFrame.isConnected).toBe(false);
    expect(revoked).not.toContain(oldUrl);
    expect(h.iframes.length).toBe(later.length);
    h.view.show(10);
    await settle();
    expect(pageTen()).not.toBe(oldFrame);
    expect(pageTen().src).toBe(oldUrl);
    expect(h.loaded.filter((index) => index === 10)).toHaveLength(1);
    h.view.reconfigure({ settings: { ...settings, theme: "dark" } });
    await settle();
    expect(revoked).toContain(oldUrl);
    expect(pageTen().src).not.toBe(oldUrl);
    h.view.destroy();
    expect(h.container.querySelector(".scroll-view")).toBeNull();
    expect(blobs.every((url) => revoked.includes(url))).toBe(true);
    expect(h.iframes).toEqual([]);
  });

  it("revokes an oversized document when it leaves the window", async () => {
    const h = make(30, {
      load: async (index) => ({
        id: `p${index}`,
        href: `p${index}.xhtml`,
        content: `<p>${"a".repeat(64 * 1024)}</p>`,
      }),
    });
    h.view.show(0);
    await settle();
    const src = h.container.querySelector<HTMLIFrameElement>('.scroll-page[data-page="0"] iframe')!.src;
    h.view.show(20);
    await settle();
    expect(revoked).toContain(src);
    h.view.destroy();
  });

  it("sandboxes the pages exactly as the other views do", async () => {
    const h = make(5);
    h.view.show(0);
    await settle();
    const frame = h.container.querySelector("iframe")!;
    expect(String(frame.sandbox)).toBe("allow-same-origin");
    expect(frame.tabIndex).toBe(-1);
    h.view.destroy();
  });

  it("reports the page under the middle of the window as the reader scrolls, and the last page at the bottom", async () => {
    const h = make(10);
    await settle();
    h.view.show(0);
    await settle();
    const host = h.container.querySelector<HTMLElement>(".scroll-view")!;
    // 幅 600 で、ページ 0 は高さ 1800 (3 の倍数は倍長)、ページ 1 は 900。窓 800 の真ん中が 1800 を越える所
    host.scrollTop = 1500;
    host.dispatchEvent(new Event("scroll"));
    await settle();
    expect(h.view.page).toBe(1);
    host.scrollTop = 0;
    host.dispatchEvent(new Event("scroll"));
    await settle();
    expect(h.view.page).toBe(0);
    h.view.destroy();
  });

  it("steps by nine tenths of a window and says when there is nowhere to go", async () => {
    const h = make(3);
    await settle();
    h.view.show(0);
    await settle();
    const host = h.container.querySelector<HTMLElement>(".scroll-view")!;
    Object.defineProperty(host, "scrollHeight", { value: 5000, configurable: true });
    // jsdom は scrollTop をそのまま持つ (範囲に収めない) ので、動いたかは位置の差で見る
    expect(h.view.step(1)).toBe(true);
    expect(host.scrollTop).toBeCloseTo(720);
    expect(h.view.step(-1)).toBe(true);
    expect(host.scrollTop).toBeCloseTo(0);
    h.view.destroy();
  });

  it("zooms the width, keeps the line the reader is on, and tells the screen", async () => {
    const h = make(10);
    await settle();
    h.view.show(0);
    await settle();
    const host = h.container.querySelector<HTMLElement>(".scroll-view")!;
    host.scrollTop = 1000;
    host.dispatchEvent(new Event("scroll"));
    await settle();
    const track = h.container.querySelector<HTMLElement>(".scroll-track")!;
    h.view.zoomAction("in");
    expect(h.view.zoomLevel).toBeCloseTo(1.25);
    expect(track.style.width).toBe("750px");
    expect(h.zooms).toEqual([1.25]);
    // 窓の真ん中の線 (1000 + 400) の下の点が、同じ割合 (1.25 倍) で下へ動く
    expect(host.scrollTop).toBeCloseTo(1400 * 1.25 - 400);
    h.view.zoomAction("reset");
    expect(h.view.zoomLevel).toBe(1);
    expect(track.style.width).toBe("600px");
    h.view.setZoom(99, 0);
    expect(h.view.zoomLevel).toBe(4);
    h.view.destroy();
  });

  it("builds the pages again when the settings change, at the same place", async () => {
    const h = make(10);
    await settle();
    h.view.show(2);
    await settle();
    const before = Array.from(h.container.querySelectorAll("iframe"));
    h.view.reconfigure({ settings: { ...settings, theme: "dark" } });
    await settle();
    const after = Array.from(h.container.querySelectorAll("iframe"));
    expect(after.length).toBeGreaterThan(0);
    expect(after.some((frame) => before.includes(frame))).toBe(false);
    expect(h.view.page).toBe(2);
    h.view.destroy();
  });

  it("scrolls and drags as the wheel and pointer ask", async () => {
    const h = make(10);
    await settle();
    h.view.show(0);
    await settle();
    const host = h.container.querySelector<HTMLElement>(".scroll-view")!;
    expect(h.view.wheel(new WheelEvent("wheel", { deltaY: 120 }))).toBe(true);
    expect(host.scrollTop).toBe(120);
    h.view.beginPan(100, 100);
    h.view.movePan(100, 60);
    expect(host.scrollTop).toBe(160);
    h.view.endPan();
    h.view.movePan(100, 0);
    expect(host.scrollTop).toBe(160);
    // Ctrl+ホイールは拡大
    h.view.wheel(new WheelEvent("wheel", { deltaY: -400, ctrlKey: true, clientX: 300 }));
    expect(h.view.zoomLevel).toBeCloseTo(2);
    h.view.destroy();
  });

  it("writes the sideways position again when the engine drops it after a zoom", async () => {
    const h = make(10);
    await settle();
    h.view.show(0);
    await settle();
    const host = h.container.querySelector<HTMLElement>(".scroll-view")!;
    let left = 0;
    let drops = 1;
    Object.defineProperty(host, "scrollLeft", {
      configurable: true,
      get: () => left,
      set: (value: number) => {
        // 最初の 1 回は、古い幅で切り詰められたように 0 のまま
        left = drops-- > 0 ? 0 : value;
      },
    });
    h.view.wheel(new WheelEvent("wheel", { deltaY: -400, ctrlKey: true, clientX: 300 }));
    expect(left).toBe(0);
    flushFrames();
    expect(left).toBeCloseTo(300);
    h.view.destroy();
  });
});
