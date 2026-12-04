#!/usr/bin/env node
// Capture the RTL sample EPUB and the illustrated Alice EPUB for the landing page.
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { ROOT, RUN_DIR, connectApp, openBook, setLanguage, startApp, stopApp } from "./app.js";
import { epub, escapeXml } from "./formats.js";
import { click, press, waitFor } from "./page.js";

const MATERIALS = path.resolve(process.argv[2] ?? "");
const DIR = path.join(RUN_DIR, "landing-books");
const DOCS = path.join(ROOT, "docs");
const WINDOW = { width: 1440, height: 900 };
// HAYATE_SHOT_THEME=light|dark: 明暗の対の画面。そのテーマにして、docs/screenshot-{comic,illustrated}-<テーマ>.png に撮る
// （README が使う既存の画像は上書きしない）。無ければ今までどおり
const THEME = ["light", "dark"].includes(process.env.HAYATE_SHOT_THEME ?? "") ? process.env.HAYATE_SHOT_THEME : "";
const THEME_TILE = { light: 2, dark: 4 };
const suffix = (name) => (THEME ? name.replace(/\.png$/, `-${THEME}.png`) : name);

const ALICE = [
  "Alice was beginning to get very tired of sitting by her sister on the bank, and of having nothing to do: once or twice she had peeped into the book her sister was reading, but it had no pictures or conversations in it, “and what is the use of a book,” thought Alice “without pictures or conversations?”",
  "So she was considering in her own mind (as well as she could, for the hot day made her feel very sleepy and stupid), whether the pleasure of making a daisy-chain would be worth the trouble of getting up and picking the daisies, when suddenly a White Rabbit with pink eyes ran close by her.",
  "There was nothing so very remarkable in that; nor did Alice think it so very much out of the way to hear the Rabbit say to itself, “Oh dear! Oh dear! I shall be late!” (when she thought it over afterwards, it occurred to her that she ought to have wondered at this, but at the time it all seemed quite natural); but when the Rabbit actually took a watch out of its waistcoat-pocket, and looked at it, and then hurried on, Alice started to her feet, for it flashed across her mind that she had never before seen a rabbit with either a waistcoat-pocket, or a watch to take out of it, and burning with curiosity, she ran across the field after it, and fortunately was just in time to see it pop down a large rabbit-hole under the hedge.",
  "In another moment down went Alice after it, never once considering how in the world she was to get out again.",
];

function createBooks() {
  rmSync(DIR, { recursive: true, force: true });
  mkdirSync(DIR, { recursive: true });
  const comic = path.join(MATERIALS, "ai-spread", "spread-sample-rtl.epub");
  const alice = path.join(DIR, "alices-adventures-illustrated.epub");
  writeFileSync(
    alice,
    epub({
      identifier: "urn:uuid:hayate-landing-alice-illustrated",
      title: "Alice’s Adventures in Wonderland",
      author: "Lewis Carroll",
      language: "en",
      direction: "ltr",
      css: "img { display: block; max-width: 70%; max-height: 17em; margin: 0 auto; }\n",
      chapters: [
        {
          title: "Chapter I. Down the Rabbit-Hole",
          body: [
            "<h2>Chapter I.<br/>Down the Rabbit-Hole</h2>",
            ...ALICE.slice(0, 2).map((p) => `<p>${escapeXml(p)}</p>`),
            '<p><img src="tenniel-02.png" alt="The White Rabbit, by John Tenniel"/></p>',
            ...ALICE.slice(2).map((p) => `<p>${escapeXml(p)}</p>`),
          ].join("\n"),
        },
      ],
      images: [{ name: "tenniel-02.png", data: readFileSync(path.join(MATERIALS, "alice-tenniel", "tenniel-02.png")) }],
    }),
  );
  return { comic: realpathSync(comic), alice: realpathSync(alice) };
}

async function waitForBook(page, title) {
  await waitFor(
    page,
    `document.querySelector('.book-title')?.textContent === ${JSON.stringify(title)}
      && document.querySelector('.epub-content-visible') !== null
      && document.querySelector('.loading-overlay') === null
      && [...document.querySelectorAll('.epub-content iframe')]
        .some((f) => getComputedStyle(f).visibility !== 'hidden' && f.contentDocument?.readyState === 'complete')`,
    { timeoutMs: 60_000 },
  );
}

async function shoot(page, name, dir = DOCS) {
  await page.evaluate(`window.dispatchEvent(new MouseEvent('mousemove', { clientX: 400, clientY: 300 }))`);
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  const file = path.join(dir, name);
  writeFileSync(file, await page.screenshot());
  console.log(path.relative(ROOT, file));
}

async function main() {
  if (!process.argv[2]) throw new Error("usage: landing-shots.js <materials folder>");
  const books = createBooks();
  await startApp({
    book: books.comic,
    windowSize: WINDOW,
    env: { GSETTINGS_BACKEND: "memory", LANG: "ja_JP.UTF-8", LANGUAGE: "ja" },
    onProgress: (line) => console.error(`…waiting for the app: ${line}`),
  });
  const page = await connectApp();
  try {
    await setLanguage(page, "ja");
    await openBook(books.comic);
    await waitForBook(page, "見開きサンプル");
    if (THEME) {
      await click(page, "header.toolbar .display-button");
      await waitFor(page, `document.querySelector('.display-panel.open') !== null`);
      await click(page, `.display-panel.open .theme-tiles > .theme-option:nth-child(${THEME_TILE[THEME]})`);
      await press(page, "Escape", { selector: "body" });
      await waitFor(page, `document.querySelector('.display-panel.open') === null`);
      // テーマを変えるとページを組み直す。組み直しが終わってからページを送る (組み直しで最初のページに戻る)
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      await waitForBook(page, "見開きサンプル");
    }
    await press(page, "ArrowLeft", { selector: "body" });
    await waitFor(page, `[...document.querySelectorAll(".epub-content-visible iframe")].filter(f => f.contentDocument?.images[0]?.naturalWidth === 1120).length >= 2`);
    await shoot(page, suffix("screenshot-comic.png"));
    await openBook(books.alice);
    await waitForBook(page, "Alice’s Adventures in Wonderland");
    // ライトのテーマ (「表示」のパネルのタイルの 2 つ目) にして、パネルを閉じて撮る
    await click(page, "header.toolbar .display-button");
    await waitFor(page, `document.querySelector('.display-panel.open') !== null`);
    await click(page, `.display-panel.open .theme-tiles > .theme-option:nth-child(${THEME_TILE[THEME || "light"]})`);
    await waitFor(page, `[...document.querySelectorAll('.epub-content iframe')].some((f) => getComputedStyle(f).visibility !== 'hidden' && f.contentDocument?.readyState === 'complete')`);
    await press(page, "Escape", { selector: "body" });
    await waitFor(page, `document.querySelector('.display-panel.open') === null`);
    await shoot(page, suffix("screenshot-illustrated.png"));
  } finally {
    await page.close();
    await stopApp();
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
