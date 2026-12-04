// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RecentBook } from "../api";
import { act, cleanup, renderComponent } from "../testing/render";
import { RecentBooks } from "./RecentBooks";

afterEach(cleanup);

const book = (over: Partial<RecentBook>): RecentBook => ({
  path: "/books/a.epub",
  title: "吾輩は猫である",
  author: "夏目漱石",
  authors: [],
  progress: 0.4,
  finished: false,
  lastReadAt: "2026-09-01T10:00:00Z",
  missing: false,
  ...over,
});

describe("RecentBooks", () => {
  it("shows nothing without books", () => {
    const { container } = renderComponent(<RecentBooks books={[]} onOpen={() => {}} onForget={() => {}} />);
    expect(container.innerHTML).toBe("");
  });

  it("lists how far each book was read, and opens and forgets one", () => {
    const onOpen = vi.fn();
    const onForget = vi.fn();
    const books = [
      book({}),
      book({ path: "/books/b.epub", title: "", finished: true, progress: 1 }),
      book({ path: "/gone/c.epub", title: "こころ", missing: true }),
    ];
    const { container } = renderComponent(<RecentBooks books={books} onOpen={onOpen} onForget={onForget} />);
    const items = [...container.querySelectorAll("li")];
    expect(items.map((item) => item.querySelector(".recent-progress")!.textContent)).toEqual([
      "40% まで",
      "読み終わりました",
      "ファイルが見つかりません",
    ]);
    // 題名の無い本はパスで
    expect(items[1].querySelector(".recent-book-title")!.textContent).toBe("/books/b.epub");
    expect((items[0].querySelector(".recent-bar-fill") as HTMLElement).style.width).toBe("40%");
    // 読み終えた本・見つからない本は、進み具合の線を描かず、高さだけを空けておく (行の高さをそろえる)
    expect(items[1].querySelector(".recent-bar-fill")).toBeNull();
    expect(items[1].querySelector(".recent-bar")!.classList.contains("placeholder")).toBe(true);
    expect(items[2].querySelector(".recent-bar-fill")).toBeNull();
    expect(items[2].querySelector(".recent-bar")!.classList.contains("placeholder")).toBe(true);

    const [first, , gone] = items.map((item) => item.querySelector<HTMLButtonElement>(".recent-link")!);
    act(() => first.click());
    expect(onOpen).toHaveBeenCalledWith("/books/a.epub");
    // 無くなった本は開けないが、一覧からは外せる
    expect(gone.disabled).toBe(true);
    act(() => items[2].querySelector<HTMLButtonElement>(".recent-forget")!.click());
    expect(onForget).toHaveBeenCalledWith("/gone/c.epub");
  });

  it("shows every author the shared file lists, with the role of a translator, and the first author for a record without a list", () => {
    const books = [
      book({
        path: "/books/t.epub",
        author: "フョードル・ドストエフスキー",
        authors: [
          { name: "フョードル・ドストエフスキー", role: "aut" },
          { name: "神西清", role: "trl" },
        ],
      }),
      book({}),
    ];
    const { container } = renderComponent(<RecentBooks books={books} onOpen={() => {}} onForget={() => {}} />);
    const authors = [...container.querySelectorAll(".recent-author")].map((e) => e.textContent);
    expect(authors).toEqual(["フョードル・ドストエフスキー, 神西清（訳）", "夏目漱石"]);
  });

  it("does not read anything from this device's storage", () => {
    localStorage.setItem(
      "hayate-reader-recent-authors",
      JSON.stringify([{ path: "/books/a.epub", authors: [{ name: "別の人", role: "" }] }])
    );
    try {
      const { container } = renderComponent(<RecentBooks books={[book({})]} onOpen={() => {}} onForget={() => {}} />);
      expect(container.querySelector(".recent-author")?.textContent).toBe("夏目漱石");
    } finally {
      localStorage.removeItem("hayate-reader-recent-authors");
    }
  });
});
