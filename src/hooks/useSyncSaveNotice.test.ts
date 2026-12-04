// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "../testing/render";
import type { ReaderError } from "../i18n/errors";
const { listen } = vi.hoisted(() => ({ listen: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen }));
const { useSyncSaveNotice } = await import("./useSyncSaveNotice");
afterEach(() => { cleanup(); listen.mockReset(); });
it("reports background sync failures once, and rearms after success", async () => {
  let deliver!: (event: { payload: ReaderError | null }) => void;
  const stop = vi.fn();
  listen.mockImplementation(async (_, callback) => { deliver = callback; return stop; });
  const failed = vi.fn();
  renderHook(() => useSyncSaveNotice(failed));
  await Promise.resolve();
  const error = { code: "syncNotWritable" };
  deliver({ payload: error });
  deliver({ payload: error });
  expect(failed).toHaveBeenCalledTimes(1);
  deliver({ payload: null });
  deliver({ payload: error });
  expect(failed).toHaveBeenCalledTimes(2);
  cleanup();
  expect(stop).toHaveBeenCalledTimes(1);
});
