// Linux で本を開いてから、最初の画像と総ページ数が表示されるまでを測る。
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { accessSync, closeSync, constants, mkdirSync, mkdtempSync, openSync } from "node:fs";
import { join, resolve } from "node:path";
import net from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { closeX11WindowForPid } from "../agent/app.js";
import { connect } from "../agent/inspector.js";

const [binary, cbz, epub, workDir, mode, ...extra] = process.argv.slice(2);
if (process.platform !== "linux" || !workDir || (mode && mode !== "--smoke") || extra.length) {
  console.error("Usage (Linux): node measure-reader.mjs <binary> <cbz> <epub> <work-dir> [--smoke]");
  process.exit(2);
}

const bin = resolve(binary);
const books = { cbz: resolve(cbz), epub: resolve(epub) };
accessSync(bin, constants.X_OK);
for (const book of Object.values(books)) accessSync(book, constants.R_OK);
mkdirSync(workDir, { recursive: true });
const run = process.env.HAYATE_MEASURE_RUN ?? mkdtempSync(join(resolve(workDir), "reader-"));
const repetitions = mode === "--smoke" ? 1 : 5;

function isolatedEnv(root) {
  const env = { ...process.env };
  for (const [key, name] of Object.entries({
    XDG_DATA_HOME: "data",
    XDG_CONFIG_HOME: "config",
    XDG_CACHE_HOME: "cache",
    XDG_STATE_HOME: "state",
    XDG_RUNTIME_DIR: "runtime",
    HAYATE_AGENT_RUN_DIR: "agent",
    HAYATE_DEV_DATA_DIR: "dev",
  })) {
    env[key] = join(root, name);
    mkdirSync(env[key], { recursive: true, mode: 0o700 });
  }
  return env;
}

// 2 つ目のプロセスが、利用者の起動中の Reader に本を渡さないようにする。
if (!process.env.HAYATE_MEASURE_RUN) {
  // D-Bus のログと、測定結果の JSON Lines を別々に出す。
  const result = spawnSync("dbus-run-session", [
    "--", "sh", "-c", 'exec "$@" >&3 3>&-', "sh", process.execPath, ...process.argv.slice(1),
  ], { env: { ...isolatedEnv(join(run, "bus")), HAYATE_MEASURE_RUN: run }, stdio: [0, 2, 2, 1] });
  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
}

console.error(run);

const until = async (fn, timeout, pause = 15) => {
  const deadline = performance.now() + timeout;
  while (performance.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await delay(pause);
  }
  throw new Error("Timeout: " + fn);
};

const newPort = async () => {
  const server = net.createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  server.close();
  await once(server, "close");
  return port;
};

const observer = (kind) => {
  const end = (details) => { window.measurement = { ...details, end: performance.timeOrigin + performance.now() }; };
  const tick = () => {
    if (kind === "cbz") {
      const visible = [...document.querySelectorAll(".epub-content-visible iframe")].find((frame) => {
        const r = frame.getBoundingClientRect();
        return getComputedStyle(frame).visibility === "visible" && r.right > 0 && r.width > 0;
      });
      const image = visible?.contentDocument?.querySelector("img");
      if (image?.complete && image.naturalWidth > 0) {
        requestAnimationFrame(() => requestAnimationFrame(() => end({ width: image.naturalWidth })));
        return;
      }
    } else {
      const total = document.querySelector(".epub-content-visible") &&
        document.querySelector(".position-slider-wrapper .position-label:first-child")?.textContent;
      if (/^\d+$/.test(total) && Number(total) > 30) {
        end({ pages: Number(total) });
        return;
      }
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  return true;
};

async function stopReader(child, exited, label) {
  let method = "already exited";
  if (child.exitCode === null && child.signalCode === null && child.pid) {
    const sent = closeX11WindowForPid(child.pid);
    const closed = sent && await Promise.race([
      exited.then(() => true),
      delay(10_000, false, { ref: false }),
    ]);
    method = closed ? "WM_DELETE_WINDOW" : "SIGTERM";
    if (!closed) child.kill("SIGTERM");
  }
  const [code, signal] = await exited;
  console.error(`${label}: ${method}, exit code=${code}, signal=${signal}`);
}

for (const [kind, book] of Object.entries(books)) {
  const measured = [];
  for (let i = 0; i <= repetitions; i++) {
    const root = join(run, `${kind}-${i}`);
    const port = await newPort();
    const env = { ...isolatedEnv(root), WEBKIT_INSPECTOR_HTTP_SERVER: "127.0.0.1:" + port };
    const fd = openSync(root + "/app.log", "wx");
    const child = spawn(bin, [], { env, stdio: ["ignore", fd, fd] });
    const exited = once(child, "exit");
    exited.catch(() => {});
    let session;
    try {
      session = await until(() => {
        if (child.exitCode !== null || child.signalCode !== null) {
          throw new Error(`Reader exited: ${child.exitCode ?? child.signalCode}`);
        }
        return connect(port).catch(() => false);
      }, 30_000, 30);
      await until(() => session.evaluate('Boolean(document.querySelector(".open-button"))').catch(() => false), 15_000, 30);
      await delay(450);
      await session.evaluate("(" + observer.toString() + ")(" + JSON.stringify(kind) + ")");
      const start = performance.timeOrigin + performance.now();
      const second = spawn(bin, [book], { env, stdio: ["ignore", fd, fd] });
      const [exitCode] = await once(second, "exit");
      if (exitCode !== 0) throw new Error("Open request exit status: " + exitCode);
      const measurement = await until(() => session.evaluate("window.measurement ?? null"), 30_000, 30);
      const ms = measurement.end - start;
      if (i > 0) measured.push(ms);
      console.log(JSON.stringify({ kind, i, ms, ...measurement }));
    } finally {
      try {
        if (session) await session.close();
      } finally {
        try {
          await stopReader(child, exited, `${kind}-${i}`);
          await delay(350);
        } finally {
          closeSync(fd);
        }
      }
    }
  }
  measured.sort((a, b) => a - b);
  console.log(JSON.stringify({ kind: `${kind}-median`, ms: measured[Math.floor(measured.length / 2)] }));
}
