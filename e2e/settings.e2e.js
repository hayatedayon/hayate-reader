// この端末の設定 (src-tauri/src/settings.rs) が、強制終了のあとも残ること、本ごとの設定が
// 数万冊でも消えないこと、表示の設定に名前を付けて保存して切り替えられること。
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest";
import {
  BOOK_SETTINGS_FILE,
  SETTINGS_FILE,
  connectApp,
  killApp,
  startApp,
  stopApp,
} from "../scripts/agent/app.js";
import { click, fill, isPageAlive, waitFor, waitForBookView } from "../scripts/agent/page.js";

let page;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const DISPLAY_BUTTON = "header.toolbar .display-button";
/** 「表示」のパネルの、テーマのタイル (自動・ライト・セピア・ダークの順) */
const THEME_TILE = (n) => `.display-panel.open .theme-tiles > .theme-option:nth-child(${n})`;
const WRITING_MODE_BUTTON = (n) => `.display-panel.open .writing-mode-switcher .mode-button:nth-child(${n})`;

const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};
const savedDisplay = () => readJson(SETTINGS_FILE)?.sections?.display;

/**
 * ファイルに載るまで待つ。変えてからファイルに載るまでは、書き込みの fsync に左右される (空いた
 * ディスクでは 20〜55ms だが、ディスクが混むと数百 ms かかる。fsync の最中に SIGKILL を受けると、
 * rename の前なので新しい値は載らず、前のファイルが残る)。固定の待ち時間では、混んだときに
 * 落ちたので、強制終了は載ったのを見てから送る。
 */
async function savedDisplayWhere(condition) {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const display = savedDisplay();
    if (display && condition(display)) return display;
    if (Date.now() > deadline) throw new Error(`Not saved: ${JSON.stringify(display)}`);
    await pause(5);
  }
}

/** 本ごとの設定のファイルに載るまで待つ (理由は savedDisplayWhere と同じ) */
async function waitForBookSettings(condition) {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const books = readJson(BOOK_SETTINGS_FILE)?.books;
    if (books && condition(books)) return;
    if (Date.now() > deadline) throw new Error(`Not saved: ${JSON.stringify(books)}`);
    await pause(5);
  }
}

async function openDisplay() {
  await click(page, DISPLAY_BUTTON);
  await waitFor(page, `document.querySelector('.display-panel.open') !== null`);
}

/**
 * 強制終了の後の startApp に渡す時間の上限。この describe の試験の Vitest の時間切れ (120 秒、2 万冊の試験は
 * 180 秒) より短くする。kill と stopApp が最長で約 7 秒、起動の後に本を待つのが最長 30 秒なので、80 秒なら
 * startApp が先に `Last seen` とログの末尾つきで失敗する (既定は 15 分で、Vitest の時間切れが先に来る)。
 */
const RESTART_START_TIMEOUT_MS = 80_000;

/**
 * アプリを強制終了 (SIGKILL) して起動し直し、つなぎ直す。`book` があればそれを開く。killApp は途中で
 * 落ちても stopApp まで進む (try/finally)。起動に失敗して page が古いままのときは、次の試験の前に
 * beforeEach が起動し直す
 */
async function killAndRestart(options = {}) {
  const closing = page.close().catch(() => {});
  await killApp();
  await closing;
  await startApp({ keepData: true, timeoutMs: RESTART_START_TIMEOUT_MS, ...options });
  page = await connectApp();
  if (options.book) await waitForBookView(page, { minTextLength: 51 });
}

beforeAll(async () => {
  await startApp({ fixture: true, book: "horizontal" });
  page = await connectApp();
  await waitForBookView(page, { minTextLength: 51 });
}, 20 * 60_000);
afterAll(async () => {
  await page?.close().catch(() => {});
  await stopApp();
});
// 前の試験の強制終了や再起動が途中で落ちて、アプリや page が無いとき、続く試験が「The debugging connection
// is closing」でまとめて落ちるのを止める。最初に起動したときと同じ本を、前の設定を残して開き直す
beforeEach(async () => {
  if (await isPageAlive(page)) return;
  await stopApp();
  await startApp({ keepData: true, book: "horizontal", timeoutMs: RESTART_START_TIMEOUT_MS });
  page = await connectApp();
  await waitForBookView(page, { minTextLength: 51 });
}, 180_000);
afterEach(async () => {
  // 開きっぱなしのパネルがあれば、次の試験のために閉じる
  await page.evaluate(`document.querySelector('.display-overlay.open')?.click()`).catch(() => {});
});

describe("the settings of this computer survive a forced exit", () => {
  // 変えたらすぐ (同じ瞬間の変更をまとめて) 書く。変えてからファイルに載るまでは 20〜55ms
  // (空いたディスクでの実測)。その間に SIGKILL されたものは失われるので、ファイルに載ったのを
  // 見てすぐ SIGKILL する (固定の待ちでは、ディスクが混んだとき書き込みの途中で kill して落ちた)。
  // 前の版は localStorage で、WebKit が書き出すのを待たずに終わると、400ms 後でも失われた
  // (この試験は、ファイルに載った直後の kill でも残ることを確かめる。localStorage に戻すと落ちる)
  for (const [name, tile, theme] of [
    ["sepia", 3, "sepia"],
    ["dark", 4, "dark"],
    ["light", 2, "light"],
    ["sepia again", 3, "sepia"],
    ["dark again", 4, "dark"],
  ]) {
    test(`a ${name} theme chosen just before the kill is still chosen afterwards`, async () => {
      await openDisplay();
      await click(page, THEME_TILE(tile));
      await waitFor(page, `document.documentElement.dataset.theme === '${theme}'`);
      await savedDisplayWhere((d) => d.theme === theme);
      await killAndRestart({ book: "horizontal" });
      expect(await page.evaluate(`document.documentElement.dataset.theme`)).toBe(theme);
      expect(savedDisplay().theme).toBe(theme);
    }, 120_000);
  }

  test("the choice of vertical text for a book is kept as well", async () => {
    await openDisplay();
    await click(page, WRITING_MODE_BUTTON(1));
    await waitFor(page, `document.querySelector('.viewer-container.vertical') !== null`);
    await waitForBookSettings((books) => Object.values(books).some((book) => book.writingMode === "vertical"));
    await killAndRestart({ book: "horizontal" });
    // 横書きの見本の本を縦書きにして覚えていたので、開き直しても縦書き
    expect(await page.evaluate(`document.querySelector('.viewer-container.vertical') !== null`)).toBe(true);
    const books = readJson(BOOK_SETTINGS_FILE).books;
    expect(Object.values(books)).toEqual([{ writingMode: "vertical" }]);
    // 戻しておく
    await openDisplay();
    await click(page, WRITING_MODE_BUTTON(2));
    await waitFor(page, `document.querySelector('.viewer-container.vertical') === null`);
  }, 120_000);
});

describe("the settings of the books do not run out", () => {
  test("20,000 books keep their settings, and the book that is opened gets its own", async () => {
    // 本の指紋は、いま覚えている 1 冊のものを使う (縦書きにした横書きの本)
    await openDisplay();
    await click(page, WRITING_MODE_BUTTON(1));
    await waitFor(page, `document.querySelector('.viewer-container.vertical') !== null`);
    const deadline = Date.now() + 10_000;
    while (Object.keys(readJson(BOOK_SETTINGS_FILE)?.books ?? {}).length === 0 && Date.now() < deadline) await pause(100);
    const [key] = Object.keys(readJson(BOOK_SETTINGS_FILE).books);
    expect(key).toBeTruthy();

    // 2 万冊ぶんを作る (古い版の上限は 500 冊だった)。この本は、その中の 1 冊 (ほかは作り物の指紋)
    const books = {};
    for (let n = 0; n < 20_000; n++) {
      books[`v1:${n.toString(16).padStart(8, "0")}:${"ab".repeat(8)}`] = n % 3 === 0
        ? { writingMode: "horizontal", spreadShift: true }
        : { writingMode: n % 3 === 1 ? "vertical" : "horizontal" };
    }
    books[key] = { writingMode: "vertical" };
    const closing = page.close().catch(() => {});
    await killApp();
    await closing;
    writeFileSync(BOOK_SETTINGS_FILE, JSON.stringify({ version: 1, books }));
    const bytes = statSync(BOOK_SETTINGS_FILE).size;

    await startApp({ keepData: true, book: "horizontal", timeoutMs: RESTART_START_TIMEOUT_MS });
    page = await connectApp();
    await waitForBookView(page, { minTextLength: 51 });
    expect(await page.evaluate(`document.querySelector('.viewer-container.vertical') !== null`)).toBe(true);

    // 1 冊の選択を変えても、ほかの 1 万 9,999 冊は残る
    await openDisplay();
    await click(page, WRITING_MODE_BUTTON(2));
    await waitFor(page, `document.querySelector('.viewer-container.vertical') === null`);
    const deadline2 = Date.now() + 10_000;
    while (key in (readJson(BOOK_SETTINGS_FILE)?.books ?? { [key]: 1 }) && Date.now() < deadline2) await pause(100);
    const after = readJson(BOOK_SETTINGS_FILE).books;
    expect(Object.keys(after)).toHaveLength(20_000);
    expect(key in after).toBe(false);
    expect(after[`v1:${(0).toString(16).padStart(8, "0")}:${"ab".repeat(8)}`]).toEqual({ writingMode: "horizontal", spreadShift: true });
    console.log(`20,000 books: ${bytes} bytes`);
  }, 180_000);
});

describe("displays saved under a name", () => {
  const PANEL = ".display-panel.open";
  const FONT_TILE = (n) => `${PANEL} .font-options > .font-option:nth-child(${n})`;
  const BIGGER = `${PANEL} .setting-control .size-button:nth-of-type(2)`;
  const SINGLE = `${PANEL} .spread-mode-switcher .mode-button:nth-child(1)`;
  const SPREAD = `${PANEL} .spread-mode-switcher .mode-button:nth-child(2)`;
  const presetNames = () => page.evaluate(`[...document.querySelectorAll('${PANEL} .preset-option')].map((b) => b.textContent.replace('✓ ', ''))`);
  const activeName = () => page.evaluate(`document.querySelector('${PANEL} .preset-option.active')?.textContent ?? null`);
  const savedPresets = () => readJson(SETTINGS_FILE)?.sections?.presets ?? [];

  async function saveCurrentAs(name) {
    await click(page, `${PANEL} .display-presets .create-theme-button`);
    await fill(page, `${PANEL} .preset-form input`, name);
    await click(page, `${PANEL} .preset-form button[type=submit]`);
    await waitFor(page, `document.querySelector('${PANEL} .preset-form') === null`);
  }

  test("a look is saved under a name, switched to in one press, and kept through a forced exit", async () => {
    await openDisplay();
    // 技術書: ゴシック・文字を大きく・1 ページ
    await click(page, FONT_TILE(2));
    await click(page, BIGGER);
    await click(page, BIGGER);
    await click(page, SINGLE);
    await saveCurrentAs("Technical");
    // 小説: 明朝・標準の大きさ・見開き
    await click(page, FONT_TILE(1));
    await waitFor(page, `document.querySelector('${PANEL} .preset-option.active') === null`);
    await click(page, `${PANEL} .setting-control .size-button:nth-of-type(1)`);
    await click(page, `${PANEL} .setting-control .size-button:nth-of-type(1)`);
    await click(page, SPREAD);
    await saveCurrentAs("Novel");
    expect(await presetNames()).toEqual(["Technical", "Novel"]);
    expect(await activeName()).toContain("Novel");
    // ファイルにまだ技術書の値が残っていると、切り替え後の待機が古い書き込みで終わる。
    await savedDisplayWhere((d) => d.fontFamily === "ud-mincho" && d.spreadMode === "auto" && d.fontSize === 18);

    // 1 回押して技術書に切り替える。書体・大きさ・1 ページがまとめて変わる
    await click(page, `${PANEL} .preset-row:nth-child(1) .preset-option`);
    await waitFor(page, `document.querySelector('${PANEL} .preset-row:nth-child(1) .preset-option.active') !== null`);
    const display = await savedDisplayWhere((d) => d.fontFamily === "ud-gothic" && d.spreadMode === "none" && d.fontSize === 22);
    // テーマは変わらない (含めない)
    expect(display.theme).toBeDefined();

    // 続けて変えた分は 250ms ごとにまとめて書くので、ファイルに載るのを待ってから強制終了する
    // (変えて 20〜55ms 後からの強制終了で残ることは、上の試験が確かめている)
    const deadline = Date.now() + 10_000;
    while (savedPresets().length !== 2 && Date.now() < deadline) await pause(50);
    expect(savedPresets().map((p) => p.name)).toEqual(["Technical", "Novel"]);
    await killAndRestart({ book: "horizontal" });
    await openDisplay();
    expect(await presetNames()).toEqual(["Technical", "Novel"]);
    expect((await activeName())).toContain("Technical");
    expect(savedPresets().map((p) => p.name)).toEqual(["Technical", "Novel"]);
  }, 180_000);

  test("a saved look is overwritten, renamed and deleted after a confirmation", async () => {
    await openDisplay();
    // 前の試験の起動後の表示に頼らず、上書きに使う技術書の設定を選ぶ。
    await click(page, `${PANEL} .preset-row:nth-child(1) .preset-option`);
    await waitFor(page, `document.querySelector('${PANEL} .preset-row:nth-child(1) .preset-option.active') !== null`);
    // 小説を、いまの表示 (技術書) で上書きする
    await click(page, `${PANEL} .preset-row:nth-child(2) .preset-actions .text-button:nth-child(1)`);
    const deadline0 = Date.now() + 10_000;
    while (!(savedPresets()[1]?.fontFamily === "ud-gothic" && savedPresets()[1]?.spreadMode === "none") && Date.now() < deadline0) {
      await pause(100);
    }
    expect(savedPresets()[1]).toMatchObject({ name: "Novel", fontFamily: "ud-gothic", spreadMode: "none", fontSize: 22 });
    // 名前を変える (同じ値の 2 つのうち、使用中の印が付くのは先の 1 つだけ。2 つ目には上書きが残る)
    await click(page, `${PANEL} .preset-row:nth-child(2) .preset-actions .text-button:nth-child(2)`);
    await fill(page, `${PANEL} .preset-form input`, "Paperback");
    await click(page, `${PANEL} .preset-form button[type=submit]`);
    await waitFor(page, `${presetNamesExpr()}.join() === 'Technical,Paperback'`);
    // 削除は 1 回目では消えず、確認の 2 回目で消える
    await click(page, `${PANEL} .preset-row:nth-child(2) .preset-actions .text-button:nth-child(3)`);
    expect(await presetNames()).toEqual(["Technical", "Paperback"]);
    await click(page, `${PANEL} .preset-row:nth-child(2) .preset-actions .text-button.danger`);
    await waitFor(page, `${presetNamesExpr()}.join() === 'Technical'`);
    const deadline = Date.now() + 10_000;
    while (savedPresets().length !== 1 && Date.now() < deadline) await pause(100);
    expect(savedPresets().map((p) => p.name)).toEqual(["Technical"]);
  }, 120_000);

  function presetNamesExpr() {
    return `[...document.querySelectorAll('${PANEL} .preset-option')].map((b) => b.textContent.replace('✓ ', ''))`;
  }
});
