// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "../testing/render";

type Handler = () => void | Promise<void>;
const handlers = new Map<string, Handler>();
const stop = vi.fn();
vi.mock("@tauri-apps/api/event", () => ({
  listen: (name: string, handler: Handler) => {
    handlers.set(name, handler);
    return Promise.resolve(() => {
      handlers.delete(name);
      stop();
    });
  },
}));

const armCloseGuard = vi.fn<(armed: boolean) => Promise<void>>();
const finishClose = vi.fn<() => Promise<void>>();
vi.mock("../api", () => ({
  CLOSE_REQUESTED_EVENT: "close-requested",
  armCloseGuard: (armed: boolean) => armCloseGuard(armed),
  finishClose: () => finishClose(),
}));

const { useCloseFlush } = await import("./useCloseFlush");

/** リスナーの登録と、準備の知らせが済むまで待つ */
const ready = () => vi.waitFor(() => expect(armCloseGuard).toHaveBeenCalledWith(true));

beforeEach(() => {
  armCloseGuard.mockResolvedValue();
  finishClose.mockResolvedValue();
});

afterEach(() => {
  cleanup();
  handlers.clear();
  armCloseGuard.mockReset();
  finishClose.mockReset();
  stop.mockReset();
});

describe("useCloseFlush", () => {
  it("tells Rust it can listen only once it does, and stops when it goes", async () => {
    renderHook(() => useCloseFlush(async () => {}));
    await ready();
    expect(handlers.has("close-requested")).toBe(true);
    cleanup();
    expect(stop).toHaveBeenCalled();
    expect(armCloseGuard).toHaveBeenLastCalledWith(false);
  });

  it("saves what is held, waits for it, and only then lets the window close", async () => {
    const order: string[] = [];
    let finishSaving!: () => void;
    const flush = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishSaving = () => {
            order.push("saved");
            resolve();
          };
        })
    );
    finishClose.mockImplementation(async () => void order.push("close"));
    renderHook(() => useCloseFlush(flush));
    await ready();
    const asked = handlers.get("close-requested")!();
    await Promise.resolve();
    expect(flush).toHaveBeenCalledTimes(1);
    expect(finishClose).not.toHaveBeenCalled();
    finishSaving();
    await asked;
    expect(order).toEqual(["saved", "close"]);
  });

  it("lets the window close even when saving fails", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    renderHook(() => useCloseFlush(() => Promise.reject(new Error("disk full"))));
    await ready();
    await handlers.get("close-requested")!();
    expect(finishClose).toHaveBeenCalledTimes(1);
    expect(logged).toHaveBeenCalled();
  });

  it("uses the latest flush", async () => {
    const first = vi.fn(async () => {});
    const second = vi.fn(async () => {});
    let current = first;
    const { rerender } = renderHook(() => useCloseFlush(current));
    await ready();
    current = second;
    rerender();
    await handlers.get("close-requested")!();
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });
});
