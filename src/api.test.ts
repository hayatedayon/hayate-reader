// 画面と Rust のコマンドの取り決め。src/api.ts が呼ぶコマンドの名前と引数が、
// src-tauri/src/lib.rs に登録したコマンド (generate_handler!) とその引数に合うかを確かめる。
// どちらかだけを変えると、型チェックもビルドも通り、呼んだときに初めて失敗する。
import { describe, expect, it, vi } from "vitest";
// コマンドを登録している Rust のファイルを、文字として読む (Vite の ?raw)
import LIB_RS from "../src-tauri/src/lib.rs?raw";

const calls: { command: string; args: Record<string, unknown> }[] = [];
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (command: string, args: Record<string, unknown> = {}) => {
    calls.push({ command, args });
    return Promise.resolve(null);
  },
  Channel: class {},
}));

const api = await import("./api");

/** 登録したコマンドの名前 */
function registeredCommands(): string[] {
  const list = LIB_RS.match(/generate_handler!\[([^\]]*)\]/)?.[1] ?? "";
  return list
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
}

/**
 * コマンドが画面から受け取る引数の名前と、省けるか (Option)。Tauri が渡すもの (State・WebviewWindow・
 * AppHandle) は除く。画面は camelCase で渡し、Tauri が snake_case の引数に結ぶ
 */
function commandParameters(name: string): { name: string; optional: boolean }[] {
  const signature = LIB_RS.match(new RegExp(`fn ${name}\\s*(?:<[^>]*>)?\\(([^)]*)\\)`))?.[1];
  if (signature === undefined) throw new Error(`fn ${name} not found in lib.rs`);
  return signature
    .split(/,(?![^<]*>)/)
    .map((param) => param.trim())
    .filter(Boolean)
    .filter((param) => !/:\s*(State<|tauri::AppHandle|AppHandle|tauri::WebviewWindow)/.test(param))
    .map((param) => {
      const [paramName, type] = param.split(/:(.*)/s).map((part) => part.trim());
      return { name: paramName, optional: type.startsWith("Option<") };
    });
}

const snake = (key: string) => key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/** api.ts のすべての関数を 1 度ずつ呼ぶ */
function callEveryFunction() {
  calls.length = 0;
  const book = { path: "/b.epub", identifier: "id", fingerprint: "fp" };
  void api.beginBookClient();
  void api.openBook("/b.epub");
  void api.closeBook("/b.epub");
  void api.getChapter("/b.epub", 0);
  void api.getChaptersBatch("/b.epub", [0, 1]);
  void api.searchBook("/b.epub", "猫", {} as never);
  void api.takePendingFile();
  void api.openBookRecords(book);
  void api.saveReadingState({} as never);
  void api.recordReading({} as never);
  void api.saveAnnotations({} as never);
  void api.listRecentBooks();
  void api.pullRecentBooks();
  void api.forgetRecentBook("/b.epub", "2026-01-01T00:00:00Z");
  void api.getNextVolume("/b.epub");
  void api.exportNotes("題", "猫", "# メモ");
  void api.getSyncSettings();
  void api.chooseSyncFolder("題");
  void api.stopSync();
  void api.getSettings();
  void api.saveSettings({});
  void api.getBookSettings("v1:a");
  void api.setBookWritingMode("v1:a", null);
  void api.setBookSpreadShift("v1:a", true);
  void api.setBookFixedView("v1:a", "width");
  void api.setBookReversePageDirection("v1:a", true);
  void api.listSystemFonts();
  void api.getLicenses();
  void api.getVersionInfo();
  void api.armCloseGuard(true);
  void api.finishClose();
  return calls;
}

describe("the commands the screen calls", () => {
  it("are the commands lib.rs registers, every one of them", () => {
    const called = new Set(callEveryFunction().map((call) => call.command));
    expect([...called].sort()).toEqual(registeredCommands().sort());
  });

  it("pass the arguments each command takes, by the names Tauri binds, leaving out only optional ones", () => {
    for (const { command, args } of callEveryFunction()) {
      const params = commandParameters(command);
      const passed = Object.keys(args).map(snake);
      expect(
        passed.filter((name) => !params.some((param) => param.name === name)),
        `${command} is passed an argument it does not take`
      ).toEqual([]);
      expect(
        params.filter((param) => !param.optional && !passed.includes(param.name)).map((param) => param.name),
        `${command} is not passed an argument it needs`
      ).toEqual([]);
    }
  });

  it("are all called above, so that a function added to api.ts is checked as well", () => {
    const functions = Object.values(api).filter((value) => typeof value === "function");
    expect(callEveryFunction()).toHaveLength(functions.length);
  });
});
