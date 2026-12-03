#!/usr/bin/env node
// 本を開き直し、文字の大きさを変えたときの、webview の Web プロセスのメモリの増え方を測る。
// 上限を超えたら 1 で終わる。使い方は AGENTS.md (動作確認)。
//
//   node scripts/agent/memory.js [--opens 8] [--resizes 12] [--limit-mb 80]
//
// 同梱のフォント (読書 UD明朝) は、章の文書 (と、ページ数を数える文書) を作るたびに Web プロセスで
// 展開される。WebKitGTK のキャッシュのモデルが `DocumentViewer` だと文書の間で共有されず、1 文書で
// 約 20MB 増え、捨てても戻らなかった (lib.rs の `use_document_browser_cache`)。この手順 (本を 8 回、
// 文字の大きさを 12 回) の増加は、`DocumentViewer` で約 2.2GB、`DocumentBrowser` で 22〜27MB
// (開発版、Xvfb、5 回測った)。上限の 80MB は後者の 3 倍ほど。
//
// 画面と webview の状態に左右されるので CI には入れない。手元の Linux (Xvfb でもよい) で動かす。
// 起動したアプリは終わりに止める。すでにアプリが動いていれば何もせずに失敗する。
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

import { connectApp, openBook, startApp, stopApp } from "./app.js";
import { waitFor, fill } from "./page.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** アプリの子の Web プロセス (WebKitWebProcess) の常駐メモリ (MB)。見つからなければ null */
function webProcessRssMb(appPid) {
  const rows = execFileSync("ps", ["-eo", "pid,ppid,comm"], { encoding: "utf8" })
    .split("\n")
    .map((line) => line.trim().split(/\s+/));
  const row = rows.find((r) => r[2]?.startsWith("WebKitWebProc") && Number(r[1]) === appPid);
  if (!row) return null;
  const status = readFileSync(`/proc/${row[0]}/status`, "utf8");
  return Number(status.match(/VmRSS:\s+(\d+)/)[1]) / 1024;
}

/** `hayate-reader` のプロセス。`tauri dev` が起こしたプロセスグループの中にある */
function appPid(groupPid) {
  const rows = execFileSync("ps", ["-eo", "pid,pgid,comm"], { encoding: "utf8" })
    .split("\n")
    .map((line) => line.trim().split(/\s+/));
  const row = rows.find((r) => r[2] === "hayate-reader" && Number(r[1]) === groupPid);
  return row ? Number(row[0]) : null;
}

async function main() {
  if (process.platform !== "linux") {
    console.error("Linux only: this reads the WebKitGTK web process");
    return 2;
  }
  const { values } = parseArgs({
    options: {
      opens: { type: "string", default: "8" },
      resizes: { type: "string", default: "12" },
      "limit-mb": { type: "string", default: "80" },
    },
  });
  const opens = Number(values.opens);
  const resizes = Number(values.resizes);
  const limitMb = Number(values["limit-mb"]);

  const state = await startApp({ book: "vertical" });
  const failure = await (async () => {
    const pid = appPid(state.pid);
    if (pid === null) throw new Error("Could not find the hayate-reader process");
    const rss = () => {
      const mb = webProcessRssMb(pid);
      if (mb === null) throw new Error("Could not find the web process");
      return mb;
    };
    const page = await connectApp();
    try {
      const ready = `document.querySelectorAll('iframe').length > 0 && [...document.querySelectorAll('iframe')].some(
        (f) => getComputedStyle(f).visibility === 'visible' && f.contentDocument?.fonts.status === 'loaded' && f.contentDocument.body?.innerText.length > 0)`;
      await waitFor(page, ready, { timeoutMs: 60_000 });
      await sleep(3_000);
      const start = rss();
      const books = ["horizontal", "vertical", "aozora", "aozoraZip"];
      for (let i = 0; i < opens; i += 1) {
        await openBook(books[i % books.length]);
        await sleep(3_500);
      }
      await sleep(2_000);
      const afterOpens = rss();
      // 文字の大きさを変えるたびに、すべての章の文書が作り直される
      await openBook("vertical");
      await sleep(2_500);
      for (let i = 0; i < resizes; i += 1) {
        await fill(page, ".size-slider", String(i % 2 === 0 ? 18 : 26));
        await sleep(1_200);
      }
      await sleep(3_000);
      const end = rss();
      return { start, afterOpens, end };
    } finally {
      await page.close();
    }
  })().catch((error) => ({ error }));

  await stopApp();
  if (failure.error) {
    console.error(`Could not measure: ${failure.error.message}`);
    return 2;
  }
  const { start, afterOpens, end } = failure;
  const growth = end - start;
  console.log(`web process RSS: start ${start.toFixed(0)} MB, after ${opens} opens ${afterOpens.toFixed(0)} MB (+${(afterOpens - start).toFixed(0)}), after ${resizes} size changes ${end.toFixed(0)} MB`);
  console.log(`growth ${growth.toFixed(0)} MB (limit ${limitMb} MB)`);
  if (growth > limitMb) {
    console.error(
      "The web process grows with every book opened or layout change. See use_document_browser_cache in " +
        "src-tauri/src/lib.rs (a cache model that does not share documents' fonts).",
    );
    return 1;
  }
  return 0;
}

process.exitCode = await main();
