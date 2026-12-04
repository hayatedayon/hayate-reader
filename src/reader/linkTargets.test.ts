// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { linkText, pageLinkTargets } from "./linkTargets";
import { resolveLink } from "./links";
import type { NoteLink } from "./footnotes";

/** jsdom には配置が無いので、リンクの箱と、点の下の要素を作り物にする */
function fakeIframe(
  html: string,
  boxes: Record<string, [left: number, top: number, width: number, height: number][]>,
  at: { left: number; top: number } = { left: 0, top: 0 }
) {
  const doc = new DOMParser().parseFromString(`<html><body>${html}</body></html>`, "text/html");
  for (const [id, rects] of Object.entries(boxes)) {
    const el = doc.getElementById(id)!;
    el.getClientRects = () => rects.map(([l, t, w, h]) => new DOMRect(l, t, w, h)) as unknown as DOMRectList;
  }
  // 点が箱の中にある最初のリンクを返す (重なりは考えない)
  doc.elementFromPoint = (x, y) => {
    for (const [id, rects] of Object.entries(boxes)) {
      if (rects.some(([l, t, w, h]) => x >= l && x < l + w && y >= t && y < t + h)) return doc.getElementById(id);
    }
    return null;
  };
  const iframe = { contentDocument: doc, clientWidth: 400, clientHeight: 600, dataset: { chapterHref: "text/ch1.xhtml" } };
  (iframe as unknown as HTMLIFrameElement).getBoundingClientRect = () => new DOMRect(at.left, at.top, 400, 600);
  return iframe as unknown as HTMLIFrameElement;
}

const deps = (iframes: HTMLIFrameElement[]) => ({
  noteAt: (x: number, y: number): NoteLink | null => {
    const hit = iframes
      .flatMap((f) => Array.from(f.contentDocument!.querySelectorAll("a.note")))
      .find((a) => (a as Element).getClientRects().length > 0 && a.getAttribute("data-hit") === `${Math.round(x)},${Math.round(y)}`);
    return hit ? ({ href: "n.xhtml#n1", rect: new DOMRect(), target: null } as NoteLink) : null;
  },
  linkAt: (x: number, y: number) => {
    for (const f of iframes) {
      const box = f.getBoundingClientRect();
      const el = f.contentDocument!.elementFromPoint(x - box.left, y - box.top)?.closest("a[href]");
      if (el) return resolveLink("text/ch1.xhtml", el.getAttribute("href") ?? "");
    }
    return null;
  },
});

describe("pageLinkTargets", () => {
  it("lists the links in document order, with kinds and the text to read aloud", () => {
    const iframe = fakeIframe(
      `<a id="a" href="ch2.xhtml#x">Chapter 2</a><a id="b" href="https://example.com/">Site</a><a id="c" href="mailto:a@b.c"><img alt="Mail us"></a>`,
      { a: [[10, 10, 50, 20]], b: [[10, 40, 50, 20]], c: [[10, 70, 50, 20]] }
    );
    const targets = pageLinkTargets([iframe], (f) => f.dataset.chapterHref ?? null, deps([iframe]));
    expect(targets.map((t) => [t.kind, t.text])).toEqual([
      ["book", "Chapter 2"],
      ["outside", "Site"],
      ["outside", "Mail us"],
    ]);
    expect(targets[1].address).toBe("https://example.com/");
    expect(targets[0].point).toEqual({ x: 35, y: 20 });
  });

  it("skips links that are not on the page, have no box, or cannot be pressed", () => {
    const iframe = fakeIframe(
      `<a id="a" href="ch2.xhtml">on the next page</a><a id="b" href="ch3.xhtml">hidden</a><a id="c" href="ch4.xhtml">in view</a><a id="d" href="">empty</a>`,
      { a: [[500, 10, 50, 20]], b: [], c: [[10, 10, 50, 20]], d: [[10, 100, 50, 20]] }
    );
    const targets = pageLinkTargets([iframe], (f) => f.dataset.chapterHref ?? null, deps([iframe]));
    expect(targets.map((t) => t.text)).toEqual(["in view"]);
  });

  it("uses the part of a link that is in view, in window coordinates, and every line of it", () => {
    const iframe = fakeIframe(`<a id="a" href="ch2.xhtml">long link</a>`, { a: [[-20, 10, 60, 20], [10, 40, 60, 20]] }, { left: 100, top: 50 });
    const [target] = pageLinkTargets([iframe], (f) => f.dataset.chapterHref ?? null, deps([iframe]));
    expect(target.rects.map((r) => [r.left, r.top, r.width, r.height])).toEqual([
      [100, 60, 40, 20],
      [110, 90, 60, 20],
    ]);
    expect(target.point).toEqual({ x: 120, y: 70 });
  });

  it("goes through the panes in the given (reading) order", () => {
    const first = fakeIframe(`<a id="a" href="ch2.xhtml">right page</a>`, { a: [[10, 10, 50, 20]] }, { left: 400, top: 0 });
    const second = fakeIframe(`<a id="a" href="ch3.xhtml">left page</a>`, { a: [[10, 10, 50, 20]] }, { left: 0, top: 0 });
    const targets = pageLinkTargets([first, second], (f) => f.dataset.chapterHref ?? null, deps([first, second]));
    expect(targets.map((t) => t.text)).toEqual(["right page", "left page"]);
  });

  it("does not touch the book's own markup", () => {
    const iframe = fakeIframe(`<a id="a" href="ch2.xhtml" tabindex="3">x</a>`, { a: [[10, 10, 50, 20]] });
    const before = iframe.contentDocument!.body.innerHTML;
    pageLinkTargets([iframe], (f) => f.dataset.chapterHref ?? null, deps([iframe]));
    expect(iframe.contentDocument!.body.innerHTML).toBe(before);
  });
});

describe("linkText", () => {
  it("takes the text, then the picture's alt, then the label", () => {
    const doc = new DOMParser().parseFromString(
      `<a id="t" href="#">  two\n  words </a><a id="i" href="#"><img alt="pic"></a><a id="l" href="#" aria-label="named"></a>`,
      "text/html"
    );
    expect(linkText(doc.getElementById("t")!)).toBe("two words");
    expect(linkText(doc.getElementById("i")!)).toBe("pic");
    expect(linkText(doc.getElementById("l")!)).toBe("named");
  });

  it("cuts a long text", () => {
    const doc = new DOMParser().parseFromString(`<a id="t" href="#">${"あ".repeat(100)}</a>`, "text/html");
    expect([...linkText(doc.getElementById("t")!)]).toHaveLength(61);
  });
});

describe("pageLinkTargets with note marks", () => {
  it("marks what the click would treat as a note", () => {
    const iframe = fakeIframe(
      `<a id="a" href="ch2.xhtml">see</a><a id="b" href="notes.xhtml#n1">1</a>`,
      { a: [[10, 10, 50, 20]], b: [[10, 40, 10, 20]] }
    );
    const { linkAt } = deps([iframe]);
    const noteAt = (_x: number, y: number) => (y > 30 ? ({ href: "notes.xhtml#n1", rect: new DOMRect(), target: null } as NoteLink) : null);
    const targets = pageLinkTargets([iframe], (f) => f.dataset.chapterHref ?? null, { noteAt, linkAt });
    expect(targets.map((t) => [t.kind, t.text])).toEqual([
      ["book", "see"],
      ["note", "1"],
    ]);
  });
});
