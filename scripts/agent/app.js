#!/usr/bin/env node
// Starts the dev build of the reader and drives it from outside, so a coding
// agent can see a change working in the real app.
//
// How to use it is in AGENTS.md (動作確認), and `node scripts/agent/app.js help`.
//
// - `tauri dev` runs with the webview's debugging endpoint open (WebKitGTK's
//   inspector on Linux, WebView2's DevTools Protocol on Windows), and
//   inspector.js connects to it. The webview, the Vite dev server and the Rust
//   commands are all the real ones.
// - The app's data goes under .agent-run/: the app gets HAYATE_DEV_DATA_DIR,
//   which only a debug build reads (local_data_dir in lib.rs), and the webview
//   gets XDG_DATA_HOME and XDG_CACHE_HOME (Linux) or WEBVIEW2_USER_DATA_FOLDER
//   (Windows). The user's settings, reading positions and recent books are
//   never touched.
// - On Hyprland the window is moved to a hidden special workspace, so it does
//   not take focus while the user is working. `show` brings it up. Elsewhere
//   the window shows up as usual.
import { execFileSync, spawn } from "node:child_process";
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

import { FIXTURE_BOOKS, SHARED_DIR, createBookFixtures } from "./fixtures.js";
import { logE2e } from "./e2e-log.js";
import { connect, trace } from "./inspector.js";
import { click, clickAt, fill, outline, press, waitFor, waitForBookView, watchConsole } from "./page.js";

export const ROOT = path.resolve(import.meta.dirname, "..", "..");
/** 動作確認のデータは、指定があれば既存の .agent-run と別の場所に置く。 */
export const RUN_DIR = process.env.HAYATE_AGENT_RUN_DIR
  ? path.resolve(process.env.HAYATE_AGENT_RUN_DIR)
  : path.join(ROOT, ".agent-run");
export const DATA_HOME = path.join(RUN_DIR, "data");
export const FIXTURE_DIR = path.join(RUN_DIR, "fixtures");
/** アプリが書く読書位置のファイル (Hayate Library と共有する) */
export const READING_STATE_FILE = path.join(DATA_HOME, SHARED_DIR, "reading-state.json");
/**
 * アプリが書く、本ごとのしおり・メモ・マーカーのファイルのフォルダ (Hayate Library と
 * 共有する)
 */
export const ANNOTATIONS_DIR = path.join(DATA_HOME, SHARED_DIR, "annotations");

/**
 * 読書位置のファイルの `books` と、本の印の記録で `bookPath` の本を指す鍵。リンクを解いた
 * パスで、src-tauri/src/reading_state.rs の `entry_key` と同じ。Rust の `fs::canonicalize` は
 * Windows では `\\?\C:\…` (ネットワークの共有は `\\?\UNC\server\share\…`) の形を返すので、
 * それに合わせる。
 */
export function entryKey(bookPath) {
  const real = realpathSync.native(bookPath);
  if (!IS_WINDOWS) return real;
  return real.startsWith("\\\\") ? `\\\\?\\UNC\\${real.slice(2)}` : `\\\\?\\${real}`;
}

/**
 * `bookPath` の本の印を書くファイル。鍵 ({@link entryKey}) の FNV-1a 64 で、
 * src-tauri/src/annotations.rs が付ける名前と同じ。
 */
export function annotationsFile(bookPath) {
  let hash = 0xcbf29ce484222325n;
  for (const byte of Buffer.from(entryKey(bookPath), "utf8")) {
    hash ^= BigInt(byte);
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return path.join(ANNOTATIONS_DIR, `${hash.toString(16).padStart(16, "0")}.json`);
}
/** tauri.conf.json の identifier。アプリのデータフォルダの名前になる */
const APP_ID = "com.hayatedayon.hayatereader";
/** アプリ自身のデータフォルダ。ウィンドウの大きさと設定を置く */
export const APP_DATA_DIR = path.join(DATA_HOME, APP_ID);
/** アプリが書く、この端末の設定 (表示・言語・読む速さ・名前を付けた表示。src-tauri/src/settings.rs) */
export const SETTINGS_FILE = path.join(APP_DATA_DIR, "settings.json");
/** アプリが書く、本ごとの設定 (縦書き・横書きの選択、見開きのずれ。同じ settings.rs) */
export const BOOK_SETTINGS_FILE = path.join(APP_DATA_DIR, "book-settings.json");
const CACHE_HOME = path.join(RUN_DIR, "cache");
const WEBVIEW2_DATA = path.join(RUN_DIR, "webview2");
const STATE_FILE = path.join(RUN_DIR, "state.json");
const LOG_FILE = path.join(RUN_DIR, "app.log");
const SCREENSHOT_DIR = path.join(RUN_DIR, "screenshots");
const IS_WINDOWS = process.platform === "win32";
/**
 * ビルドするターゲット (i686-pc-windows-msvc など)。空なら、動いている OS の既定。CI が
 * 64 ビットの Windows で 32 ビットの版も確かめるため
 */
const TARGET = process.env.HAYATE_TARGET ?? "";
const APP_BINARY = path.join(ROOT, "src-tauri", "target", TARGET, "debug", IS_WINDOWS ? "hayate-reader.exe" : "hayate-reader");

/** 実行ファイルの名前。動いているものがあると 2 つ目は起動しない (単一インスタンス) */
const PROCESS_NAME = "hayate-reader";
/** tauri.conf.json の devUrl */
const DEV_SERVER_PORT = 5173;
const HIDDEN_WORKSPACE = "hayate-agent";
/** 初回のビルドは数分かかる */
const DEFAULT_START_TIMEOUT_MS = 15 * 60_000;

// ---- 起動と停止 ----

/**
 * アプリを起動し、ページが読み込まれるのを待つ。
 * @param {{
 *   fixture?: boolean,   // 見本の本を .agent-run/fixtures/ に書く
 *   book?: string,       // 起動時にこの本を開く。パスか FIXTURE_BOOKS の鍵
 *   keepData?: boolean,  // 前回の設定と読書状態を残す
 *   show?: boolean,      // ウィンドウを利用者から見える所に置いたままにする
 *   windowSize?: { width: number, height: number },  // ウィンドウの大きさ (論理ピクセル)
 *   env?: Record<string, string>,  // アプリに足す環境変数
 *   timeoutMs?: number,
 *   onProgress?: (line: string) => void,
 * }} [options]
 */
export async function startApp(options = {}) {
  const { fixture = false, keepData = false, show = false, windowSize } = options;
  if (process.platform !== "linux" && !IS_WINDOWS) {
    throw new Error("Linux and Windows only: macOS's webview has no endpoint to drive it from outside");
  }
  await releaseReadySession();
  const running = readState();
  if (running && isAlive(running.pid)) {
    throw new Error(`Already running (pid ${running.pid}). To stop it: node scripts/agent/app.js stop`);
  }
  const others = await waitForOtherInstancesToGo();
  if (others.length > 0) {
    throw new Error(
      `${PROCESS_NAME} is already running (pid ${others.join(", ")}). ` +
        "It is single-instance, so it has to be closed first",
    );
  }
  if (!(await isPortFree(DEV_SERVER_PORT))) {
    throw new Error(`Port ${DEV_SERVER_PORT} is taken (another Vite dev server?); tauri dev needs it`);
  }
  // Windows では .bin/tauri が .cmd なので、CLI のスクリプトを node で直接動かす
  const tauri = path.join(ROOT, "node_modules", "@tauri-apps", "cli", "tauri.js");
  if (!existsSync(tauri)) throw new Error("node_modules is missing. Run npm install first");

  if (!keepData) {
    rmSync(DATA_HOME, { recursive: true, force: true });
    rmSync(CACHE_HOME, { recursive: true, force: true });
    rmSync(WEBVIEW2_DATA, { recursive: true, force: true });
  }
  mkdirSync(DATA_HOME, { recursive: true });
  mkdirSync(CACHE_HOME, { recursive: true });
  linkUserFonts();
  if (fixture || isFixtureKey(options.book)) createBookFixtures(FIXTURE_DIR);
  if (windowSize) writeWindowState(windowSize);

  const port = await freePort();
  if (process.env.HAYATE_INSPECTOR_TRACE && existsSync(LOG_FILE)) trace("previous-app-log", { log: readFileSync(LOG_FILE, "utf8") });
  if (process.env.HAYATE_E2E_LOG && existsSync(LOG_FILE)) {
    const archive = path.join(RUN_DIR, "app-logs");
    mkdirSync(archive, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    copyFileSync(LOG_FILE, path.join(archive, `${stamp}-${process.pid}.log`));
  }
  const log = openSync(LOG_FILE, "w");
  const args = [
    tauri,
    "dev",
    "--no-watch",
    ...(IS_WINDOWS ? ["--config", writeWebView2Config(port)] : []),
    ...(TARGET ? ["--target", TARGET] : []),
  ];
  // 2 つ目の `--` の後の引数はアプリに届く。ファイル関連付けと同じ
  if (options.book) args.push("--", "--", resolveBook(options.book));

  const child = spawn(process.execPath, args, {
    cwd: ROOT,
    // Linux では専用のプロセスグループにし、止めるときに cargo・Vite・アプリもまとめて
    // 止める。Windows では専用のコンソールができるので、それを隠す。
    detached: true,
    windowsHide: true,
    stdio: ["ignore", log, log],
    env: { ...appEnv(port), ...options.env },
  });
  child.unref();
  child.once("exit", (code, signal) => logE2e("tauri-exit", { tauriPid: child.pid, port, code, signal }));
  logE2e("tauri-start", { tauriPid: child.pid, port });
  trace("app-start", { appPid: child.pid, port });
  closeSync(log);
  writeState({ pid: child.pid, port, startedAt: new Date().toISOString() });

  const session = await waitUntilReady(child.pid, port, {
    show,
    windowSize,
    timeoutMs: options.timeoutMs ?? DEFAULT_START_TIMEOUT_MS,
    onProgress: options.onProgress,
  });
  // Windows は起動前に同名プロセスがいないことを検査済み。Linux は作ったグループ内で探す。
  const candidates = processIdsByName().filter((pid) => IS_WINDOWS || processGroupOf(pid) === child.pid);
  const readerPid = candidates.length === 1 ? candidates[0] : null;
  if (readerPid) watchReaderExit(readerPid, child.pid, port);
  logE2e("reader-ready", { readerPid, tauriPid: child.pid, port, candidates });
  // Windows では tauri.js が先に終わっても Vite を止められるよう、その PID を控える。
  writeState({
    ...readState(),
    readerPid,
    ...(IS_WINDOWS ? { devServerPids: listeningPidsWindows(DEV_SERVER_PORT) } : {}),
  });
  // 起動を確かめたつなぎは閉じずに持っておき、次の connectApp に渡す (readySession を参照)
  readySession = { port, session };

  if (options.book) {
    await waitForBookView(session, { allowError: true, timeoutMs: 60_000 });
  }
  return readState();
}

/**
 * 起動を確かめたつなぎ。startApp はこれを閉じずに持ち、次の connectApp がそのまま使う。
 * WebKit のインスペクタには、つなぎを片付け終えたことを外から知る手段が無い (口の一覧は
 * つなぎの有無で変わらず、閉じた側にも知らせは来ない)。閉じた 1 ms 後に同じページへつなぎ直す
 * と、まれに (120 回の再起動で 2 回) ページの名乗りが来ず "Could not reach the page" になった。
 * 閉じてすぐつなぎ直さなければ、この競合は起こらない。
 * @type {{ port: number, session: import("./inspector.js").Session } | null}
 */
let readySession = null;

/** 持っている起動確認のつなぎを閉じる。CLI は終わる前に、続けて使う側は新しく起動する前に呼ぶ */
export async function releaseReadySession() {
  const held = readySession;
  readySession = null;
  if (held) await held.session.close();
}

/** アプリを止める。何も動いていなければ false */
export async function stopApp() {
  const held = readySession;
  readySession = null;
  // アプリを止めるので、つなぎの片付けは待たない
  void held?.session.close().catch(() => {});
  const state = readState();
  if (!state) return false;
  const processes = { readerPid: state.readerPid, tauriPid: state.pid };
  logE2e("stop-app-start", processes);
  try {
    return await stopProcessTree(state);
  } finally {
    logE2e("stop-app-end", {
      ...processes,
      readerRunning: state.readerPid ? isReaderAlive(state.readerPid) : null,
      tauriRunning: isAlive(state.pid),
    });
  }
}

async function stopProcessTree(state) {
  trace("app-stop", { state, log: existsSync(LOG_FILE) ? readFileSync(LOG_FILE, "utf8") : "" });
  if (IS_WINDOWS) {
    // Windows にはプロセスグループが無い。taskkill /T で子孫 (cargo・Vite・アプリ) も一緒に
    // 止める。通常終了の後で親の tauri.js がすでに終わっている場合は、控えておいた Vite の
    // PID も直接止める
    killTreeWindows(state.pid);
    for (const devPid of state.devServerPids ?? []) killTreeWindows(devPid);
  } else {
    signalGroup(state.pid, "SIGTERM");
  }
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const running = isRunning(state.pid);
    const portFree = await isPortFree(DEV_SERVER_PORT);
    if (!running && portFree) break;
    if (IS_WINDOWS && !portFree) {
      for (const devPid of listeningPidsWindows(DEV_SERVER_PORT)) killTreeWindows(devPid);
    }
    await sleep(100);
  }
  if (!IS_WINDOWS && isGroupAlive(state.pid)) {
    signalGroup(state.pid, "SIGKILL");
    const killDeadline = Date.now() + 2_000;
    while ((isGroupAlive(state.pid) || !(await isPortFree(DEV_SERVER_PORT))) && Date.now() < killDeadline) {
      await sleep(100);
    }
  }
  rmSync(STATE_FILE, { force: true });
  return true;
}

/**
 * アプリを強制終了する (SIGKILL)。閉じる要求も、画面が貯めた保存も待たない。OS のシャットダウンや
 * kill の直前に変えたものが残るかを確かめるため。Windows の `stopApp` は初めから強制終了。
 */
export async function killApp() {
  const state = readState();
  const processes = { readerPid: state?.readerPid, tauriPid: state?.pid };
  logE2e("kill-app-start", processes);
  try {
    if (state && !IS_WINDOWS) signalGroup(state.pid, "SIGKILL");
    return await stopApp();
  } finally {
    logE2e("kill-app-end", processes);
  }
}

/** 動いているアプリにつなぐ */
export async function connectApp() {
  const state = readState();
  if (!state || !isAlive(state.pid)) {
    throw new Error("The app is not running. To start it: node scripts/agent/app.js start --fixture");
  }
  const held = readySession;
  readySession = null;
  try {
    const reuse = held?.port === state.port && held.session.isOpen;
    if (!reuse) await held?.session.close();
    const session = reuse ? held.session : await connect(state.port);
    logE2e("inspector-connected", { readerPid: state.readerPid, tauriPid: state.pid, port: state.port, reused: reuse });
    return session;
  } catch (error) {
    // つなげなかったときの状況 (アプリのログ・プロセス・口の応答) を残す。あとから原因を調べる
    // ための記録で、時間切れを延ばしたり、黙ってやり直したりはしない
    const file = await recordDiagnostics("connect-failed", state, error);
    error.message += `\nDiagnostics: ${file}`;
    throw error;
  }
}

/**
 * つなげなかったときの状況を `RUN_DIR/diagnostics/` に書く。アプリのログ全体、このアプリの
 * プロセスグループと webview のプロセス、デバッグ用の口の応答、その口を持つプロセス。
 * 評価したコードやページの中身は書かない。書けなければ何もしない。
 * @returns {Promise<string>} 書いたファイル
 */
async function recordDiagnostics(label, state, error) {
  const dir = path.join(RUN_DIR, "diagnostics");
  const file = path.join(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}-${label}.txt`);
  const run = (command, args) => {
    try {
      return execFileSync(command, args, { encoding: "utf8", timeout: 5_000 });
    } catch (failure) {
      return `(${command} failed: ${failure.message})`;
    }
  };
  const lines = [`at: ${new Date().toISOString()}`, `error: ${error.message}`, `state: ${JSON.stringify(state)}`];
  if (!IS_WINDOWS) {
    lines.push(
      `app pid ${state.pid} alive: ${isAlive(state.pid)}, group alive: ${isGroupAlive(state.pid)}`,
      "processes (all, by start order):",
      run("ps", ["-eo", "pid,ppid,pgid,stat,lstart,etime,pcpu,rss,args", "--sort=start_time"])
        .split("\n")
        .filter((line) => /PID|hayate|Hayate|WebKit|vite|tauri|cargo|xvfb|Xvfb/i.test(line))
        .join("\n"),
      `listening on ${state.port}:`,
      run("ss", ["-ltnpH", `sport = :${state.port}`]),
      `connections on ${state.port}:`,
      run("ss", ["-tnpH", `sport = :${state.port} or dport = :${state.port}`]),
    );
  }
  lines.push(await describeEndpoint(state.port), "app.log:", existsSync(LOG_FILE) ? readFileSync(LOG_FILE, "utf8") : "(none)");
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, `${lines.join("\n")}\n`);
  } catch {
    return "(could not be written)";
  }
  return file;
}

/**
 * 動いているアプリで、ファイルマネージャと同じやり方で本を開く。パスを付けて 2 つ目の
 * インスタンスを起動し、それが 1 つ目に渡して終わる。`bookmark` があれば、Hayate Library と
 * 同じように (`--bookmark=<id>`) そのしおりの位置で開くよう頼む。
 * @param {string} book パスか、FIXTURE_BOOKS の鍵
 * @param {{ bookmark?: string }} [options]
 */
export async function openBook(book, options = {}) {
  const state = readState();
  if (!state || !isAlive(state.pid)) throw new Error("The app is not running");
  if (isFixtureKey(book) && !existsSync(path.join(FIXTURE_DIR, FIXTURE_BOOKS[book].file))) {
    createBookFixtures(FIXTURE_DIR);
  }
  const args = [...(options.bookmark ? [`--bookmark=${options.bookmark}`] : []), resolveBook(book)];
  const second = spawn(APP_BINARY, args, { stdio: "ignore", windowsHide: true, env: appEnv(state.port) });
  const code = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      second.kill();
      reject(new Error("The second instance did not hand the book over within 10 seconds"));
    }, 10_000);
    second.on("error", reject);
    second.on("exit", (exitCode) => {
      clearTimeout(timer);
      resolve(exitCode);
    });
  });
  if (code !== 0) throw new Error(`The second instance exited with ${code}`);
}

function appEnv(port) {
  const env = {
    ...process.env,
    // デバッグビルドだけが読む (lib.rs の local_data_dir)
    HAYATE_DEV_DATA_DIR: DATA_HOME,
    NO_COLOR: "1",
    CARGO_TERM_COLOR: "never",
  };
  if (IS_WINDOWS) {
    // WebView2 の DevTools Protocol を開く。この変数は Tauri が渡す引数を置き換える。
    // CI のランナーではこの変数が効かず、口が開かなかったので、同じ引数を Tauri の設定でも
    // 渡す (writeWebView2Config)
    env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = webView2Arguments(port);
    // localStorage など。指定しないと %LOCALAPPDATA% の下の、利用者自身のものの隣に置かれる
    env.WEBVIEW2_USER_DATA_FOLDER = WEBVIEW2_DATA;
  } else {
    // WebKitGTK は localStorage とキャッシュを XDG のディレクトリの下に置く
    env.XDG_DATA_HOME = DATA_HOME;
    env.XDG_CACHE_HOME = CACHE_HOME;
    env.WEBKIT_INSPECTOR_HTTP_SERVER = `127.0.0.1:${port}`;
    // 操作は DOM のイベントで起こすので、アクセシビリティのバス (AT-SPI) は要らない。バスに
    // つなげないとき ("Couldn't register with accessibility bus") に、libatk-bridge (at-spi2-core
    // 2.60.4) が NULL を読んでアプリが SIGSEGV で落ちた。e2e の途中でアプリが終わり、後ろの試験が
    // 「接続が閉じた」で失敗した原因。バスを使わせない
    // 読み上げの木 (AT-SPI) を調べるとき (scripts/agent/atspi.py) だけは、バスにつなぐ
    // (HAYATE_AT_SPI=1)。e2e の既定は変えない
    if (process.env.HAYATE_AT_SPI === "1") delete env.NO_AT_BRIDGE;
    else env.NO_AT_BRIDGE = "1";
  }
  return env;
}

const DEFAULT_WEBVIEW2_ARGS = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection";

function readTauriConfig() {
  return JSON.parse(readFileSync(path.join(ROOT, "src-tauri", "tauri.conf.json"), "utf8"));
}

/**
 * WebView2 に渡す引数。tauri.conf.json に書いた引数 (Windows の DirectComposition 無効化や
 * wry 既定の --disable-features) を保ったまま、DevTools Protocol の口を開く引数を足す
 */
function webView2Arguments(port, baseArgs) {
  const inherited = (baseArgs ?? readTauriConfig().app?.windows?.[0]?.additionalBrowserArgs ?? DEFAULT_WEBVIEW2_ARGS).trim();
  return `${inherited} --remote-debugging-port=${port}`;
}

/**
 * tauri dev --config に重ねる設定。窓の additionalBrowserArgs で、WebView2 の DevTools Protocol を
 * 開く引数を渡す。環境変数 WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS は CI のランナーでは効かず、
 * こちらは wry が WebView2 を作るときの引数そのものになる。窓の一覧は重ねると丸ごと置き換わる
 * ので、tauri.conf.json の窓に足して書く。設定が変わるとアプリのクレートだけ作り直される
 */
function writeWebView2Config(port) {
  const conf = readTauriConfig();
  const windows = conf.app.windows.map((window) => ({
    ...window,
    additionalBrowserArgs: webView2Arguments(port, window.additionalBrowserArgs),
  }));
  const file = path.join(RUN_DIR, "tauri.webview2.json");
  writeFileSync(file, JSON.stringify({ app: { windows } }));
  return file;
}

function isFixtureKey(book) {
  return typeof book === "string" && Object.hasOwn(FIXTURE_BOOKS, book);
}

function resolveBook(book) {
  if (isFixtureKey(book)) return path.join(FIXTURE_DIR, FIXTURE_BOOKS[book].file);
  const file = path.resolve(book);
  if (!existsSync(file)) {
    throw new Error(`No such book: ${book} (sample books: ${Object.keys(FIXTURE_BOOKS).join(", ")})`);
  }
  return file;
}

async function waitUntilReady(pid, port, { show, windowSize, timeoutMs, onProgress }) {
  const deadline = Date.now() + timeoutMs;
  let placed = show && !windowSize;
  let lastReport = Date.now();
  // 起動しなかったときに、どこまで進んだかを知らせるため (CI では手元で見られない)
  let lastSeen = "the window has not appeared";
  for (;;) {
    if (!isAlive(pid)) {
      rmSync(STATE_FILE, { force: true });
      throw new Error(`The app exited. End of the log (${path.relative(ROOT, LOG_FILE)}):\n${tail(LOG_FILE, 30)}`);
    }
    if (!placed) placed = placeWindow(pid, { hide: !show, size: windowSize });
    if (placed) {
      const session = await connect(port).catch((error) => {
        lastSeen = `could not connect to the debugging endpoint: ${error.message}`;
        return null;
      });
      if (session) {
        try {
          const state = JSON.parse(
            await session.evaluate(
              'JSON.stringify({ readyState: document.readyState, href: location.href, app: document.querySelector(".app") !== null })',
            ),
          );
          lastSeen = `the page is ${JSON.stringify(state)}`;
          if (state.readyState === "complete" && state.href !== "about:blank" && state.app) return session;
        } catch (error) {
          // まだ読み込み中。次の回にもう一度
          lastSeen = `could not evaluate in the page: ${error.message}`;
        }
        await session.close();
      }
    }
    if (Date.now() > deadline) {
      throw new Error(
        `Not up within ${timeoutMs / 1000} seconds. Last seen: ${lastSeen}\n` +
          `${await describeEndpoint(port)}\nEnd of the log:\n${tail(LOG_FILE, 30)}`,
      );
    }
    if (onProgress && Date.now() - lastReport > 15_000) {
      onProgress(tail(LOG_FILE, 1));
      lastReport = Date.now();
    }
    await sleep(250);
  }
}

/** 起動しなかったときの手がかり: デバッグ用の口の応答と、Windows ではアプリと webview のプロセス */
async function describeEndpoint(port) {
  const lines = [];
  const paths = IS_WINDOWS ? ["json/version", "json/list"] : [""];
  for (const endpoint of paths) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/${endpoint}`, { signal: AbortSignal.timeout(2_000) });
      lines.push(`GET /${endpoint}: ${res.status} ${(await res.text()).slice(0, 1_000)}`);
    } catch (error) {
      lines.push(`GET /${endpoint}: ${error.cause?.code ?? error.message}`);
    }
  }
  if (IS_WINDOWS) {
    // WebView2 の親プロセス (--type= が無いもの) が、どの引数で起動したか
    try {
      const out = execFileSync(
        "powershell",
        [
          "-NoProfile",
          "-Command",
          "Get-CimInstance Win32_Process -Filter \"Name = 'msedgewebview2.exe'\" | " +
            "Where-Object { $_.CommandLine -notmatch '--type=' } | ForEach-Object { $_.CommandLine }",
        ],
        { encoding: "utf8" },
      );
      lines.push(`WebView2 browser: ${out.trim().slice(0, 2_000) || "(none)"}`);
    } catch (error) {
      lines.push(`WebView2 browser: powershell failed (${error.message})`);
    }
    lines.push(`WebView2 user data folder exists: ${existsSync(WEBVIEW2_DATA)}`);
    for (const image of [`${PROCESS_NAME}.exe`, "msedgewebview2.exe"]) {
      try {
        const out = execFileSync("tasklist", ["/FI", `IMAGENAME eq ${image}`, "/FO", "CSV", "/NH"], {
          encoding: "utf8",
        });
        const count = out.split(/\r?\n/).filter((line) => line.startsWith('"')).length;
        lines.push(`${image}: ${count} running`);
      } catch (error) {
        lines.push(`${image}: tasklist failed (${error.message})`);
      }
    }
  }
  return lines.join("\n");
}

// ---- ウィンドウ (Hyprland) ----

/**
 * Hyprland で、アプリのウィンドウを隠した special workspace に移し、大きさが
 * 与えられていれば、その大きさで浮かせる (タイル状に並んだウィンドウの大きさは画面が決める)。
 * ウィンドウがまだ出ていなければ false、済んだか何もすることが無ければ true。
 *
 * 誰にも見えないウィンドウにはフレームのコールバックが来ず、requestAnimationFrame と
 * IntersectionObserver が止まり、ページのレイアウトも止まる。render_unfocused で
 * 描き続けさせ、それを設定できたときだけウィンドウを隠す。
 */
function placeWindow(pgid, { hide, size }) {
  if (!process.env.HYPRLAND_INSTANCE_SIGNATURE) return true;
  let clients;
  try {
    clients = JSON.parse(execFileSync("hyprctl", ["clients", "-j"], { encoding: "utf8" }));
  } catch {
    return true;
  }
  const client = clients.find((c) => processGroupOf(c.pid) === pgid);
  if (!client) return false;
  const window = `pid:${client.pid}`;
  if (size) {
    // 先に Lua の設定の Hyprland (0.55 以降)、次に古い書き方
    const floated =
      hyprDispatch(`hl.dsp.window.float({ action = "enable", window = "${window}" })`) ||
      hyprDispatch(`setfloating ${window}`);
    const resized =
      floated &&
      (hyprDispatch(`hl.dsp.window.resize({ x = ${size.width}, y = ${size.height}, window = "${window}" })`) ||
        hyprDispatch(`resizewindowpixel exact ${size.width} ${size.height},${window}`));
    if (!resized) console.warn("Could not resize the window; carrying on at its own size");
  }
  if (!hide) return true;
  const workspace = `special:${HIDDEN_WORKSPACE}`;
  // 先に Lua の設定の Hyprland (0.55 以降)、次に古い書き方
  const keepsRendering =
    hyprDispatch(`hl.dsp.window.set_prop({ window = "${window}", prop = "render_unfocused", value = "1" })`) ||
    hyprDispatch(`setprop ${window} render_unfocused 1`);
  if (!keepsRendering) {
    console.warn("Hiding the window would stop it rendering, so it stays visible");
    return true;
  }
  const moved =
    hyprDispatch(`hl.dsp.window.move({ workspace = "${workspace}", follow = false, window = "${window}" })`) ||
    hyprDispatch(`movetoworkspacesilent ${workspace},${window}`);
  if (!moved) console.warn("Could not hide the window; carrying on with it visible");
  return true;
}

/** 隠したウィンドウを出す、またはまた隠す (Hyprland のみ) */
export function toggleWindow() {
  if (!process.env.HYPRLAND_INSTANCE_SIGNATURE) return false;
  return (
    hyprDispatch(`hl.dsp.workspace.toggle_special("${HIDDEN_WORKSPACE}")`) ||
    hyprDispatch(`togglespecialworkspace ${HIDDEN_WORKSPACE}`)
  );
}

function hyprDispatch(argument) {
  try {
    return execFileSync("hyprctl", ["dispatch", argument], { encoding: "utf8" }).trim() === "ok";
  } catch {
    return false;
  }
}

// ---- ウィンドウを閉じる ----

/** X11 で、ウィンドウに WM_DELETE_WINDOW を送る (タイトルバーの閉じるボタンが送るもの)。 */
const X11_CLOSE = `
import ctypes, struct, sys
title = sys.argv[1].encode()
pid = int(sys.argv[2]) if len(sys.argv) > 2 else None
x = ctypes.CDLL("libX11.so.6")
c_ulong, c_void_p, c_int, c_uint = ctypes.c_ulong, ctypes.c_void_p, ctypes.c_int, ctypes.c_uint
x.XOpenDisplay.restype = c_void_p
x.XOpenDisplay.argtypes = [ctypes.c_char_p]
x.XDefaultRootWindow.restype = c_ulong
x.XDefaultRootWindow.argtypes = [c_void_p]
x.XInternAtom.restype = c_ulong
x.XInternAtom.argtypes = [c_void_p, ctypes.c_char_p, c_int]
x.XFetchName.argtypes = [c_void_p, c_ulong, ctypes.POINTER(ctypes.c_char_p)]
x.XQueryTree.argtypes = [c_void_p, c_ulong, ctypes.POINTER(c_ulong), ctypes.POINTER(c_ulong),
                         ctypes.POINTER(ctypes.POINTER(c_ulong)), ctypes.POINTER(c_uint)]
x.XSendEvent.argtypes = [c_void_p, c_ulong, c_int, ctypes.c_long, c_void_p]
x.XGetWindowProperty.argtypes = [c_void_p, c_ulong, c_ulong, ctypes.c_long, ctypes.c_long,
                               c_int, c_ulong, ctypes.POINTER(c_ulong), ctypes.POINTER(c_int),
                               ctypes.POINTER(c_ulong), ctypes.POINTER(c_ulong),
                               ctypes.POINTER(c_void_p)]
x.XFree.argtypes = [c_void_p]
d = x.XOpenDisplay(None)
if not d:
    sys.exit(2)
delete = x.XInternAtom(d, b"WM_DELETE_WINDOW", 0)
protocols = x.XInternAtom(d, b"WM_PROTOCOLS", 0)
pid_atom = x.XInternAtom(d, b"_NET_WM_PID", 0)
cardinal = 6  # XA_CARDINAL
sent = 0
def matches_pid(w):
    if pid is None:
        return True
    kind, count, rest = c_ulong(), c_ulong(), c_ulong()
    fmt, data = c_int(), c_void_p()
    status = x.XGetWindowProperty(d, w, pid_atom, 0, 1, 0, cardinal, ctypes.byref(kind),
                                  ctypes.byref(fmt), ctypes.byref(count), ctypes.byref(rest),
                                  ctypes.byref(data))
    try:
        return (status == 0 and kind.value == cardinal and fmt.value == 32 and count.value == 1
                and ctypes.cast(data, ctypes.POINTER(c_ulong))[0] == pid)
    finally:
        if data:
            x.XFree(data)

def walk(w):
    global sent
    name = ctypes.c_char_p()
    if x.XFetchName(d, w, ctypes.byref(name)) and name.value and title in name.value and matches_pid(w):
        ev = ctypes.create_string_buffer(192)
        struct.pack_into("=i", ev, 0, 33)  # ClientMessage
        struct.pack_into("=QQi", ev, 32, w, protocols, 32)
        struct.pack_into("=qq", ev, 56, delete, 0)
        x.XSendEvent(d, w, 0, 0, ev)
        sent += 1
    if name:
        x.XFree(name)
    root, parent, kids, n = c_ulong(), c_ulong(), ctypes.POINTER(c_ulong)(), c_uint()
    if x.XQueryTree(d, w, ctypes.byref(root), ctypes.byref(parent), ctypes.byref(kids), ctypes.byref(n)):
        for i in range(n.value):
            walk(kids[i])
        if kids:
            x.XFree(kids)
walk(x.XDefaultRootWindow(d))
x.XSync.argtypes = [c_void_p, c_int]
x.XSync(d, 0)
sys.exit(0 if sent else 1)
`;

function closeX11Window(pid) {
  const target = pid === undefined ? [] : [String(pid)];
  try {
    execFileSync("python3", ["-c", X11_CLOSE, "Hayate Reader", ...target], { stdio: "ignore", timeout: 2_000 });
    return true;
  } catch {
    return false;
  }
}

/** state.json を読まず、指定した Reader の PID に一致する X11 ウィンドウだけを閉じる。 */
export function closeX11WindowForPid(pid) {
  return Number.isInteger(pid) && pid > 0 && closeX11Window(pid);
}

/**
 * ウィンドウを、タイトルバーの閉じるボタンと同じように閉じる。`stopApp` はプロセスを止めるだけで
 * 閉じる要求を経ないので、閉じるときに働く処理 (src-tauri/src/closing.rs) は、これで閉じて
 * 確かめる。要求を送れたら true。X11 (Xvfb を含む) では python3 から libX11 に WM_DELETE_WINDOW を
 * 送る。Windows は CloseMainWindow、Hyprland は closewindow (この 2 つは動かして確かめていない)。
 */
export function closeWindow() {
  const state = readState();
  const processes = { readerPid: state?.readerPid, tauriPid: state?.pid };
  logE2e("close-window-start", processes);
  const sent = requestWindowClose(state);
  logE2e("close-window-result", { ...processes, sent });
  return sent;
}

function requestWindowClose(state) {
  try {
    if (IS_WINDOWS) {
      // 古い state.json (Reader の PID をまだ持たない) から呼ぶ CLI の操作にも対応する。
      const readerPid = state && ("readerPid" in state ? state.readerPid : processIdsByName()[0]);
      if (!Number.isInteger(readerPid) || readerPid <= 0) return false;
      const script = `$p = Get-Process -Id ${readerPid} -ErrorAction Stop; if ($p.ProcessName -eq 'hayate-reader') { $p.CloseMainWindow() }`;
      return execFileSync("powershell", ["-NoProfile", "-Command", script], { encoding: "utf8" }).trim() === "True";
    }
    if (process.env.HYPRLAND_INSTANCE_SIGNATURE) {
      const pgid = state?.pid;
      const clients = JSON.parse(execFileSync("hyprctl", ["clients", "-j"], { encoding: "utf8" }));
      const client = clients.find((c) => processGroupOf(c.pid) === pgid);
      // Hyprland のウィンドウでなければ (仮想ディスプレイの上で動かしているなら) X11 で閉じる
      if (client) return hyprDispatch(`hl.dsp.window.close({ window = "pid:${client.pid}" })`) || hyprDispatch(`closewindow pid:${client.pid}`);
    }
    return closeX11Window();
  } catch {
    return false;
  }
}

/** アプリが終わるまで待つ。終わったら true */
export async function waitUntilExited(timeoutMs = 10_000) {
  const state = readState();
  if (!state) return true;
  const { readerPid, pid: tauriPid } = state;
  const deadline = Date.now() + timeoutMs;
  logE2e("wait-reader-exit-start", { readerPid, tauriPid, deadline: new Date(deadline).toISOString() });
  while (readerPid && isReaderAlive(readerPid) && Date.now() < deadline) await sleep(20);
  const exited = Boolean(readerPid && !isReaderAlive(readerPid));
  logE2e("wait-reader-exit-end", { readerPid, tauriPid, exited, tauriRunning: isAlive(tauriPid) });
  return exited;
}

// ---- 小道具 ----

function readState() {
  try {
    return JSON.parse(readFileSync(STATE_FILE, "utf8"));
  } catch {
    return null;
  }
}

function writeState(state) {
  mkdirSync(RUN_DIR, { recursive: true });
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

/**
 * 次の起動でウィンドウを開く大きさを書く (src-tauri/src/window_state.rs の形式)。アプリが
 * 大きさを選べるデスクトップはこれに従う。Hyprland では、代わりに placeWindow が
 * ウィンドウの大きさを決める。
 */
function writeWindowState({ width, height }) {
  mkdirSync(APP_DATA_DIR, { recursive: true, mode: 0o700 });
  writeFileSync(path.join(APP_DATA_DIR, "window-state.json"), JSON.stringify({ width, height, maximized: false }));
}

/**
 * 表示言語を決めて、読み込み直す (設定のファイルへ書く。src/i18n/core.ts)。LANG は日本語のロケールが
 * 無い環境 (Xvfb だけのマシンなど) では効かない。再読み込みは遅れて起こるので、印を付け、印のない
 * 新しい文書になるまで待つ。「lang が合う」だけだと、再読み込みの前の文書で待ち終え、続く評価の
 * 途中で文書が入れ替わって失敗する。
 * @param {import("./inspector.js").Session} session
 * @param {"ja" | "en"} language
 */
export async function setLanguage(session, language) {
  const wanted = JSON.stringify(language);
  await session.evaluate(`window.e2eBeforeReload = true;
    void window.__TAURI_INTERNALS__.invoke('save_settings', { changes: { language: ${wanted} } }).then(() => location.reload());
    true`);
  await waitFor(
    session,
    `window.e2eBeforeReload === undefined && document.readyState === 'complete' && document.documentElement.lang === ${wanted} && document.querySelector('.app') !== null`,
    { timeoutMs: 30_000 },
  );
}

/**
 * XDG_DATA_HOME を差し替えると ~/.local/share/fonts のフォントが見えなくなり、ページが
 * 利用者の見え方と変わる。そのフォルダをリンクしておく。
 */
function linkUserFonts() {
  if (IS_WINDOWS) return;
  const userDataHome = process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share");
  const fonts = path.join(userDataHome, "fonts");
  const link = path.join(DATA_HOME, "fonts");
  if (existsSync(fonts) && !existsSync(link)) symlinkSync(fonts, link);
}

/**
 * 前のアプリが終わった直後の起動は、その残りを少し待つ。Windows では、終了済みのプロセスも、
 * ほかのプロセスが開いたままの参照 (親の cargo など) が閉じるまで tasklist に載り続け、
 * `isAlive` (終了コードで判定する) が false になった後も 1 秒ほど消えない可能性がある。CI の E2E で、
 * 閉じる要求の 22ms 後に終わったと判定した Reader が、その約 0.4 秒後の起動検査にまだ載っていた。
 * 待つ上限は `stopApp` が終了を待つ時間と同じ 5 秒。
 */
async function waitForOtherInstancesToGo(timeoutMs = 5_000) {
  const started = Date.now();
  let others = otherInstances();
  const first = others;
  while (others.length > 0 && Date.now() - started < timeoutMs) {
    await sleep(100);
    others = otherInstances();
  }
  if (first.length > 0) {
    logE2e("other-instances-wait", { first, remaining: others, waitedMs: Date.now() - started });
  }
  return others;
}

/** このスクリプトが起動していない、アプリと同じ名前のプロセス */
function otherInstances() {
  const state = readState();
  return processIdsByName().filter((pid) => IS_WINDOWS || !state || processGroupOf(pid) !== state.pid);
}

function processIdsByName() {
  if (IS_WINDOWS) {
    let out;
    try {
      out = execFileSync("tasklist", ["/FI", `IMAGENAME eq ${PROCESS_NAME}.exe`, "/FO", "CSV", "/NH"], {
        encoding: "utf8",
      });
    } catch {
      return [];
    }
    // 合うものが無いと、システムの言語で書かれたお知らせを 1 行だけ出す
    return [...out.matchAll(/^"[^"]*","(\d+)"/gm)].map((m) => Number(m[1]));
  }
  let pids;
  try {
    pids = execFileSync("pgrep", ["-x", PROCESS_NAME], { encoding: "utf8" }).split("\n").filter(Boolean);
  } catch {
    return []; // pgrep は何も見つからないと 1 で終わる
  }
  return pids.map(Number);
}

function processStat(pid) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    // 2 つ目のフィールド (コマンド名) は空白やかっこを含むことがあるので、最後の
    // ")" から数える
    return stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  } catch {
    return null;
  }
}

function processGroupOf(pid) {
  return Number(processStat(pid)?.[2]);
}

function isReaderAlive(pid) {
  if (IS_WINDOWS) return isAlive(pid);
  const stat = processStat(pid);
  return Boolean(stat && stat[0] !== "Z" && stat[0] !== "X");
}

function watchReaderExit(readerPid, tauriPid, port) {
  if (!process.env.HAYATE_E2E_LOG) return;
  const details = { readerPid, tauriPid, port };
  if (IS_WINDOWS) {
    // Windows では終了前にハンドルを開くと、終了時刻と終了コードを取得できる。
    const script = `$ErrorActionPreference = 'Stop'; $p = Get-Process -Id ${readerPid}; $null = $p.Handle; $p.WaitForExit();` +
      " @{ exitedAt = $p.ExitTime.ToUniversalTime().ToString('o'); code = $p.ExitCode } | ConvertTo-Json -Compress";
    const watcher = spawn("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    let output = "";
    watcher.stdout.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
    watcher.stdout.unref();
    watcher.unref();
    watcher.on("error", (error) => logE2e("reader-exit-watch-error", { ...details, error: error.code }));
    watcher.on("close", (status) => {
      if (status !== 0 || !output.trim()) {
        logE2e("reader-exit-watch-unavailable", { ...details, status });
        return;
      }
      try {
        logE2e("reader-exit", { ...details, ...JSON.parse(output) });
      } catch {
        logE2e("reader-exit-watch-unavailable", { ...details, status });
      }
    });
    return;
  }
  const timer = setInterval(() => {
    const stat = processStat(readerPid);
    if (stat && stat[0] !== "Z" && stat[0] !== "X") return;
    clearInterval(timer);
    // /proc の終了ステータスは、親が回収する前に読めた場合だけ得られる。
    const status = Number(stat?.[49]);
    const signal = Number.isInteger(status) ? status & 0x7f : null;
    logE2e("reader-exit", { ...details, code: signal === 0 ? status >> 8 : null, signal: signal || null });
  }, 20);
  timer.unref();
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** 起動したものがまだ動いているか。Linux ではグループの誰か、Windows では tauri の CLI */
function isRunning(pid) {
  return IS_WINDOWS ? isAlive(pid) : isGroupAlive(pid);
}

function isGroupAlive(pgid) {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch {
    return false;
  }
}

function signalGroup(pgid, signal) {
  try {
    process.kill(-pgid, signal);
  } catch {
    // もう終わっている
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/** Windows で指定の TCP ポートを待ち受けているプロセスの PID (自分自身を除く) */
function listeningPidsWindows(port) {
  try {
    const script = `Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess`;
    const out = execFileSync("powershell", ["-NoProfile", "-Command", script], {
      encoding: "utf8",
      timeout: 5_000,
    });
    return [
      ...new Set(
        out
          .split(/\r?\n/)
          .map((line) => Number(line.trim()))
          .filter((pid) => Number.isInteger(pid) && pid > 0 && pid !== process.pid),
      ),
    ];
  } catch {
    return [];
  }
}

function killTreeWindows(pid) {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return;
  try {
    execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
  } catch {
    // もう終わっている
  }
}

/** Vite が使いうるローカルのアドレスのどれかで、ポートを待ち受けているものがあるか */
async function isPortFree(port) {
  for (const host of ["127.0.0.1", "::1"]) {
    const taken = await new Promise((resolve) => {
      const socket = net.connect({ port, host });
      socket.once("connect", () => {
        socket.destroy();
        resolve(true);
      });
      socket.once("error", () => resolve(false));
    });
    if (taken) return false;
  }
  return true;
}

// eslint-disable-next-line no-control-regex -- terminal colour codes
const ANSI_ESCAPE = /\u001b\[[\d;?]*[A-Za-z]/g;

/** ログの終わり。cargo の色と、進み具合の表示の書き直し (\r) を除く */
function tail(file, lines) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return "(no log)";
  }
  return text
    .replace(ANSI_ESCAPE, "")
    .split(/\r|\n/)
    .map((line) => line.trimEnd())
    .filter(Boolean)
    .slice(-lines)
    .join("\n");
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---- コマンドライン ----

const HELP = `Usage: node scripts/agent/app.js <command> [arguments]

Starting and stopping
  start [--fixture] [--book <book>] [--keep-data] [--show] [--timeout <seconds>]
                         start the app and wait for the page to load
                         --fixture   write the sample books to .agent-run/fixtures/
                         --book      open a book at start: a path, or a sample book
                                     (${Object.keys(FIXTURE_BOOKS).join(", ")})
                         --keep-data keep the previous run's settings and reading state
                         --show      do not hide the window (it is always visible off Hyprland)
  restart [--book <book>] [--show]
                         stop, then start again keeping the data (after changing Rust;
                         the frontend reloads by itself through Vite)
  stop                   stop the app
  close                  close the window as its close button does (the app saves what it holds,
                         then exits). Unlike stop, this goes through the close request
  status                 whether it runs, its port and where its data is
  show                   show the hidden window, or hide it again (Hyprland)
  open <book>            open a book in the running app, as the file manager does

Looking and acting (on the running app)
  eval <expression>      evaluate JavaScript in the page and print the result (promises
                         are awaited). "-" reads the expression from stdin
  wait <expression> [--timeout <ms>]
                         wait until the expression is truthy (10 s by default)
  outline                list the headings and controls on screen, with selectors
  click <selector> [--force]
                         click the middle of an element (fails if covered, unless --force)
  click-at <x> <y>       click a point on the page
  fill <selector> <value>
                         set an input's or select's value (fires input and change)
  press <key> [--selector <selector>] [--shift] [--ctrl] [--alt] [--meta]
                         press a key (a KeyboardEvent key: ArrowLeft, Escape, j, ...)
  screenshot [file] [--selector <selector>]
                         save a PNG (to .agent-run/screenshots/ by default) and print its path
  console [--errors]     print what the page logged (--errors: errors and warnings only)
  logs [--lines <n>]     the end of the output of tauri dev, Vite and the app

The chapter is in an iframe that the page can reach into:
  eval 'document.querySelector(".epub-content iframe").contentDocument.body.innerText.slice(0, 200)'
`;

async function main(argv) {
  const [command, ...rest] = argv;
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      fixture: { type: "boolean" },
      book: { type: "string" },
      "keep-data": { type: "boolean" },
      show: { type: "boolean" },
      force: { type: "boolean" },
      errors: { type: "boolean" },
      shift: { type: "boolean" },
      ctrl: { type: "boolean" },
      alt: { type: "boolean" },
      meta: { type: "boolean" },
      timeout: { type: "string" },
      selector: { type: "string" },
      lines: { type: "string" },
    },
  });
  const timeout = values.timeout === undefined ? undefined : Number(values.timeout);
  const onProgress = (line) => console.error(`…waiting for the app: ${line}`);

  switch (command) {
    case "start":
    case "restart": {
      if (command === "restart") await stopApp();
      const state = await startApp({
        fixture: values.fixture,
        book: values.book,
        keepData: command === "restart" || values["keep-data"],
        show: values.show,
        timeoutMs: timeout === undefined ? undefined : timeout * 1000,
        onProgress,
      });
      await releaseReadySession();
      console.log(`Started (pid ${state.pid}, debugging endpoint at 127.0.0.1:${state.port})`);
      if (values.fixture) console.log(`Sample books: ${FIXTURE_DIR}`);
      return;
    }
    case "stop":
      console.log((await stopApp()) ? "Stopped" : "Not running");
      return;
    case "status": {
      const state = readState();
      if (!state || !isAlive(state.pid)) {
        console.log("Not running");
        return;
      }
      console.log(
        JSON.stringify(
          { ...state, dataHome: DATA_HOME, readingState: READING_STATE_FILE, log: LOG_FILE, fixtures: FIXTURE_DIR },
          null,
          2,
        ),
      );
      return;
    }
    case "close":
      console.log(closeWindow() ? "Close requested" : "Could not close the window");
      return;
    case "show":
      if (!toggleWindow()) console.log("Off Hyprland the window is visible all along");
      return;
    case "open":
      await openBook(required(positionals[0], "a book"));
      console.log('Handed over (wait for it to load, e.g. wait \'document.querySelector(".epub-content-visible")\')');
      return;
    case "logs":
      console.log(tail(LOG_FILE, Number(values.lines ?? 50)));
      return;
    case undefined:
    case "help":
    case "--help":
      console.log(HELP);
      return;
  }

  const session = await connectApp();
  try {
    switch (command) {
      case "eval": {
        const expression = positionals[0] === "-" ? readFileSync(0, "utf8") : positionals[0];
        if (!expression) throw new Error("Pass an expression to evaluate");
        print(await session.evaluate(expression, timeout));
        break;
      }
      case "wait":
        print(await waitFor(session, required(positionals[0], "an expression"), { timeoutMs: timeout }));
        break;
      case "outline":
        console.log(await outline(session));
        break;
      case "click":
        console.log(`Clicked: ${await click(session, required(positionals[0], "a selector"), { force: values.force, timeoutMs: timeout })}`);
        break;
      case "click-at":
        console.log(`Clicked: ${await clickAt(session, Number(positionals[0]), Number(positionals[1]))}`);
        break;
      case "fill":
        console.log(`Filled: ${await fill(session, required(positionals[0], "a selector"), positionals[1] ?? "")}`);
        break;
      case "press":
        print(await press(session, required(positionals[0], "a key"), values));
        break;
      case "screenshot": {
        const file = path.resolve(
          positionals[0] ?? path.join(SCREENSHOT_DIR, `${new Date().toISOString().replace(/[:.]/g, "-")}.png`),
        );
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, await session.screenshot(values.selector));
        console.log(file);
        break;
      }
      case "console": {
        const watcher = await watchConsole(session);
        await sleep(300);
        watcher.stop();
        const shown = values.errors
          ? watcher.messages.filter((m) => m.level === "error" || m.level === "warning")
          : watcher.messages;
        for (const m of shown) {
          console.log(`[${m.level}] ${m.text}${m.url ? `  (${m.url}:${m.line})` : ""}`);
        }
        if (shown.length === 0) console.log("(nothing logged)");
        break;
      }
      default:
        throw new Error(`Unknown command: ${command}\n\n${HELP}`);
    }
  } finally {
    await session.close();
  }
}

function required(value, name) {
  if (value === undefined) throw new Error(`Pass ${name}`);
  return value;
}

function print(value) {
  if (value === undefined) return;
  console.log(typeof value === "string" ? value : JSON.stringify(value, null, 2));
}

if (import.meta.main ?? path.resolve(process.argv[1] ?? "") === import.meta.filename) {
  main(process.argv.slice(2)).catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
