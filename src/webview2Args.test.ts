// @vitest-environment node
// Windows の WebView2 に渡す起動引数 (tauri.conf.json)。
// 全画面でツールバーが隠れたときに DirectComposition / DWM オーバーレイとカーソル描画が競合して
// マウスカーソルが固定される不具合を避けるため --disable-direct-composition を渡す。
// additionalBrowserArgs を設定すると wry の既定引数が置き換わるので、既定の --disable-features も保つ。
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

interface WindowConfig {
  additionalBrowserArgs?: string;
}

const conf = JSON.parse(readFileSync(resolve(process.cwd(), "src-tauri/tauri.conf.json"), "utf8")) as {
  app: { windows: WindowConfig[] };
};

describe("Windows WebView2 browser arguments in tauri.conf.json", () => {
  it("disables DirectComposition while keeping wry's default disabled features", () => {
    expect(conf.app.windows.length).toBeGreaterThan(0);
    for (const win of conf.app.windows) {
      const args = (win.additionalBrowserArgs ?? "").trim().split(/\s+/);
      expect(args).toContain("--disable-direct-composition");
      expect(args).toContain("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection");
    }
  });
});
