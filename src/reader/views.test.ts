// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseStoredSettings } from "../hooks/useTheme";
import type { ReflowLayout } from "./types";
import {
  buildFixedView,
  buildReflowView,
  cleanupIframe,
  createChapterIframe,
  destroyView,
  hoverTargetAt,
  imageSourceAt,
  measureFixedBlock,
  paneSide,
  type ViewContext,
} from "./views";
import { setBody } from "../testing/dom";

describe("paneSide", () => {
  it("is single for a page shown alone", () => {
    expect(paneSide(0, 1, "ltr")).toBe("single");
    expect(paneSide(0, 1, "rtl")).toBe("single");
  });

  it("puts the first page of a spread on the side the book is read from", () => {
    expect([paneSide(0, 2, "ltr"), paneSide(1, 2, "ltr")]).toEqual(["left", "right"]);
    expect([paneSide(0, 2, "rtl"), paneSide(1, 2, "rtl")]).toEqual(["right", "left"]);
  });
});

const settings = parseStoredSettings(null);
const chapter = { id: "c1", href: "text/ch1.xhtml", content: "<html><body><p>本文</p></body></html>" };

let blobs: string[];
let revoked: string[];
beforeEach(() => {
  blobs = [];
  revoked = [];
  // jsdom には blob URL が無い
  URL.createObjectURL = vi.fn(() => {
    const url = `blob:test/${blobs.length}`;
    blobs.push(url);
    return url;
  });
  URL.revokeObjectURL = vi.fn((url: string) => {
    revoked.push(url);
  });
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("createChapterIframe", () => {
  it("sandboxes the chapter so that the book's scripts cannot run or reach the app", () => {
    const iframe = createChapterIframe(chapter, settings, "horizontal");
    // このトークンだけ。allow-scripts を足すと、本の <script> が親の IPC に届く
    expect(String(iframe.sandbox)).toBe("allow-same-origin");
    expect(iframe.dataset.chapterHref).toBe("text/ch1.xhtml");
    expect(iframe.src).toBe(blobs[0]);
  });

  it("keeps the keyboard focus out of the chapter, so Enter on a link inside cannot move the document", () => {
    // Tab で中のリンクに移って Enter を押すと、iframe が自分で移動する (#id でその文書の位置が変わる)。
    // リンクの行き先は親が決めるので (links.ts)、フォーカスは文書に入れない
    expect(createChapterIframe(chapter, settings, "horizontal").tabIndex).toBe(-1);
    expect(createChapterIframe(chapter, settings, "vertical").tabIndex).toBe(-1);
  });

  it("lets go of the chapter's document when the frame goes", () => {
    const iframe = createChapterIframe(chapter, settings, "vertical", { onLoad: () => {} });
    document.body.append(iframe);
    cleanupIframe(iframe);
    expect(iframe.isConnected).toBe(false);
    expect(iframe.onload).toBeNull();
    expect(revoked).toEqual([blobs[0]]);
  });

  it("clears images and body content inside the frame before detaching", () => {
    const iframe = document.createElement("iframe");
    iframe.onload = () => {};
    document.body.append(iframe);
    const doc = iframe.contentDocument!;
    setBody(doc, `<img src="book-resource://localhost/t/a.png" srcset="a.png 2x"><p>text</p>`);
    const img = doc.querySelector("img")!;
    cleanupIframe(iframe);
    expect(iframe.isConnected).toBe(false);
    expect(iframe.onload).toBeNull();
    expect(img.hasAttribute("src")).toBe(false);
    expect(img.hasAttribute("srcset")).toBe(false);
    expect(doc.body.childNodes.length).toBe(0);
  });
});

describe("imageSourceAt", () => {
  function frame(body: string, left = 0) {
    const iframe = document.createElement("iframe");
    document.body.append(iframe);
    const doc = iframe.contentDocument!;
    setBody(doc, body);
    iframe.getBoundingClientRect = () => new DOMRect(left, 0, 400, 600);
    return { iframe, doc };
  }

  it("opens a picture the reader put on the page, when it is big enough to be worth it", () => {
    const { iframe, doc } = frame(`<img src="book-resource://localhost/t/a.png"><img src="data:image/png;base64,AA">`);
    const [big, small] = [...doc.images];
    big.getBoundingClientRect = () => new DOMRect(0, 0, 300, 400);
    small.getBoundingClientRect = () => new DOMRect(0, 0, 20, 20);
    let hit: Element = big;
    const asked: number[][] = [];
    doc.elementFromPoint = (x, y) => {
      asked.push([x, y]);
      return hit;
    };
    expect(imageSourceAt([iframe], 50, 60)).toBe("book-resource://localhost/t/a.png");
    expect(asked).toEqual([[50, 60]]);
    hit = small;
    expect(imageSourceAt([iframe], 50, 60)).toBeNull();
  });

  it("does not open a picture the book points at elsewhere, or what is not a picture", () => {
    const { iframe, doc } = frame(`<img src="https://tracker.example/a.png"><p>本文</p>`);
    const [img] = [...doc.images];
    img.getBoundingClientRect = () => new DOMRect(0, 0, 300, 400);
    doc.elementFromPoint = () => img;
    expect(imageSourceAt([iframe], 10, 10)).toBeNull();
    doc.elementFromPoint = () => doc.querySelector("p");
    expect(imageSourceAt([iframe], 10, 10)).toBeNull();
    // どの枠の上でもない
    expect(imageSourceAt([iframe], 900, 10)).toBeNull();
  });

  it("reads the picture of an svg image, in the pane under the point", () => {
    const left = frame("<p>左</p>", 0);
    const right = frame(`<svg><image href="blob:book/1" width="300" height="400"/></svg>`, 400);
    const image = right.doc.querySelector("image")!;
    image.getBoundingClientRect = () => new DOMRect(0, 0, 300, 400);
    right.doc.elementFromPoint = () => image;
    expect(imageSourceAt([left.iframe, right.iframe], 450, 10)).toBe("blob:book/1");
  });

  it("resolves hover targets (note, image, link) with a single elementFromPoint call", () => {
    const { iframe, doc } = frame(
      `<a id="note" epub:type="noteref" href="#n1">1</a>` +
        `<a id="imglink" href="ch2.xhtml"><img id="pic" src="book-resource://localhost/t/a.png"/></a>` +
        `<a id="link" href="ch2.xhtml">次章</a>` +
        `<p id="plain">本文</p>`
    );
    const pic = doc.getElementById("pic")!;
    pic.getBoundingClientRect = () => new DOMRect(0, 0, 300, 400);
    let currentHit: Element | null = null;
    const hitSpy = vi.fn(() => currentHit);
    doc.elementFromPoint = hitSpy;
    const opts = { allowImage: true, chapterHrefOf: () => "text/ch1.xhtml" };

    currentHit = doc.getElementById("note");
    expect(hoverTargetAt([iframe], 20, 20, opts)).toBe("note");
    expect(hitSpy).toHaveBeenCalledTimes(1);

    // リンクの中の大きな画像は画像が優先、固定ページ (allowImage: false) ではリンクになる
    currentHit = pic;
    expect(hoverTargetAt([iframe], 20, 20, opts)).toBe("image");
    expect(hitSpy).toHaveBeenCalledTimes(2);
    expect(hoverTargetAt([iframe], 20, 20, { ...opts, allowImage: false })).toBe("link");
    expect(hitSpy).toHaveBeenCalledTimes(3);

    currentHit = doc.getElementById("link");
    expect(hoverTargetAt([iframe], 20, 20, opts)).toBe("link");
    expect(hitSpy).toHaveBeenCalledTimes(4);

    currentHit = doc.getElementById("plain");
    expect(hoverTargetAt([iframe], 20, 20, opts)).toBeNull();
    expect(hitSpy).toHaveBeenCalledTimes(5);
  });
});

describe("buildReflowView", () => {
  function layout(textPanes: 1 | 2): ReflowLayout {
    const container = document.createElement("div");
    document.body.append(container);
    return {
      container,
      containerWidth: 1000,
      containerHeight: 700,
      spreadActive: textPanes === 2,
      textPanes,
      textPaneWidth: textPanes === 2 ? 480 : 700,
      layoutKey: "layout",
      viewKey: "view",
    };
  }

  const context = (pageDirection: "ltr" | "rtl"): ViewContext => ({
    settings,
    writingMode: "vertical",
    forceWritingMode: false,
    pageDirection,
    fixedView: "fit",
    language: "ja",
    spine: [],
    chapterViewport: () => ({ width: 1000, height: 1400 }),
    onViewReady: () => {},
  });

  it("puts a chapter in two panes for a spread, the first on the right for a book read right to left", () => {
    const spread = layout(2);
    const view = buildReflowView(chapter, 3, spread, context("rtl"));
    expect(view).toMatchObject({ kind: "reflow", chapterIndex: 3, paneCount: 2, ready: false });
    expect(view.iframes).toHaveLength(2);
    expect(view.row.style.flexDirection).toBe("row-reverse");
    expect(view.row.style.visibility).toBe("hidden");
    expect(spread.container.contains(view.row)).toBe(true);
    for (const iframe of view.iframes) expect(iframe.parentElement!.style.width).toBe("480px");

    destroyView(view);
    expect(view.discarded).toBe(true);
    expect(view.row.isConnected).toBe(false);
    expect(revoked.sort()).toEqual(blobs.slice(0, 2).sort());
  });

  it.each([0, 1])("waits for both panes when pane %i loads first", async (first) => {
    vi.useFakeTimers();
    const ctx = { ...context("ltr"), onViewReady: vi.fn() };
    const view = buildReflowView(chapter, 0, layout(2), ctx);
    view.onReady = vi.fn();
    try {
      view.iframes[first].dispatchEvent(new Event("load"));
      await vi.advanceTimersByTimeAsync(100);
      expect(view.ready).toBe(false);
      expect(view.onReady).not.toHaveBeenCalled();

      view.iframes[1 - first].dispatchEvent(new Event("load"));
      await vi.advanceTimersByTimeAsync(100);
      expect(view.ready).toBe(true);
      expect(view.onReady).toHaveBeenCalledOnce();
      expect(ctx.onViewReady).toHaveBeenCalledOnce();
    } finally {
      destroyView(view);
      vi.useRealTimers();
    }
  });

  it("puts a chapter of one picture alone across the whole width", () => {
    const pictures = { ...chapter, content: `<html><body><img src="book-resource://localhost/t/a.png"/></body></html>` };
    const spread = layout(2);
    const view = buildReflowView(pictures, 0, spread, context("ltr"));
    expect(view.iframes).toHaveLength(1);
    expect(view.iframes[0].parentElement!.style.width).toBe("1000px");
    expect(view.row.style.flexDirection).toBe("row");
  });
});

describe("buildFixedView", () => {
  const container = () => {
    const el = document.createElement("div");
    document.body.append(el);
    return el;
  };
  const layout = (spreadActive: boolean): ReflowLayout => ({
    container: container(),
    containerWidth: 1000,
    containerHeight: 700,
    spreadActive,
    textPanes: 1,
    textPaneWidth: 700,
    layoutKey: "layout",
    viewKey: "view",
  });
  const page = { id: "p", href: "p.xhtml", content: "<html><body><p>x</p></body></html>" };
  const context = (fixedView: "fit" | "width"): ViewContext => ({
    settings,
    writingMode: "horizontal",
    forceWritingMode: false,
    pageDirection: "rtl",
    fixedView,
    language: "ja",
    spine: [],
    chapterViewport: () => ({ width: 500, height: 1500 }),
    onViewReady: () => {},
  });
  const paneOf = (view: ReturnType<typeof buildFixedView>) => view.row.querySelector<HTMLElement>("[data-fixed-pane]")!;

  it("fits a page into the window, both ways, unless it is told to fit the width", () => {
    const fit = buildFixedView(page, undefined, 0, layout(false), context("fit"));
    // 窓の高さ 700 に収める: 500x1500 は 233x700
    // 画面のピクセルに合わせて整数にし、余りも整数にするので、最大で数 px 小さくなる
    const fitHeightPx = parseFloat(paneOf(fit).style.height);
    expect(fitHeightPx).toBeLessThanOrEqual(700);
    expect(fitHeightPx).toBeGreaterThanOrEqual(692);
    expect(Number.isInteger(fitHeightPx)).toBe(true);
    expect(Number.isInteger(parseFloat(paneOf(fit).style.width))).toBe(true);
    expect(parseFloat(paneOf(fit).style.width)).toBeGreaterThanOrEqual(230);
    destroyView(fit);

    const width = buildFixedView(page, undefined, 0, layout(false), context("width"));
    // 窓の幅 1000 に合わせる: 高さは 3000 で、窓からはみ出す
    expect(paneOf(width).style.width).toBe("1000px");
    expect(paneOf(width).style.height).toBe("3000px");
    destroyView(width);
  });

  it("measures the block it laid out, whatever transform is on the row", () => {
    const view = buildFixedView(page, undefined, 0, layout(false), context("fit"));
    const pane = paneOf(view);
    // jsdom は組まないので、offset の箱は決める
    for (const [key, value] of Object.entries({ offsetLeft: 383, offsetTop: 0, offsetWidth: 233, offsetHeight: 700 })) {
      Object.defineProperty(pane, key, { value, configurable: true });
    }
    expect(measureFixedBlock(view.row)).toEqual({ left: 383, top: 0, width: 233, height: 700 });
    expect(measureFixedBlock(document.createElement("div"))).toBeNull();
    destroyView(view);
  });

  it("gives both spread pages identical physical-pixel-aligned widths and seam under fractional DPR", () => {
    const prevDpr = window.devicePixelRatio;
    Object.defineProperty(window, "devicePixelRatio", { value: 1.5, configurable: true });
    try {
      const oddSpreadLayout: ReflowLayout = {
        ...layout(true),
        containerWidth: 1707, // 2560 / 1.5 の丸め幅
        containerHeight: 960,
      };
      const ctx: ViewContext = {
        ...context("fit"),
        chapterViewport: () => ({ width: 1178, height: 1667 }),
      };
      const view = buildFixedView(page, page, 1, oddSpreadLayout, ctx);
      const spread = view.row.firstElementChild as HTMLElement;
      const [leftCell, rightCell] = Array.from(spread.children) as HTMLElement[];
      const leftWidth = parseFloat(leftCell.style.flexBasis);
      // 1707 / 2 = 853.5 → 1.5x で物理ピクセル整数になる 852px (1278 物理px) にそろえる
      expect(leftWidth).toBe(852);
      expect(rightCell.style.flexGrow).toBe("1");
      const panes = Array.from(view.row.querySelectorAll<HTMLElement>("[data-fixed-pane]"));
      expect(panes).toHaveLength(2);
      expect(panes[0].style.width).toBe(panes[1].style.width);
      expect(panes[0].style.height).toBe(panes[1].style.height);
      const paneWidth = parseFloat(panes[0].style.width);
      expect(paneWidth % 2).toBe(0);
      destroyView(view);
    } finally {
      Object.defineProperty(window, "devicePixelRatio", { value: prevDpr, configurable: true });
    }
  });

  it("aligns the spread seam to a whole physical pixel at 110% DPR (1002 CSS px)", () => {
    const prevDpr = window.devicePixelRatio;
    Object.defineProperty(window, "devicePixelRatio", { value: 1.1, configurable: true });
    try {
      const spreadLayout: ReflowLayout = {
        ...layout(true),
        containerWidth: 1002,
        containerHeight: 700,
      };
      const ctx: ViewContext = {
        ...context("fit"),
        chapterViewport: () => ({ width: 1178, height: 1667 }),
      };
      const view = buildFixedView(page, page, 1, spreadLayout, ctx);
      const spread = view.row.firstElementChild as HTMLElement;
      const [leftCell, rightCell] = Array.from(spread.children) as HTMLElement[];
      const leftWidth = parseFloat(leftCell.style.flexBasis);
      expect(leftWidth * 1.1).toBeCloseTo(551, 3);
      expect(rightCell.style.flexGrow).toBe("1");
      const panes = Array.from(view.row.querySelectorAll<HTMLElement>("[data-fixed-pane]"));
      expect(panes).toHaveLength(2);
      expect(panes[0].style.width).toBe(panes[1].style.width);
      expect(panes[0].style.height).toBe(panes[1].style.height);
      expect(Number.isInteger(parseFloat(panes[0].style.width))).toBe(true);
      destroyView(view);
    } finally {
      Object.defineProperty(window, "devicePixelRatio", { value: prevDpr, configurable: true });
    }
  });
});
