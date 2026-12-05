// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "../testing/render";
import { useFullscreen } from "./useFullscreen";

const native = vi.hoisted(() => ({
  isFullscreen: vi.fn<() => Promise<boolean>>(),
  setFullscreen: vi.fn<(fullscreen: boolean) => Promise<void>>(),
}));

vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => native,
}));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

it("ignores a poll that finishes after an explicit fullscreen change", async () => {
  const oldPoll = deferred<boolean>();
  native.isFullscreen.mockReturnValueOnce(oldPoll.promise).mockResolvedValue(false);
  native.setFullscreen.mockResolvedValue();
  const { result } = renderHook(useFullscreen);

  await act(async () => { await result.current.toggleFullscreen(); });
  expect(result.current.isFullscreen).toBe(true);
  await act(async () => { oldPoll.resolve(false); });
  expect(result.current.isFullscreen).toBe(true);
});

it("serializes repeated toggles and an explicit exit", async () => {
  const entering = deferred<void>();
  native.isFullscreen.mockResolvedValue(false);
  native.setFullscreen.mockReturnValueOnce(entering.promise).mockResolvedValue();
  const { result } = renderHook(useFullscreen);
  const first = result.current.toggleFullscreen();
  const second = result.current.toggleFullscreen();
  const exit = result.current.exitFullscreen();
  await vi.waitFor(() => expect(native.setFullscreen).toHaveBeenCalledExactlyOnceWith(true));

  await act(async () => {
    entering.resolve();
    await Promise.all([first, second, exit]);
  });
  expect(native.setFullscreen.mock.calls).toEqual([[true], [false], [false]]);
  expect(result.current.isFullscreen).toBe(false);
});
