// 設定のファイルへの、読み込みと、短くまとめた書き込み。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const rust = vi.hoisted(() => ({
  stored: {} as Record<string, unknown>,
  saves: [] as Record<string, unknown>[],
  /** 書き込みを終えさせる関数 (止めておきたいとき) */
  gate: null as Promise<void> | null,
  failWith: null as unknown,
  readFails: false,
}));
vi.mock("./api", () => ({
  getSettings: () => (rust.readFails ? Promise.reject(new Error("no")) : Promise.resolve(structuredClone(rust.stored))),
  saveSettings: async (changes: Record<string, unknown>) => {
    if (rust.gate) await rust.gate;
    if (rust.failWith) throw rust.failWith;
    rust.saves.push(structuredClone(changes));
  },
}));

import {
  SETTINGS_SAVE_DELAY_MS,
  flushSettings,
  loadSettings,
  resetSettingsForTests,
  savedSection,
  saveSection,
  setSettingsFailureHandler,
  settleSettings,
} from "./settingsFile";

beforeEach(() => {
  vi.useFakeTimers();
  resetSettingsForTests();
  rust.stored = {};
  rust.saves.length = 0;
  rust.gate = null;
  rust.failWith = null;
  rust.readFails = false;
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("loading", () => {
  it("reads the saved sections once, for the hooks to read synchronously", async () => {
    rust.stored = { language: "ja", display: { fontSize: 22 } };
    await loadSettings();
    expect(savedSection("language")).toBe("ja");
    expect(savedSection("display")).toEqual({ fontSize: 22 });
    expect(savedSection("pace")).toBeUndefined();
  });

  it("starts with nothing saved when the file cannot be read, and still saves", async () => {
    rust.readFails = true;
    await loadSettings();
    expect(savedSection("display")).toBeUndefined();
    saveSection("display", { fontSize: 20 });
    await settleSettings();
    expect(rust.saves).toEqual([{ display: { fontSize: 20 } }]);
  });
});

describe("saving", () => {
  it("writes the first change at once, together with the others made at the same moment", async () => {
    saveSection("display", { fontSize: 20 });
    saveSection("display", { fontSize: 21 });
    saveSection("language", "en");
    expect(rust.saves).toEqual([]);
    await vi.advanceTimersByTimeAsync(0);
    expect(rust.saves).toEqual([{ display: { fontSize: 21 }, language: "en" }]);
  });

  it("puts the changes that keep coming into one write per interval", async () => {
    saveSection("display", { fontSize: 20 });
    await vi.advanceTimersByTimeAsync(0);
    saveSection("display", { fontSize: 21 });
    await vi.advanceTimersByTimeAsync(10);
    saveSection("display", { fontSize: 22 });
    await vi.advanceTimersByTimeAsync(SETTINGS_SAVE_DELAY_MS - 11);
    expect(rust.saves).toEqual([{ display: { fontSize: 20 } }]);
    await vi.advanceTimersByTimeAsync(1);
    expect(rust.saves).toEqual([{ display: { fontSize: 20 } }, { display: { fontSize: 22 } }]);
  });

  it("writes at the first change again after a quiet interval", async () => {
    saveSection("display", { fontSize: 20 });
    await vi.advanceTimersByTimeAsync(SETTINGS_SAVE_DELAY_MS * 2);
    saveSection("display", { fontSize: 21 });
    await vi.advanceTimersByTimeAsync(0);
    expect(rust.saves).toHaveLength(2);
  });

  it("does not write more often than the interval while the changes keep coming", async () => {
    for (let i = 0; i < 100; i++) {
      saveSection("display", { fontSize: 12 + (i % 20) + (i > 50 ? 0.5 : 0) });
      await vi.advanceTimersByTimeAsync(10);
    }
    // 1 秒の間の 100 回の変更を、4〜5 回の書き込みにまとめる
    expect(rust.saves.length).toBeGreaterThanOrEqual(3);
    expect(rust.saves.length).toBeLessThanOrEqual(5);
  });

  it("does not write what is already saved", async () => {
    rust.stored = { display: { fontSize: 22 } };
    await loadSettings();
    saveSection("display", { fontSize: 22 });
    await settleSettings();
    expect(rust.saves).toEqual([]);
    saveSection("display", { fontSize: 23 });
    await settleSettings();
    saveSection("display", { fontSize: 23 });
    await settleSettings();
    expect(rust.saves).toEqual([{ display: { fontSize: 23 } }]);
  });

  it("writes at once when asked, and settle waits for the write to finish", async () => {
    let release!: () => void;
    rust.gate = new Promise<void>((resolve) => (release = resolve));
    saveSection("pace", { samples: 3 });
    flushSettings();
    let settled = false;
    const done = settleSettings().then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(1000);
    expect(settled).toBe(false);
    release();
    await done;
    expect(rust.saves).toEqual([{ pace: { samples: 3 } }]);
  });

  it("writes the old value again when it is restored while the change to the other value is still being written", async () => {
    // 続けて 2 回変えて (A→B→A)、B の書き込みが終わる前に A に戻したとき、戻した A が「保存済みと同じ」
    // として捨てられ、ファイルに B が残っていた (名前を付けた見た目の切り替えで起きた)
    rust.stored = { display: { fontSize: 18 } };
    await loadSettings();
    let release: () => void = () => {};
    rust.gate = new Promise<void>((resolve) => (release = resolve));
    saveSection("display", { fontSize: 22 });
    vi.advanceTimersByTime(0);
    await Promise.resolve();
    saveSection("display", { fontSize: 18 });
    release();
    rust.gate = null;
    await vi.advanceTimersByTimeAsync(SETTINGS_SAVE_DELAY_MS);
    await settleSettings();
    expect(rust.saves.at(-1)).toEqual({ display: { fontSize: 18 } });
  });

  it("writes one at a time, in the order of the changes", async () => {
    let release!: () => void;
    rust.gate = new Promise<void>((resolve) => (release = resolve));
    saveSection("display", { fontSize: 20 });
    flushSettings();
    saveSection("display", { fontSize: 21 });
    flushSettings();
    await vi.advanceTimersByTimeAsync(10);
    expect(rust.saves).toEqual([]);
    release();
    await settleSettings();
    expect(rust.saves.map((s) => (s.display as { fontSize: number }).fontSize)).toEqual([20, 21]);
  });

  it("reads back what has been changed but not written yet", () => {
    saveSection("language", "en");
    expect(savedSection("language")).toBe("en");
  });
});

describe("a write that fails", () => {
  it("is told once for the same reason, and again once a write has gone through", async () => {
    const failed = vi.fn();
    setSettingsFailureHandler(failed);
    rust.failWith = { code: "settingsNotWritable", detail: "denied" };
    saveSection("display", { fontSize: 20 });
    await settleSettings();
    saveSection("display", { fontSize: 21 });
    await settleSettings();
    expect(failed).toHaveBeenCalledTimes(1);
    expect(failed).toHaveBeenCalledWith({ code: "settingsNotWritable", detail: "denied" });

    rust.failWith = null;
    saveSection("display", { fontSize: 22 });
    await settleSettings();
    expect(rust.saves).toEqual([{ display: { fontSize: 22 } }]);

    rust.failWith = { code: "settingsNotWritable" };
    saveSection("display", { fontSize: 23 });
    await settleSettings();
    expect(failed).toHaveBeenCalledTimes(2);
  });

  it("is tried again at the next chance with the newest value", async () => {
    rust.failWith = { code: "settingsNotSaved" };
    saveSection("display", { fontSize: 20 });
    await settleSettings();
    expect(rust.saves).toEqual([]);
    rust.failWith = null;
    await settleSettings();
    expect(rust.saves).toEqual([{ display: { fontSize: 20 } }]);
  });

  it("is not a reason for the next write to be lost, and a new value replaces the old one", async () => {
    rust.failWith = { code: "settingsNotSaved" };
    saveSection("display", { fontSize: 20 });
    await settleSettings();
    rust.failWith = null;
    saveSection("display", { fontSize: 25 });
    await settleSettings();
    expect(rust.saves).toEqual([{ display: { fontSize: 25 } }]);
  });
});
