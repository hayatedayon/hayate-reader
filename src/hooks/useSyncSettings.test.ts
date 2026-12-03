// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SyncStatus } from "../api";
import { act, cleanup, renderHook } from "../testing/render";

const api = {
  getSyncSettings: vi.fn<() => Promise<SyncStatus>>(),
  chooseSyncFolder: vi.fn<(title: string) => Promise<SyncStatus | null>>(),
  stopSync: vi.fn<() => Promise<SyncStatus>>(),
};
vi.mock("../api", () => ({
  getSyncSettings: () => api.getSyncSettings(),
  chooseSyncFolder: (title: string) => api.chooseSyncFolder(title),
  stopSync: () => api.stopSync(),
}));

const { useSyncSettings } = await import("./useSyncSettings");

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  api.getSyncSettings.mockResolvedValue({ folder: "/sync" });
});

afterEach(cleanup);

describe("useSyncSettings", () => {
  it("reads the folder each time the panel opens, since Hayate Library may have changed it", async () => {
    const { result } = renderHook(() => useSyncSettings(true, "同期のフォルダ"));
    await act(async () => {});
    expect(result.current.folder).toBe("/sync");
    cleanup();
    renderHook(() => useSyncSettings(false, "同期のフォルダ"));
    await act(async () => {});
    expect(api.getSyncSettings).toHaveBeenCalledTimes(1);
  });

  it("chooses a folder in a dialog it titles, and keeps the folder when the dialog is cancelled", async () => {
    const { result } = renderHook(() => useSyncSettings(true, "同期のフォルダ"));
    await act(async () => {});
    api.chooseSyncFolder.mockResolvedValueOnce({ folder: "/other" }).mockResolvedValueOnce(null);
    await act(() => result.current.choose());
    expect(api.chooseSyncFolder).toHaveBeenCalledWith("同期のフォルダ");
    expect(result.current.folder).toBe("/other");
    await act(() => result.current.choose());
    expect(result.current.folder).toBe("/other");
    expect(result.current.busy).toBe(false);
  });

  it("stops syncing, and says why when a folder cannot be used", async () => {
    const { result } = renderHook(() => useSyncSettings(true, "同期のフォルダ"));
    await act(async () => {});
    api.chooseSyncFolder.mockRejectedValue({ code: "syncFolderUnusable", detail: "read-only" });
    await act(() => result.current.choose());
    expect(result.current.error).toEqual({ code: "syncFolderUnusable", detail: "read-only" });
    expect(result.current.folder).toBe("/sync");

    api.stopSync.mockResolvedValue({ folder: "" });
    await act(() => result.current.stop());
    expect(result.current.folder).toBe("");
    expect(result.current.error).toBeNull();
  });
});
