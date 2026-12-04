// 本ごとの設定 (縦書き・横書きの選択、見開きのずれ) の読み書き。
import { beforeEach, describe, expect, it, vi } from "vitest";

const rust = vi.hoisted(() => ({
  read: vi.fn(),
  writingMode: vi.fn(),
  spreadShift: vi.fn(),
  fixedView: vi.fn(),
  order: [] as string[],
}));
vi.mock("./api", () => ({
  getBookSettings: rust.read,
  setBookWritingMode: rust.writingMode,
  setBookSpreadShift: rust.spreadShift,
  setBookFixedView: rust.fixedView,
  getSettings: () => Promise.resolve({}),
  saveSettings: () => Promise.resolve(),
}));

import { loadBookSettings, rememberFixedSpreadShift, rememberFixedView, rememberWritingMode } from "./bookSettings";
import { resetSettingsForTests, settleSettings, setSettingsFailureHandler } from "./settingsFile";

beforeEach(() => {
  resetSettingsForTests();
  rust.order.length = 0;
  rust.read.mockReset();
  rust.writingMode.mockReset().mockImplementation(async (book: string, mode: unknown) => {
    rust.order.push(`mode ${book} ${mode}`);
  });
  rust.spreadShift.mockReset().mockImplementation(async (book: string, shifted: unknown) => {
    rust.order.push(`shift ${book} ${shifted}`);
  });
  rust.fixedView.mockReset().mockImplementation(async (book: string, view: unknown) => {
    rust.order.push(`view ${book} ${view}`);
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("loadBookSettings", () => {
  it("returns what is remembered for the book", async () => {
    rust.read.mockResolvedValue({ writingMode: "horizontal", spreadShift: true, fixedView: "width" });
    expect(await loadBookSettings("v1:a")).toEqual({ writingMode: "horizontal", spreadShift: true, fixedView: "width" });
    expect(rust.read).toHaveBeenCalledWith("v1:a");
  });

  it("opens the book as it is when what is remembered cannot be read or makes no sense", async () => {
    rust.read.mockRejectedValue(new Error("gone"));
    expect(await loadBookSettings("v1:a")).toEqual({ writingMode: null, spreadShift: false, fixedView: null });
    rust.read.mockResolvedValue({ writingMode: "diagonal", spreadShift: "yes", fixedView: "zoom" });
    expect(await loadBookSettings("v1:a")).toEqual({ writingMode: null, spreadShift: false, fixedView: null });
  });
});

describe("remembering", () => {
  it("writes the choices in the order they were made", async () => {
    rememberWritingMode("v1:a", "vertical");
    rememberFixedSpreadShift("v1:a", true);
    rememberWritingMode("v1:a", null);
    rememberFixedView("v1:a", "width");
    rememberFixedView("v1:a", "fit");
    await settleSettings();
    // 窓に収める表示は、覚えている値を消す (null)
    expect(rust.order).toEqual([
      "mode v1:a vertical",
      "shift v1:a true",
      "mode v1:a null",
      "view v1:a width",
      "view v1:a null",
    ]);
  });

  it("tells the reader when a book's settings are full, once", async () => {
    const failed = vi.fn();
    setSettingsFailureHandler(failed);
    rust.writingMode.mockRejectedValue({ code: "bookSettingsFull" });
    rememberWritingMode("v1:a", "vertical");
    rememberWritingMode("v1:b", "vertical");
    await settleSettings();
    expect(failed).toHaveBeenCalledTimes(1);
    expect(failed).toHaveBeenCalledWith({ code: "bookSettingsFull" });
  });
});
