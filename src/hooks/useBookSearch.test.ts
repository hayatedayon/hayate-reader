// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SearchEvent } from "../reader/search";
import { act, cleanup, renderHook } from "../testing/render";

type MockChannel = { onmessage?: (event: SearchEvent) => void };

vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {
    onmessage?: (event: SearchEvent) => void;
  },
}));

const searchBook = vi.fn<(path: string, query: string, onEvent: MockChannel) => Promise<void>>();
vi.mock("../api", () => ({
  searchBook: (path: string, query: string, onEvent: MockChannel) => searchBook(path, query, onEvent),
}));

const { useBookSearch } = await import("./useBookSearch");

beforeEach(() => {
  searchBook.mockReset();
  searchBook.mockImplementation(async (_path, query, onEvent) => {
    onEvent.onmessage?.({
      kind: "hits",
      hits: [
        { chapterIndex: 0, occurrence: 0, before: "", matched: query, after: "" },
        { chapterIndex: 0, occurrence: 1, before: "", matched: query, after: "" },
      ],
    });
    onEvent.onmessage?.({ kind: "done", truncated: false });
  });
});

afterEach(cleanup);

describe("useBookSearch", () => {
  it("assigns a fresh searchId on every search so returning to a previous query does not revive old selection", async () => {
    const { result } = renderHook(() => useBookSearch("/book.epub"));
    expect(result.current.searchId).toBe(0);

    await act(async () => {
      await result.current.search("alpha");
    });
    const firstAlphaId = result.current.searchId;
    expect(firstAlphaId).toBeGreaterThan(0);
    expect(result.current.query).toBe("alpha");

    await act(async () => {
      await result.current.search("beta");
    });
    expect(result.current.searchId).toBeGreaterThan(firstAlphaId);
    expect(result.current.query).toBe("beta");

    await act(async () => {
      await result.current.search("alpha");
    });
    expect(result.current.query).toBe("alpha");
    expect(result.current.searchId).toBeGreaterThan(firstAlphaId);
    expect(result.current.searchId).not.toBe(firstAlphaId);
  });

  it("resets searchId to 0 when the query is cleared", async () => {
    const { result } = renderHook(() => useBookSearch("/book.epub"));
    await act(async () => {
      await result.current.search("alpha");
    });
    expect(result.current.searchId).toBeGreaterThan(0);

    await act(async () => {
      await result.current.search("   ");
    });
    expect(result.current.searchId).toBe(0);
    expect(result.current.status).toBe("idle");
  });
});
