// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NoteLink } from "../reader/footnotes";
import type { PageLink } from "../reader/links";
import { act, cleanup, renderComponent } from "../testing/render";
import { Viewer } from "./Viewer";

afterEach(cleanup);

const bookLink: PageLink = { kind: "book", href: "text/ch2.xhtml#s1" };
const note = { href: "text/ch3.xhtml#n1", rect: new DOMRect(), target: null } as NoteLink;

function setup(over: { noteAt?: NoteLink | null; imageAt?: string | null; linkAt?: PageLink | null; hasMenu?: boolean; marked?: boolean } = {}) {
  const fns = {
    onPrev: vi.fn(),
    onNext: vi.fn(),
    onOpenNote: vi.fn(),
    onOpenImage: vi.fn(),
    onOpenLink: vi.fn(),
    onCloseMenu: vi.fn(),
    onSelectStart: vi.fn(() => false),
    onClickText: vi.fn<(x: number, y: number, link?: PageLink, note?: NoteLink) => boolean>(() => over.marked ?? false),
  };
  const noteAt = vi.fn(() => over.noteAt ?? null);
  const imageAt = vi.fn(() => over.imageAt ?? null);
  const linkAt = vi.fn(() => over.linkAt ?? null);
  const { container } = renderComponent(
    <Viewer
      isLoading={false}
      error={null}
      chapterError={null}
      onRetryChapter={() => {}}
      onDismissChapterError={() => {}}
      hasBook
      writingMode="vertical"
      pageDirection="rtl"
      onOpenFile={() => {}}
      onPrev={fns.onPrev}
      onNext={fns.onNext}
      imageAt={imageAt}
      onOpenImage={fns.onOpenImage}
      noteAt={noteAt}
      onOpenNote={fns.onOpenNote}
      linkAt={linkAt}
      onOpenLink={fns.onOpenLink}
      onSelectStart={fns.onSelectStart}
      onSelectMove={() => {}}
      onSelectEnd={() => {}}
      onClickText={fns.onClickText}
      hasMenu={over.hasMenu ?? false}
      onCloseMenu={fns.onCloseMenu}
      recentBooks={[]}
      onOpenRecent={() => {}}
      onForgetRecent={() => {}}
    />
  );
  const zone = container.querySelector<HTMLElement>(".nav-zone-left")!;
  const click = () => act(() => void zone.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 50, clientY: 50 })));
  return { ...fns, noteAt, imageAt, linkAt, zone, click, container };
}

describe("a click on the page", () => {
  it("follows a link instead of turning the page", () => {
    const t = setup({ linkAt: bookLink });
    t.click();
    expect(t.onOpenLink).toHaveBeenCalledWith(bookLink);
    expect(t.onNext).not.toHaveBeenCalled();
    expect(t.onPrev).not.toHaveBeenCalled();
  });

  it("hands a link outside the book to the same handler, which tells where it points", () => {
    const outside: PageLink = { kind: "outside", address: "https://example.com/" };
    const t = setup({ linkAt: outside });
    t.click();
    expect(t.onOpenLink).toHaveBeenCalledWith(outside);
  });

  it("turns the page when nothing is under the pointer", () => {
    const t = setup();
    t.click();
    // 右綴じの左の領域は次のページ
    expect(t.onNext).toHaveBeenCalledTimes(1);
    expect(t.onOpenLink).not.toHaveBeenCalled();
  });

  it("still shows a note, as before, and does not look for a link when it found a note", () => {
    const t = setup({ noteAt: note, linkAt: bookLink });
    t.click();
    expect(t.onOpenNote).toHaveBeenCalledWith(note);
    expect(t.onOpenLink).not.toHaveBeenCalled();
    expect(t.linkAt).not.toHaveBeenCalled();
    expect(t.onNext).not.toHaveBeenCalled();
  });

  it("opens a picture before a link around it, as before", () => {
    const t = setup({ imageAt: "book-resource://localhost/t/x.png", linkAt: bookLink });
    t.click();
    expect(t.onOpenImage).toHaveBeenCalled();
    expect(t.onOpenLink).not.toHaveBeenCalled();
  });

  it("closes an open menu without following the link under it", () => {
    const t = setup({ linkAt: bookLink, hasMenu: true });
    t.click();
    expect(t.onCloseMenu).toHaveBeenCalled();
    expect(t.onOpenLink).not.toHaveBeenCalled();
  });

  it("does not follow a link where a drag ended, whether or not it selected anything", () => {
    const t = setup({ linkAt: bookLink });
    act(() => void t.zone.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 50, clientY: 50 })));
    // 選べる文字が無い (onSelectStart が false) ドラッグ
    act(() => void window.dispatchEvent(new MouseEvent("mousemove", { clientX: 90, clientY: 90 })));
    act(() => void window.dispatchEvent(new MouseEvent("mouseup", { clientX: 90, clientY: 90 })));
    t.click();
    expect(t.onOpenLink).not.toHaveBeenCalled();
    // 次に押して離したクリックはたどる
    act(() => void t.zone.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 50, clientY: 50 })));
    act(() => void window.dispatchEvent(new MouseEvent("mouseup", { clientX: 50, clientY: 50 })));
    t.click();
    expect(t.onOpenLink).toHaveBeenCalledTimes(1);
  });

  it("does not follow a link at the end of a selecting drag", () => {
    const t = setup({ linkAt: bookLink });
    t.onSelectStart.mockReturnValue(true);
    act(() => void t.zone.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 50, clientY: 50 })));
    act(() => void window.dispatchEvent(new MouseEvent("mousemove", { clientX: 90, clientY: 90 })));
    act(() => void window.dispatchEvent(new MouseEvent("mouseup", { clientX: 90, clientY: 90 })));
    t.click();
    expect(t.onOpenLink).not.toHaveBeenCalled();
    expect(t.onNext).not.toHaveBeenCalled();
  });

  it("shows the pointer over a link, as over a note", () => {
    const t = setup({ linkAt: bookLink });
    act(() => void t.zone.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 50, clientY: 50 })));
    expect(t.zone.classList.contains("over-link")).toBe(true);
    expect(t.zone.classList.contains("over-note")).toBe(false);
  });

  it("coalesces rapid mousemove events per animation frame and skips hover while dragging", () => {
    const frames: FrameRequestCallback[] = [];
    const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => frames.push(cb));
    const caf = vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    try {
      const hoverAt = vi.fn((x: number) => (x >= 80 ? ("link" as const) : null));
      const { container } = renderComponent(
        <Viewer
          isLoading={false}
          error={null}
          chapterError={null}
          onRetryChapter={() => {}}
          onDismissChapterError={() => {}}
          hasBook
          writingMode="vertical"
          pageDirection="rtl"
          onOpenFile={() => {}}
          onPrev={() => {}}
          onNext={() => {}}
          imageAt={() => null}
          onOpenImage={() => {}}
          noteAt={() => null}
          onOpenNote={() => {}}
          linkAt={() => null}
          onOpenLink={() => {}}
          hoverAt={hoverAt}
          onSelectStart={() => false}
          onSelectMove={() => {}}
          onSelectEnd={() => {}}
          onClickText={() => false}
          hasMenu={false}
          onCloseMenu={() => {}}
          recentBooks={[]}
          onOpenRecent={() => {}}
          onForgetRecent={() => {}}
        />
      );
      const zone = container.querySelector<HTMLElement>(".nav-zone-left")!;
      // 1 フレーム内の連続 mousemove は先頭と末尾だけにまとめる
      act(() => {
        for (let x = 10; x <= 90; x += 10) {
          zone.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: x, clientY: 50 }));
        }
      });
      expect(hoverAt).toHaveBeenCalledTimes(1);
      expect(zone.classList.contains("over-link")).toBe(false);
      act(() => frames.splice(0).forEach((cb) => cb(0)));
      expect(hoverAt).toHaveBeenCalledTimes(2);
      expect(hoverAt).toHaveBeenLastCalledWith(90, 50);
      expect(zone.classList.contains("over-link")).toBe(true);

      // ドラッグ中はホバー判定を呼ばない
      hoverAt.mockClear();
      act(() => void zone.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 50, clientY: 50 })));
      act(() => void zone.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 60, clientY: 50 })));
      expect(hoverAt).not.toHaveBeenCalled();
      act(() => void window.dispatchEvent(new MouseEvent("mouseup", { clientX: 60, clientY: 50 })));
    } finally {
      raf.mockRestore();
      caf.mockRestore();
    }
  });

  it("opens the marker's menu instead of following a link whose text is marked", () => {
    const t = setup({ linkAt: bookLink, marked: true });
    t.click();
    // メニューへ、押した位置のリンクを渡す。リンクはその場ではたどらず、ページもめくらない
    expect(t.onClickText).toHaveBeenCalledWith(50, 50, bookLink);
    expect(t.onOpenLink).not.toHaveBeenCalled();
    expect(t.onNext).not.toHaveBeenCalled();
  });

  it("follows a link at once when its text is not marked, asking about a marker only once", () => {
    const t = setup({ linkAt: bookLink, marked: false });
    t.click();
    expect(t.onClickText).toHaveBeenCalledTimes(1);
    expect(t.onOpenLink).toHaveBeenCalledWith(bookLink);
  });

  it("opens a marker's menu without a link where there is no link", () => {
    const t = setup({ marked: true });
    t.click();
    expect(t.onClickText).toHaveBeenCalledWith(50, 50);
    expect(t.onOpenLink).not.toHaveBeenCalled();
    expect(t.onNext).not.toHaveBeenCalled();
  });

  it("opens the marker's menu, not the note, when a marker lies over a note's number", () => {
    // 直した試験: 以前は「注が先で、マーカーのメニューは開かない」を固定していた
    const t = setup({ noteAt: note, linkAt: bookLink, marked: true });
    t.click();
    // 押した位置の注 (リンクは渡さない。注と判定されたものは注として扱う) をメニューへ渡す
    expect(t.onClickText).toHaveBeenCalledWith(50, 50, undefined, note);
    expect(t.onOpenNote).not.toHaveBeenCalled();
    expect(t.onOpenLink).not.toHaveBeenCalled();
    expect(t.onNext).not.toHaveBeenCalled();
  });

  it("shows the note at once when nothing marks its number, asking about a marker only once", () => {
    const t = setup({ noteAt: note, marked: false });
    t.click();
    expect(t.onClickText).toHaveBeenCalledTimes(1);
    expect(t.onOpenNote).toHaveBeenCalledWith(note);
    expect(t.onNext).not.toHaveBeenCalled();
  });

  it("opens a picture before a marked link, and does not ask about a marker for a picture", () => {
    const b = setup({ imageAt: "book-resource://localhost/t/x.png", linkAt: bookLink, marked: true });
    b.click();
    expect(b.onOpenImage).toHaveBeenCalled();
    expect(b.onClickText).not.toHaveBeenCalled();
  });

  it("closes an open menu without opening the note under it", () => {
    const t = setup({ noteAt: note, marked: true, hasMenu: true });
    t.click();
    expect(t.onCloseMenu).toHaveBeenCalled();
    expect(t.onClickText).not.toHaveBeenCalled();
    expect(t.onOpenNote).not.toHaveBeenCalled();
  });
});
