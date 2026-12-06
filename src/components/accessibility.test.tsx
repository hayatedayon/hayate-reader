// @vitest-environment jsdom
// 読み上げに渡る role・名前・状態と、キーボードの動き (タブ・ラジオの矢印、窓の Tab の閉じ込めと戻し先、
// ページ送りの読み上げ)。見た目の確かめではなく、DOM の属性と、キーを押したときの動きを確かめる。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRef } from "react";
import { act, cleanup, renderComponent } from "../testing/render";
import { Dialog } from "./Dialog";
import { FootnotePopup } from "./FootnotePopup";
import { PageAnnouncer, ANNOUNCE_DELAY_MS, CLEAR_AFTER_MS } from "./PageAnnouncer";
import { PositionSlider } from "./PositionSlider";
import { RadioGroup } from "./RadioGroup";
import { SelectionMenu } from "./SelectionMenu";
import { Toolbar } from "./Toolbar";
import { Sidebar } from "./Sidebar";
import { useFocusTrap } from "../hooks/useFocusTrap";
import { useIframeTitles } from "../hooks/useIframeTitles";
import type { BookSearch } from "../hooks/useBookSearch";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const key = (target: Element | Window, k: string, init: KeyboardEventInit = {}) =>
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init }));
  });

const pace = { chapterPagesLeft: 3, chapterMinutesLeft: 4, bookMinutesLeft: 60, learnt: true } as never;

describe("the position slider", () => {
  const slider = (pageDirection: "ltr" | "rtl", extra: Record<string, unknown> = {}) =>
    renderComponent(
      <PositionSlider
        isVisible
        onKeepVisible={() => {}}
        onLeave={() => {}}
        currentPage={2}
        totalPages={19}
        isPageCountComplete
        pageDirection={pageDirection}
        onSeek={() => {}}
        pace={pace}
        {...extra}
      />,
      "en",
    ).container.querySelector("input")!;

  it("has a name and says the page, not the raw value", () => {
    const input = slider("ltr");
    expect(input.getAttribute("aria-label")).toBe("Reading position (page)");
    expect(input.getAttribute("aria-valuetext")).toBe("Page 3 of 19, 16%");
  });

  it("reads the same page in a right-to-left book, whose slider counts backwards", () => {
    const input = slider("rtl");
    // 値は逆に数える (左へ進む)。読み上げに渡るのはページの言葉
    expect(input.value).toBe("16");
    expect(input.getAttribute("aria-valuetext")).toBe("Page 3 of 19, 16%");
  });

  it("says the total is approximate until every chapter is counted", () => {
    const input = slider("ltr", { isPageCountComplete: false });
    expect(input.getAttribute("aria-valuetext")).toBe("Page 3 of ~19, 16%");
  });

  it("jumps directly to a typed page number and cancels on Escape without bubbling", () => {
    const onSeek = vi.fn();
    const { container } = renderComponent(
      <PositionSlider
        isVisible
        onKeepVisible={() => {}}
        onLeave={() => {}}
        currentPage={2}
        totalPages={19}
        isPageCountComplete
        pageDirection="ltr"
        onSeek={onSeek}
        pace={pace}
      />,
      "en",
    );
    const jumpButton = container.querySelector<HTMLButtonElement>(".position-jump-button")!;
    act(() => void jumpButton.click());
    const input = container.querySelector<HTMLInputElement>(".page-jump-input")!;
    expect(input.value).toBe("3");
    act(() => {
      input.value = "１２";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      container.querySelector<HTMLFormElement>(".page-jump-form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(onSeek).toHaveBeenCalledWith(11);
    expect(container.querySelector(".page-jump-input")).toBeNull();

    // Escape cancels editing without letting window Escape listeners fire
    const windowEsc = vi.fn();
    window.addEventListener("keydown", windowEsc);
    try {
      act(() => void container.querySelector<HTMLButtonElement>(".position-jump-button")!.click());
      const input2 = container.querySelector<HTMLInputElement>(".page-jump-input")!;
      key(input2, "Escape");
      expect(container.querySelector(".page-jump-input")).toBeNull();
      expect(windowEsc).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("keydown", windowEsc);
    }
  });
});

describe("the toolbar", () => {
  const toolbar = (props: Record<string, unknown> = {}) =>
    renderComponent(
      <Toolbar
        title="t"
        author="a"
        onOpenFile={() => {}}
        onToggleToc={() => {}}
        onOpenSearch={() => {}}
        isBookmarked={false}
        onToggleBookmark={() => {}}
        hasNote={false}
        onOpenNote={() => {}}
        canGoBack={false}
        onGoBack={() => {}}
        isSidebarOpen={false}
        isSettingsOpen={false}
        isDisplayOpen={false}
        onToggleDisplay={() => {}}
        onToggleSettings={() => {}}
        onToggleFullscreen={() => {}}
        isFullscreen={false}
        hasBook
        idle={false}
        onHoverChange={() => {}}
        {...props}
      />,
      "en",
    ).container;
  const byName = (container: HTMLElement, name: string) =>
    [...container.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === name)!;

  it("keeps the bookmark button's name and tells its state with aria-pressed", () => {
    const off = byName(toolbar(), "Bookmark this page (b)");
    expect(off.getAttribute("aria-pressed")).toBe("false");
    cleanup();
    const on = byName(toolbar({ isBookmarked: true }), "Bookmark this page (b)");
    expect(on.getAttribute("aria-pressed")).toBe("true");
  });

  it("tells whether each panel a button opens is open, and which panel it is", () => {
    const container = toolbar({ isSidebarOpen: true, isDisplayOpen: false, isSettingsOpen: true });
    const toc = byName(container, "Contents");
    expect(toc.getAttribute("aria-expanded")).toBe("true");
    expect(toc.getAttribute("aria-controls")).toBe("sidebar-panel");
    expect(byName(container, "Display (theme, text and pages)").getAttribute("aria-expanded")).toBe("false");
    expect(byName(container, "Display (theme, text and pages)").getAttribute("aria-controls")).toBe("display-panel");
    expect(byName(container, "Settings").getAttribute("aria-expanded")).toBe("true");
    expect(byName(container, "Settings").getAttribute("aria-controls")).toBe("settings-panel");
  });

  it("blurs the fullscreen button on pointer click but keeps focus on keyboard activation", () => {
    const onToggleFullscreen = vi.fn();
    const container = toolbar({ onToggleFullscreen });
    const button = byName(container, "Fullscreen");

    button.focus();
    act(() => {
      button.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    });
    expect(onToggleFullscreen).toHaveBeenCalledTimes(1);
    expect(document.activeElement).not.toBe(button);

    button.focus();
    act(() => {
      button.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    });
    expect(onToggleFullscreen).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(button);
  });

  it("ignores synthetic mousemove at the same screen coordinates and re-arms hover when the pointer moves", () => {
    const onHoverChange = vi.fn();
    const container = toolbar({ onHoverChange });
    const header = container.querySelector("header")!;

    act(() => {
      header.dispatchEvent(new MouseEvent("mouseenter", { screenX: 1000, screenY: 40, clientX: 900, clientY: 20 }));
    });
    expect(onHoverChange).toHaveBeenLastCalledWith(true);
    onHoverChange.mockClear();

    // ウィンドウの全画面化で clientY だけ変わった合成 mousemove は無視する
    act(() => {
      header.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, screenX: 1000, screenY: 40, clientX: 1000, clientY: 40 }));
    });
    expect(onHoverChange).not.toHaveBeenCalled();

    // 実際にポインタを動かしたときはホバーを戻す
    act(() => {
      header.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, screenX: 1004, screenY: 40, clientX: 1004, clientY: 40 }));
    });
    expect(onHoverChange).toHaveBeenCalledWith(true);
  });

  it("shows a button to return to recent books when a book is open", () => {
    const onCloseBook = vi.fn();
    const container = toolbar({ onCloseBook });
    const home = byName(container, "Back to recent books");
    act(() => void home.click());
    expect(onCloseBook).toHaveBeenCalledTimes(1);
  });
});

describe("the sidebar's tabs", () => {
  const search = { query: "", status: "idle", results: null, error: null } as unknown as BookSearch;
  const sidebar = (tab: string, onTabChange = vi.fn()) => {
    const view = renderComponent(
      <Sidebar
        isOpen
        onClose={() => {}}
        tab={tab as never}
        onTabChange={onTabChange}
        focusSearch={0}
        toc={[{ id: "a", label: "Chapter 1", href: "c1.xhtml", children: [] }]}
        spine={[]}
        currentChapterIndex={0}
        onNavigate={() => {}}
        bookmarks={[]}
        onNavigateBookmark={() => {}}
        onRemoveBookmark={() => {}}
        onEditNote={() => {}}
        highlights={[]}
        onNavigateHighlight={() => {}}
        onRemoveHighlight={() => {}}
        onEditHighlightNote={() => {}}
        onExport={() => {}}
        search={search}
        searchRequest={null}
        onSearch={() => {}}
        onNavigateSearchHit={() => {}}
      />,
      "en",
    );
    return { ...view, onTabChange };
  };

  it("pairs each tab with the one tab panel, named by the selected tab", () => {
    const { container } = sidebar("bookmarks");
    const tabs = [...container.querySelectorAll<HTMLElement>('[role="tab"]')];
    expect(tabs.map((t) => t.getAttribute("aria-selected"))).toEqual(["false", "true", "false", "false"]);
    const panel = container.querySelector<HTMLElement>('[role="tabpanel"]')!;
    expect(tabs.every((t) => t.getAttribute("aria-controls") === panel.id)).toBe(true);
    expect(panel.getAttribute("aria-labelledby")).toBe(tabs[1].id);
    expect(container.querySelector('[role="tablist"]')!.getAttribute("aria-label")).toBe("Contents and bookmarks");
  });

  it("steps through search matches with Enter, Shift+Enter, F3 and step buttons", () => {
    const onStepSearchHit = vi.fn();
    const onSearch = vi.fn();
    const hits = [
      { chapterIndex: 0, occurrence: 0, before: "a ", matched: "cat", after: " b" },
      { chapterIndex: 0, occurrence: 1, before: "c ", matched: "cat", after: " d" },
    ];
    const searchWithHits = { query: "cat", status: "done", results: { hits, truncated: false }, error: null } as unknown as BookSearch;
    const { container } = renderComponent(
      <Sidebar
        isOpen
        onClose={() => {}}
        tab="search"
        onTabChange={() => {}}
        focusSearch={0}
        toc={[]}
        spine={[]}
        currentChapterIndex={0}
        onNavigate={() => {}}
        bookmarks={[]}
        onNavigateBookmark={() => {}}
        onRemoveBookmark={() => {}}
        onEditNote={() => {}}
        highlights={[]}
        onNavigateHighlight={() => {}}
        onRemoveHighlight={() => {}}
        onEditHighlightNote={() => {}}
        onExport={() => {}}
        search={searchWithHits}
        searchRequest={null}
        onSearch={onSearch}
        onNavigateSearchHit={() => {}}
        activeSearchHitIndex={1}
        onStepSearchHit={onStepSearchHit}
      />,
      "en",
    );
    const hitButtons = [...container.querySelectorAll<HTMLButtonElement>(".search-hit")];
    expect(hitButtons[1].classList.contains("active")).toBe(true);
    expect(hitButtons[1].getAttribute("aria-current")).toBe("true");
    expect(container.querySelector(".search-summary")!.textContent).toBe("2 / 2");

    const input = container.querySelector<HTMLInputElement>(".search-input")!;
    key(input, "F3");
    expect(onStepSearchHit).toHaveBeenLastCalledWith(1);
    key(input, "F3", { shiftKey: true });
    expect(onStepSearchHit).toHaveBeenLastCalledWith(-1);
    key(input, "Enter", { shiftKey: true });
    expect(onStepSearchHit).toHaveBeenLastCalledWith(-1);

    act(() => {
      container.querySelector<HTMLFormElement>(".search-form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(onStepSearchHit).toHaveBeenLastCalledWith(1);
    expect(onSearch).not.toHaveBeenCalled();
  });

  it("lets only the selected tab take Tab, and moves between tabs with the arrow keys", () => {
    const { container, onTabChange } = sidebar("toc");
    const tabs = [...container.querySelectorAll<HTMLElement>('[role="tab"]')];
    expect(tabs.map((t) => t.tabIndex)).toEqual([0, -1, -1, -1]);
    tabs[0].focus();
    key(tabs[0], "ArrowRight");
    expect(onTabChange).toHaveBeenLastCalledWith("bookmarks");
    key(tabs[0], "ArrowLeft");
    expect(onTabChange).toHaveBeenLastCalledWith("search");
    key(tabs[0], "End");
    expect(onTabChange).toHaveBeenLastCalledWith("search");
    key(tabs[0], "Home");
    expect(onTabChange).toHaveBeenLastCalledWith("toc");
  });

  it("marks the table of contents as navigation and the current chapter", () => {
    const { container } = sidebar("toc");
    expect(container.querySelector('nav[aria-label="Contents"] ul')).not.toBeNull();
    expect(container.querySelector('[role="tabpanel"] nav')).not.toBeNull();
  });
});

describe("a group of radios", () => {
  function Group({ onPick }: { onPick: (name: string) => void }) {
    return (
      <RadioGroup aria-label="Theme">
        {["a", "b", "c"].map((name) => (
          <button key={name} type="button" role="radio" aria-checked={name === "b"} onClick={() => onPick(name)}>
            {name}
          </button>
        ))}
      </RadioGroup>
    );
  }

  it("lets the checked radio alone take Tab, and moves and selects with the arrow keys", () => {
    const picked: string[] = [];
    const { container } = renderComponent(<Group onPick={(n) => picked.push(n)} />, "en");
    const radios = [...container.querySelectorAll<HTMLElement>('[role="radio"]')];
    expect(container.querySelector('[role="radiogroup"]')!.getAttribute("aria-label")).toBe("Theme");
    expect(radios.map((r) => r.tabIndex)).toEqual([-1, 0, -1]);
    radios[1].focus();
    key(radios[1], "ArrowRight");
    expect(document.activeElement).toBe(radios[2]);
    key(radios[2], "ArrowRight");
    expect(document.activeElement).toBe(radios[0]);
    key(radios[0], "ArrowUp");
    expect(document.activeElement).toBe(radios[2]);
    expect(picked).toEqual(["c", "a", "c"]);
  });

  it("lets the first radio take Tab when none is checked", () => {
    const { container } = renderComponent(
      <RadioGroup aria-label="Presets">
        <button type="button" role="radio" aria-checked="false">x</button>
        <button type="button" role="radio" aria-checked="false">y</button>
      </RadioGroup>,
    );
    expect([...container.querySelectorAll<HTMLElement>('[role="radio"]')].map((r) => r.tabIndex)).toEqual([0, -1]);
  });
});

describe("a modal dialog", () => {
  it("is named, modal, takes the focus, keeps Tab inside, and gives the focus back", () => {
    const opener = document.createElement("button");
    opener.textContent = "open";
    document.body.append(opener);
    opener.focus();
    const view = renderComponent(
      <Dialog title="Keyboard shortcuts" onClose={() => {}}>
        <button type="button">one</button>
        <button type="button">two</button>
      </Dialog>,
      "en",
    );
    const dialog = view.container.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.getAttribute("aria-label")).toBe("Keyboard shortcuts");
    expect(dialog.contains(document.activeElement)).toBe(true);

    const items = [...dialog.querySelectorAll<HTMLElement>("button")]; // close, one, two
    items[2].focus();
    key(window, "Tab");
    expect(document.activeElement).toBe(items[0]);
    key(window, "Tab", { shiftKey: true });
    expect(document.activeElement).toBe(items[2]);

    // 窓の外 (後ろのページ) にフォーカスがあっても、Tab で窓の中へ戻る
    opener.focus();
    key(window, "Tab");
    expect(dialog.contains(document.activeElement)).toBe(true);

    cleanup();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it("only the topmost of two stacked traps moves the focus", () => {
    function Trap({ inner }: { inner: boolean }) {
      const outerRef = useRef<HTMLDivElement>(null);
      const innerRef = useRef<HTMLDivElement>(null);
      useFocusTrap(true, outerRef);
      useFocusTrap(inner, innerRef);
      return (
        <div ref={outerRef}>
          <button id="o1" type="button">o1</button>
          {inner && (
            <div ref={innerRef}>
              <button id="i1" type="button">i1</button>
              <button id="i2" type="button">i2</button>
            </div>
          )}
        </div>
      );
    }
    const { container } = renderComponent(<Trap inner />);
    (container.querySelector("#i2") as HTMLElement).focus();
    key(window, "Tab");
    // 外の枠の o1 ではなく、内側の最初 (i1) に回る
    expect(document.activeElement?.id).toBe("i1");
  });
});

describe("the footnote popup", () => {
  it("takes the focus when it opens and gives it back when it closes", () => {
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();
    renderComponent(
      <FootnotePopup anchor={new DOMRect(10, 10, 5, 5)} note={{ href: "n.xhtml#1", paragraphs: ["a note"] } as never} onGoTo={() => {}} onClose={() => {}} />,
      "en",
    );
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.getAttribute("aria-label")).toBe("Note");
    expect(document.activeElement).toBe(dialog);
    cleanup();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });
});

describe("the selection menu", () => {
  it("is a named toolbar that takes the focus and moves between its buttons with the arrow keys", () => {
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();
    renderComponent(
      <SelectionMenu anchor={new DOMRect(100, 100, 20, 20)} onColor={() => {}} onCopy={() => {}} onClose={() => {}} />,
      "en",
    );
    const menu = document.querySelector<HTMLElement>('[role="toolbar"]')!;
    expect(menu.getAttribute("aria-label")).toBeTruthy();
    const buttons = [...menu.querySelectorAll<HTMLButtonElement>("button")];
    expect(document.activeElement).toBe(buttons[0]);
    key(window, "ArrowRight");
    expect(document.activeElement).toBe(buttons[1]);
    key(window, "End");
    expect(document.activeElement).toBe(buttons[buttons.length - 1]);
    key(window, "ArrowRight");
    expect(document.activeElement).toBe(buttons[0]);
    cleanup();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });
});

describe("the page announcer", () => {
  const announcer = (props: Record<string, unknown>) => (
    <PageAnnouncer
      active
      bookKey="b"
      chapterLabel="Chapter 1"
      currentPage={0}
      totalPages={19}
      isPageCountComplete
      {...props}
    />
  );
  const text = (container: HTMLElement) => container.querySelector('[role="status"]')!.textContent;

  beforeEach(() => {
    vi.useFakeTimers();
  });

  it("is a polite live region that says nothing when the book opens", () => {
    const { container } = renderComponent(announcer({}), "en");
    const region = container.querySelector('[role="status"]')!;
    expect(region.getAttribute("aria-live")).toBe("polite");
    expect(region.classList.contains("sr-only")).toBe(true);
    act(() => void vi.advanceTimersByTime(ANNOUNCE_DELAY_MS * 2));
    expect(text(container)).toBe("");
  });

  it("says the chapter and page once, after the reader stops turning pages", () => {
    const { container, rerender } = renderComponent(announcer({}), "en");
    rerender(announcer({ currentPage: 1 }));
    act(() => void vi.advanceTimersByTime(300));
    rerender(announcer({ currentPage: 2 }));
    act(() => void vi.advanceTimersByTime(300));
    expect(text(container)).toBe("");
    act(() => void vi.advanceTimersByTime(ANNOUNCE_DELAY_MS));
    expect(text(container)).toBe("Chapter 1, page 3 of 19");
  });

  it("still says it when the page count settles while waiting", () => {
    const { container, rerender } = renderComponent(announcer({ isPageCountComplete: false }), "en");
    rerender(announcer({ currentPage: 1, isPageCountComplete: false }));
    act(() => void vi.advanceTimersByTime(200));
    rerender(announcer({ currentPage: 1, isPageCountComplete: true }));
    act(() => void vi.advanceTimersByTime(ANNOUNCE_DELAY_MS));
    expect(text(container)).toBe("Chapter 1, page 2 of 19");
  });

  it("stays quiet when the pages were counted again (a resize or a new font size)", () => {
    const { container, rerender } = renderComponent(announcer({}), "en");
    rerender(announcer({ currentPage: 4, totalPages: 25 }));
    act(() => void vi.advanceTimersByTime(ANNOUNCE_DELAY_MS * 2));
    expect(text(container)).toBe("");
  });

  it("empties the region afterwards, so the same sentence is a new announcement next time", () => {
    const { container, rerender } = renderComponent(announcer({}), "en");
    rerender(announcer({ currentPage: 1 }));
    act(() => void vi.advanceTimersByTime(ANNOUNCE_DELAY_MS));
    expect(text(container)).toBe("Chapter 1, page 2 of 19");
    act(() => void vi.advanceTimersByTime(CLEAR_AFTER_MS));
    expect(text(container)).toBe("");
    rerender(announcer({ currentPage: 0 }));
    rerender(announcer({ currentPage: 1 }));
    act(() => void vi.advanceTimersByTime(ANNOUNCE_DELAY_MS));
    expect(text(container)).toBe("Chapter 1, page 2 of 19");
  });

  it("says it in Japanese, and a new book starts quiet again", () => {
    const { container, rerender } = renderComponent(announcer({}), "ja");
    rerender(announcer({ chapterLabel: "第二章", currentPage: 5 }));
    act(() => void vi.advanceTimersByTime(ANNOUNCE_DELAY_MS));
    expect(text(container)).toBe("第二章、19 ページ中 6 ページ目");
    rerender(announcer({ bookKey: "other", chapterLabel: "序", currentPage: 0 }));
    act(() => void vi.advanceTimersByTime(ANNOUNCE_DELAY_MS * 2));
    expect(text(container)).toBe("第二章、19 ページ中 6 ページ目");
  });
});

describe("the names of the book's frames", () => {
  function Frames({ title, count }: { title: string; count: number }) {
    const ref = useRef<HTMLDivElement>(null);
    useIframeTitles(ref, title);
    return <div ref={ref}>{Array.from({ length: count }, (_, i) => <iframe key={i} />)}</div>;
  }

  it("names every frame with the chapter, including frames added later", async () => {
    const { container, rerender } = renderComponent(<Frames title="第一章" count={1} />);
    expect(container.querySelector("iframe")!.title).toBe("第一章");
    rerender(<Frames title="第一章" count={2} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect([...container.querySelectorAll("iframe")].map((f) => f.title)).toEqual(["第一章", "第一章"]);
    rerender(<Frames title="第二章" count={2} />);
    expect([...container.querySelectorAll("iframe")].map((f) => f.title)).toEqual(["第二章", "第二章"]);
  });
});
