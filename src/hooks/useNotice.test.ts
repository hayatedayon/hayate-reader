// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "../testing/render";
import type { ReaderNotice } from "./useNotice";
import { useNotice } from "./useNotice";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useNotice", () => {
  it("lets good news go by itself after a while", () => {
    const { result } = renderHook(() => useNotice());
    act(() => result.current.show({ kind: "copied" }));
    expect(result.current.notice).toEqual({ kind: "copied" });
    act(() => void vi.advanceTimersByTime(3999));
    expect(result.current.notice).not.toBeNull();
    act(() => void vi.advanceTimersByTime(1));
    expect(result.current.notice).toBeNull();
  });

  it("keeps a failure until it is dismissed", () => {
    const { result } = renderHook(() => useNotice());
    const error: ReaderNotice = { kind: "error", error: { code: "annotationsNotSaved" } };
    act(() => result.current.show(error));
    act(() => void vi.advanceTimersByTime(60_000));
    expect(result.current.notice).toEqual(error);
    act(() => result.current.dismiss());
    expect(result.current.notice).toBeNull();
  });

  it("replaces what is shown, and gives the new notice its own time", () => {
    const { result } = renderHook(() => useNotice());
    act(() => result.current.show({ kind: "copied" }));
    act(() => void vi.advanceTimersByTime(3000));
    act(() => result.current.show({ kind: "exported" }));
    act(() => void vi.advanceTimersByTime(3000));
    expect(result.current.notice).toEqual({ kind: "exported" });
    // よい知らせの後の失敗は、前の知らせの時間で消えない
    const error: ReaderNotice = { kind: "error", error: { code: "exportFailed" } };
    act(() => result.current.show(error));
    act(() => void vi.advanceTimersByTime(10_000));
    expect(result.current.notice).toEqual(error);
  });

  it("keeps the address of a link outside the book longer, so it can be read and copied", () => {
    const { result } = renderHook(() => useNotice());
    act(() => result.current.show({ kind: "externalLink", address: "https://example.com/" }));
    act(() => void vi.advanceTimersByTime(9999));
    expect(result.current.notice).toEqual({ kind: "externalLink", address: "https://example.com/" });
    act(() => void vi.advanceTimersByTime(1));
    expect(result.current.notice).toBeNull();
  });
});
