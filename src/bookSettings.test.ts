// 本ごとの設定 (縦書き・横書きの選択、見開きのずれ) の読み書き。
import { beforeEach, describe, expect, it, vi } from "vitest";

const rust = vi.hoisted(() => ({
  read: vi.fn(),
  writingMode: vi.fn(),
  spreadShift: vi.fn(),
  fixedView: vi.fn(),
  reversePageDirection: vi.fn(),
  order: [] as string[],
}));
vi.mock("./api", () => ({
  getBookSettings: rust.read,
  setBookWritingMode: rust.writingMode,
  setBookSpreadShift: rust.spreadShift,
  setBookFixedView: rust.fixedView,
  setBookReversePageDirection: rust.reversePageDirection,
  getSettings: () => Promise.resolve({}),
  saveSettings: () => Promise.resolve(),
}));

import { loadBookSettings, rememberFixedSpreadShift, rememberFixedView, rememberReversePageDirection, rememberWritingMode } from "./bookSettings";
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
  rust.reversePageDirection.mockReset().mockImplementation(async (book: string, reversed: boolean) => {
    rust.order.push(`direction ${book} ${reversed}`);
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("loadBookSettings", () => {
  it("returns what is remembered for the book", async () => {
    rust.read.mockResolvedValue({ writingMode: "horizontal", spreadShift: true, fixedView: "width", reversePageDirection: true });
    expect(await loadBookSettings("v1:a")).toEqual({ writingMode: "horizontal", spreadShift: true, fixedView: "width", reversePageDirection: true });
    expect(rust.read).toHaveBeenCalledWith("v1:a");
  });

  it("opens the book as it is when what is remembered cannot be read or makes no sense", async () => {
    rust.read.mockRejectedValue(new Error("gone"));
    expect(await loadBookSettings("v1:a")).toEqual({ writingMode: null, spreadShift: false, fixedView: null, reversePageDirection: false });
    rust.read.mockResolvedValue({ writingMode: "diagonal", spreadShift: "yes", fixedView: "zoom" });
    expect(await loadBookSettings("v1:a")).toEqual({ writingMode: null, spreadShift: false, fixedView: null, reversePageDirection: false });
  });
});

describe("loadBookSettings after remembering", () => {
  it("reads only after the pending writes are done, so a book reopened at once gets the new value", async () => {
    let stored = "horizontal";
    let finish: () => void = () => {};
    rust.writingMode.mockImplementation(
      (book: string, mode: string) =>
        new Promise<void>((resolve) => {
          finish = () => {
            rust.order.push(`mode ${book} ${mode}`);
            stored = mode;
            resolve();
          };
        })
    );
    rust.read.mockImplementation(async () => {
      rust.order.push("read");
      return { writingMode: stored };
    });
    rememberWritingMode("v1:a", "vertical");
    const loading = loadBookSettings("v1:a");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(rust.read).not.toHaveBeenCalled();
    finish();
    expect((await loading).writingMode).toBe("vertical");
    expect(rust.order).toEqual(["mode v1:a vertical", "read"]);
  });
});

describe("remembering", () => {
  it("writes the choices in the order they were made", async () => {
    rememberWritingMode("v1:a", "vertical");
    rememberFixedSpreadShift("v1:a", true);
    rememberWritingMode("v1:a", null);
    rememberFixedView("v1:a", "width");
    rememberFixedView("v1:a", "fit");
    rememberReversePageDirection("v1:a", true);
    rememberReversePageDirection("v1:a", false);
    await settleSettings();
    // 窓に収める表示は、覚えている値を消す (null)
    expect(rust.order).toEqual([
      "mode v1:a vertical",
      "shift v1:a true",
      "mode v1:a null",
      "view v1:a width",
      "view v1:a null",
      "direction v1:a true",
      "direction v1:a false",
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
