// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { NoteLink } from "./footnotes";
import type { PageLink } from "./links";
import { routePageClick, type PageClickDeps } from "./pageClick";

const note = { href: "n.xhtml#1", rect: new DOMRect(), target: null } as NoteLink;
const link: PageLink = { kind: "book", href: "ch2.xhtml" };

function deps(over: Partial<{ note: NoteLink | null; image: string | null; link: PageLink | null; marked: boolean }> = {}) {
  const calls = { onOpenNote: vi.fn(), onOpenImage: vi.fn(), onOpenLink: vi.fn(), onClickText: vi.fn(() => over.marked ?? false) };
  const d: PageClickDeps = {
    noteAt: () => over.note ?? null,
    imageAt: () => over.image ?? null,
    linkAt: () => over.link ?? null,
    ...calls,
  };
  return { d, ...calls };
}

describe("routePageClick", () => {
  it("opens a note first, then a picture, then a link", () => {
    const all = deps({ note, image: "x.png", link });
    expect(routePageClick(1, 2, all.d)).toBe(true);
    expect(all.onOpenNote).toHaveBeenCalledWith(note);
    expect(all.onOpenImage).not.toHaveBeenCalled();
    const pic = deps({ image: "x.png", link });
    routePageClick(1, 2, pic.d);
    expect(pic.onOpenImage).toHaveBeenCalledWith("x.png");
    expect(pic.onOpenLink).not.toHaveBeenCalled();
    const only = deps({ link });
    routePageClick(1, 2, only.d);
    expect(only.onOpenLink).toHaveBeenCalledWith(link);
  });

  it("opens the marker menu instead of a marked note or link", () => {
    const n = deps({ note, marked: true });
    routePageClick(1, 2, n.d);
    expect(n.onClickText).toHaveBeenCalledWith(1, 2, undefined, note);
    expect(n.onOpenNote).not.toHaveBeenCalled();
    const l = deps({ link, marked: true });
    routePageClick(1, 2, l.d);
    expect(l.onClickText).toHaveBeenCalledWith(1, 2, link);
    expect(l.onOpenLink).not.toHaveBeenCalled();
  });

  it("does not follow a link at the end of a drag, and reports whether anything was handled", () => {
    const l = deps({ link });
    expect(routePageClick(1, 2, l.d, true)).toBe(false);
    expect(l.onOpenLink).not.toHaveBeenCalled();
    expect(deps().d && routePageClick(1, 2, deps({ marked: true }).d)).toBe(true);
  });
});
