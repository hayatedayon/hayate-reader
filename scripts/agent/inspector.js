// webview のデバッグ用の口につなぐクライアント。Linux は WebKitGTK のリモートインスペクタ、
// Windows は WebView2 の DevTools Protocol。
//
// app.js がその口を開けて開発版を起動し、これがそこにつないで、ページの中で JavaScript を
// 評価し、PNG のスナップショットを撮る。webview も Rust のコマンドも本物なので、ここで
// 見えるものはアプリがすること。
//
// 2 つの OS は違うプロトコルを話すが、1 つの Session で両方を扱う。
//
// - "webkit" (Linux): WEBKIT_INSPECTOR_HTTP_SERVER=127.0.0.1:<port> で WebKit Inspector
//   Protocol が開く。ページはつないだ直後に Target.targetCreated で名乗り、コマンドはすべて
//   Target.sendMessageToTarget に包んで送る。
// - "cdp" (Windows): WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=<port>
//   で Chrome DevTools Protocol が開き、/json/list に載ったページに直接つなぐ。
//
// macOS の WKWebView には、アプリの外のスクリプトが使える口が無い。

import { appendFileSync } from "node:fs";
import { logE2e } from "./e2e-log.js";
/** 指定したときだけ、接続と命令の時刻を残す。評価した文字やページの中身は記録しない。 */
export function trace(event, extra = {}) {
  if (process.env.HAYATE_INSPECTOR_TRACE) appendFileSync(process.env.HAYATE_INSPECTOR_TRACE,
    JSON.stringify({ at: new Date().toISOString(), pid: process.pid, event, ...extra }) + "\n");
}

const DEFAULT_CALL_TIMEOUT_MS = 30_000;
const CONNECT_TIMEOUT_MS = 5_000;

/** @typedef {'webkit' | 'cdp'} Protocol */

/** この OS の webview が話すもの */
export const DEFAULT_PROTOCOL = process.platform === "win32" ? "cdp" : "webkit";

export class PageError extends Error {
  name = "PageError";
}

/**
 * ページの WebSocket の URL。まだ無ければ null。
 * @param {number} port
 * @param {Protocol} [protocol]
 */
export async function findPageSocket(port, protocol = DEFAULT_PROTOCOL) {
  const list = protocol === "cdp" ? "json/list" : "";
  let body;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/${list}`, { signal: AbortSignal.timeout(2_000) });
    body = await res.text();
  } catch {
    return null;
  }
  if (protocol === "cdp") {
    let targets;
    try {
      targets = JSON.parse(body);
    } catch {
      return null;
    }
    const page = targets.find((t) => t.type === "page" && !t.url.startsWith("devtools://"));
    return page?.webSocketDebuggerUrl ?? null;
  }
  const paths = [...body.matchAll(/socket\/\d+\/\d+\/WebPage/g)].map((m) => m[0]);
  return paths.length > 0 ? `ws://127.0.0.1:${port}/${paths.at(-1)}` : null;
}

/**
 * @param {number} port
 * @param {Protocol} [protocol]
 * @returns {Promise<Session>}
 */
export async function connect(port, protocol = DEFAULT_PROTOCOL) {
  const url = await findPageSocket(port, protocol);
  if (!url) throw new Error(`No page on the debugging endpoint at 127.0.0.1:${port}`);
  trace("connect", { url });
  const session = new Session(new WebSocket(url), protocol);
  try {
    await session.ready;
    return session;
  } catch (err) {
    await session.close();
    throw err;
  }
}

export class Session {
  #ws;
  #protocol;
  #targetId = null;
  #calls = new Set();
  #closing = null;
  #nextId = 1;
  /** @type {Map<number, { resolve: Function, reject: Function, timer: NodeJS.Timeout }>} */
  #pending = new Map();
  /** @type {Set<(event: { method: string, params: any }) => void>} */
  #listeners = new Set();

  /**
   * @param {WebSocket} ws
   * @param {Protocol} protocol
   */
  constructor(ws, protocol) {
    this.#ws = ws;
    this.#protocol = protocol;
    ws.addEventListener("open", () => trace("open", { url: ws.url }));
    ws.addEventListener("close", ({ code }) => {
      trace("closed", { url: ws.url });
      logE2e("inspector-socket-closed", { endpoint: ws.url, code });
    });
    this.ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        trace("ready-timeout", { url: ws.url });
        reject(new Error("Could not reach the page"));
      }, CONNECT_TIMEOUT_MS);
      ws.addEventListener("error", () => {
        clearTimeout(timer);
        reject(new Error("Cannot connect to the debugging endpoint"));
      });
      if (protocol === "cdp") {
        // CDP はページそのものにつなぐので、開いたら用意ができている
        ws.addEventListener("open", () => {
          clearTimeout(timer);
          resolve();
        });
      }
      ws.addEventListener("message", (e) => {
        const message = JSON.parse(String(e.data));
        if (!message.method?.includes("dispatchMessage")) trace("message", {
          url: ws.url, id: message.id, method: message.method,
          target: message.params?.targetInfo, error: message.error?.message,
        });
        if (protocol === "cdp") {
          this.#receive(message);
        } else if (message.method === "Target.targetCreated") {
          const info = message.params.targetInfo;
          if (info.type === "page") {
            // 再読み込みでページが入れ替わることがある。新しいものについていく
            this.#targetId = info.targetId;
            clearTimeout(timer);
            resolve();
          }
        } else if (message.method === "Target.targetDestroyed") {
          if (message.params.targetId === this.#targetId) this.#targetId = null;
        } else if (message.method === "Target.dispatchMessageFromTarget") {
          this.#receive(JSON.parse(message.params.message));
        } else if (message.error) {
          // 包んだもの自体が失敗した (ページが無くなったなど)。包んだものと中のコマンドは
          // 同じ id を持つ。
          this.#receive(message);
        }
      });
    });
    ws.addEventListener("close", () => this.#rejectAll(new Error("The debugging endpoint closed the connection")));
  }

  /** つなぎが開いていて、閉じる途中でもないか */
  get isOpen() {
    return !this.#closing && this.#ws.readyState === WebSocket.OPEN;
  }

  /**
   * プロトコルのコマンドを送り、結果を待つ。
   * @param {string} method
   * @param {object} [params]
   * @param {number} [timeoutMs]
   */
  call(method, params = {}, timeoutMs = DEFAULT_CALL_TIMEOUT_MS) {
    if (this.#closing) return Promise.reject(new Error("The debugging connection is closing"));
    if (this.#protocol === "webkit" && !this.#targetId) return Promise.reject(new Error("There is no page"));
    const id = this.#nextId++;
    trace("call", { url: this.#ws.url, id, method });
    const called = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`${method} did not return within ${timeoutMs}ms`));
      }, timeoutMs);
      this.#pending.set(id, { resolve, reject, timer });
      const message = { id, method, params };
      this.#ws.send(
        JSON.stringify(
          this.#protocol === "cdp"
            ? message
            : {
                id,
                method: "Target.sendMessageToTarget",
                params: { targetId: this.#targetId, message: JSON.stringify(message) },
              },
        ),
      );
    });
    this.#calls.add(called);
    void called.then(() => this.#calls.delete(called), () => this.#calls.delete(called));
    return called;
  }

  /** ページのイベントを受ける。受けるのをやめる関数を返す */
  on(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /**
   * ページの中で JavaScript を評価し、値を返す。Promise なら待つ。返るのは
   * JSON にできる値だけで、DOM のノードは説明の文字列で返る。
   * @param {string} expression
   * @param {number} [timeoutMs]
   */
  async evaluate(expression, timeoutMs = DEFAULT_CALL_TIMEOUT_MS) {
    // 利用者がしたことにする。全画面などは、そうしないと断られる
    const gesture = this.#protocol === "cdp" ? { userGesture: true } : { emulateUserGesture: true };
    try {
      const evaluated = await this.call(
        "Runtime.evaluate",
        { expression, objectGroup: "agent", ...gesture },
        timeoutMs,
      );
      return await this.#valueOf(evaluated, timeoutMs);
    } finally {
      this.call("Runtime.releaseObjectGroup", { objectGroup: "agent" }).catch(() => {});
    }
  }

  /**
   * 画面にあるものの PNG。セレクタを渡せば、その要素だけ。章の iframe も写る。
   * @param {string} [selector]
   * @returns {Promise<Buffer>}
   */
  async screenshot(selector) {
    const rect = await this.evaluate(`(() => {
      const selector = ${JSON.stringify(selector ?? null)};
      if (selector === null) {
        const root = document.documentElement;
        return { x: 0, y: 0, width: root.clientWidth, height: root.clientHeight, zoom: devicePixelRatio };
      }
      const el = document.querySelector(selector);
      if (!el) throw new Error('Not found: ' + selector);
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, width: r.width, height: r.height, zoom: devicePixelRatio };
    })()`);

    if (this.#protocol === "cdp") {
      const { data } = await this.call("Page.captureScreenshot", {
        format: "png",
        clip: { x: rect.x, y: rect.y, width: Math.max(1, rect.width), height: Math.max(1, rect.height), scale: 1 },
      });
      return Buffer.from(data, "base64");
    }

    // WebKit の snapshotRect は、ページの拡大率を掛けた後の座標をとる。GTK が文字を
    // 拡大しているときなどは 1 ではない。CSS ピクセルを渡すと、縮んだ絵に空白の余白が付く。
    // 拡大率は、画面の (整数の) 倍率を除いた devicePixelRatio。
    const zoom = rect.zoom / Math.max(1, Math.round(rect.zoom));
    const { dataURL } = await this.call("Page.snapshotRect", {
      x: Math.round(rect.x * zoom),
      y: Math.round(rect.y * zoom),
      width: Math.max(1, Math.round(rect.width * zoom)),
      height: Math.max(1, Math.round(rect.height * zoom)),
      coordinateSystem: "Viewport",
    });
    return Buffer.from(dataURL.slice(dataURL.indexOf(",") + 1), "base64");
  }

  /**
   * ページが出すログを流し始める。これを呼ぶ前に出したものも含む。止める関数を返す。
   * @param {(message: { level: string, text: string, url?: string, line?: number }) =>
   *   void} onMessage
   */
  async watchConsole(onMessage) {
    if (this.#protocol === "webkit") {
      const off = this.on((event) => {
        if (event.method !== "Console.messageAdded") return;
        const m = event.params.message;
        onMessage({ level: m.level, text: m.text, url: m.url, line: m.line });
      });
      await this.call("Console.enable");
      return () => {
        off();
        this.call("Console.disable").catch(() => {});
      };
    }

    // CDP は、console.* の呼び出し、捕まえていない例外、ブラウザ自身の警告 (CSP の
    // 違反など) を、3 つの別のイベントで知らせる
    const off = this.on((event) => {
      if (event.method === "Runtime.consoleAPICalled") {
        const { type, args, stackTrace } = event.params;
        const frame = stackTrace?.callFrames?.[0];
        onMessage({
          level: type === "warning" || type === "error" ? type : type === "assert" ? "error" : "log",
          text: args.map((arg) => (arg.value !== undefined ? String(arg.value) : arg.description ?? arg.type)).join(" "),
          url: frame?.url,
          line: frame ? frame.lineNumber + 1 : undefined,
        });
      } else if (event.method === "Runtime.exceptionThrown") {
        const details = event.params.exceptionDetails;
        onMessage({
          level: "error",
          text: details.exception?.description ?? details.text,
          url: details.url,
          line: details.lineNumber + 1,
        });
      } else if (event.method === "Log.entryAdded") {
        const entry = event.params.entry;
        onMessage({
          level: entry.level === "verbose" ? "debug" : entry.level,
          text: entry.text,
          url: entry.url,
          line: entry.lineNumber === undefined ? undefined : entry.lineNumber + 1,
        });
      }
    });
    await this.call("Runtime.enable");
    await this.call("Log.enable");
    return () => {
      off();
      this.call("Log.disable").catch(() => {});
    };
  }

  /**
   * つなぎを閉じる。返す Promise は、閉じ終えたところで終わる。WebKit のインスペクタは、閉じた
   * つなぎを片付け終える前に同じページへ別につなぐと、つなぎは開くのにページの名乗り
   * (Target.targetCreated) が来ず、"Could not reach the page" になる。続けてつなぎ直す側は、
   * これを待つ。
   */
  close() {
    if (this.#closing) return this.#closing;
    // evaluate の後片付け (releaseObjectGroup) なども応答を受け取ってから閉じる。
    // WebSocket の close だけを待つと、その応答が次の接続へ届き、ページの名乗りを失う。
    logE2e("inspector-disconnect-start", { endpoint: this.#ws.url, pendingCalls: this.#calls.size });
    this.#closing = this.#drainAndClose().finally(() => {
      logE2e("inspector-disconnect-end", { endpoint: this.#ws.url });
    });
    return this.#closing;
  }

  async #drainAndClose() {
    trace("draining", { url: this.#ws.url, calls: this.#calls.size });
    await Promise.allSettled(this.#calls);
    trace("close-request", { url: this.#ws.url });
    if (this.#ws.readyState === WebSocket.CLOSED) return;
    const closed = new Promise((resolve) => this.#ws.addEventListener("close", () => resolve(), { once: true }));
    this.#ws.close();
    await closed;
  }

  async #valueOf(evaluated, timeoutMs) {
    const { result } = evaluated;
    if (isThrown(evaluated)) throw new PageError(describeThrown(evaluated));
    if (result.type === "undefined") return undefined;
    if (!result.objectId) return result.value;
    if (result.subtype === "node") return result.description;
    if (result.className === "Promise") {
      const awaited = await this.call(
        "Runtime.awaitPromise",
        { promiseObjectId: result.objectId, returnByValue: true },
        timeoutMs,
      );
      if (isThrown(awaited)) throw new PageError(describeThrown(awaited));
      return awaited.result.value;
    }
    const byValue = await this.call("Runtime.callFunctionOn", {
      objectId: result.objectId,
      functionDeclaration: "function () { return this; }",
      returnByValue: true,
    });
    return byValue.result.value;
  }

  #receive(message) {
    if (message.id !== undefined) {
      const pending = this.#pending.get(message.id);
      if (!pending) return;
      trace("response", { url: this.#ws.url, id: message.id, failed: Boolean(message.error) });
      this.#pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) pending.reject(new Error(`${message.error.message}`));
      else pending.resolve(message.result);
    } else if (message.method) {
      for (const listener of this.#listeners) listener(message);
    }
  }

  #rejectAll(error) {
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.#pending.clear();
  }
}

/** 評価が例外を投げたか。WebKit は wasThrown、CDP は exceptionDetails で伝える */
function isThrown(evaluated) {
  return Boolean(evaluated.wasThrown || evaluated.exceptionDetails);
}

/** 何を投げたかを言う 1 行 */
function describeThrown({ result, exceptionDetails }) {
  const thrown = exceptionDetails?.exception ?? result;
  if (thrown?.description) return thrown.description;
  if (thrown?.value !== undefined) return JSON.stringify(thrown.value);
  return exceptionDetails?.text ?? "An error was thrown in the page";
}
