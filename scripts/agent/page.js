// 人と同じようにページを操作する。クリック、文字の入力、キーを押す、待つ、画面にあるものを
// 並べる。
//
// ここのものはすべてページの中で DOM のイベントを起こすので、イベントの isTrusted は
// false になる。アプリは isTrusted を見ない。
//
// ページの中で動く関数はふつうの関数として書き、toString() で送るので、自分の外は何も
// 見えない。共有の小道具は最初の引数で届く。

/** 要素の短い説明。エラーと一覧のため */
function describe(el) {
  if (!el || el.nodeType !== 1) return String(el);
  // body と html はページ全体を説明することになる。名前で足りる
  if (el === document.body || el === document.documentElement) return el.localName;
  let text = el.localName;
  if (el.id) text += `#${el.id}`;
  const classes = [...el.classList].slice(0, 3);
  if (classes.length > 0) text += `.${classes.join(".")}`;
  const label =
    el.getAttribute("aria-label") ||
    el.getAttribute("title") ||
    (el.innerText ?? el.textContent ?? "").trim().replace(/\s+/g, " ");
  if (label) text += ` "${label.length > 40 ? `${label.slice(0, 40)}…` : label}"`;
  return text;
}

/** 要素のセレクタ。id を持ついちばん近い祖先を起点にする */
function selectorOf(el) {
  const parts = [];
  let node = el;
  while (node && node.nodeType === 1 && node !== document.body) {
    if (node.id) {
      parts.unshift(`#${CSS.escape(node.id)}`);
      return parts.join(" > ");
    }
    let part = node.localName;
    const classes = [...node.classList].filter((c) => /^[a-z][\w-]*$/i.test(c)).slice(0, 2);
    if (classes.length > 0) part += `.${classes.join(".")}`;
    const parent = node.parentElement;
    if (parent && [...parent.children].filter((c) => c.matches(part)).length > 1) {
      part += `:nth-child(${[...parent.children].indexOf(node) + 1})`;
    }
    parts.unshift(part);
    node = parent;
  }
  return ["body", ...parts].join(" > ");
}

/** (x, y) でのマウスのクリックのイベントを、ブラウザと同じ順に起こす */
function fire(el, x, y) {
  const init = {
    bubbles: true,
    cancelable: true,
    composed: true,
    clientX: x,
    clientY: y,
    button: 0,
    view: window,
  };
  const pointer = { ...init, pointerId: 1, pointerType: "mouse", isPrimary: true };
  el.dispatchEvent(new PointerEvent("pointerdown", { ...pointer, buttons: 1 }));
  el.dispatchEvent(new MouseEvent("mousedown", { ...init, buttons: 1 }));
  const focusable = el.closest("button, a[href], input, select, textarea, [tabindex]");
  if (focusable) focusable.focus({ preventScroll: true });
  el.dispatchEvent(new PointerEvent("pointerup", pointer));
  el.dispatchEvent(new MouseEvent("mouseup", init));
  el.dispatchEvent(new MouseEvent("click", { ...init, detail: 1 }));
}

const HELPERS = `{ describe: ${describe}, selectorOf: ${selectorOf}, fire: ${fire} }`;

/** ページの中で fn(helpers, ...args) を呼ぶ */
function run(session, fn, ...args) {
  const list = args.map((arg) => JSON.stringify(arg ?? null)).join(", ");
  return session.evaluate(`(${fn})(${HELPERS}${list ? `, ${list}` : ""})`);
}

/**
 * 要素の真ん中をクリックする。人と同じく、要素が現れ、大きさを持ち、覆いが外れるまで
 * (`timeoutMs` まで) 待つ。閉じていくパネルの覆いが、移り変わりの間はまだ上に
 * 残っていることがある。`force` なら、何かが点を覆っていてもクリックする。
 */
export async function click(session, selector, { force = false, timeoutMs = 5_000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const result = await run(
      session,
      (h, selector, force) => {
        const el = document.querySelector(selector);
        if (!el) return { reason: `Not found: ${selector}` };
        el.scrollIntoView({ block: "center", inline: "center" });
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) return { reason: `Not displayed: ${selector}` };
        const x = r.left + r.width / 2;
        const y = r.top + r.height / 2;
        const top = document.elementFromPoint(x, y);
        if (!force && top && top !== el && !el.contains(top)) {
          return { reason: `Covered: ${selector} is under ${h.describe(top)}` };
        }
        h.fire(el, x, y);
        return { clicked: h.describe(el) };
      },
      selector,
      force,
    );
    if (result.clicked) return result.clicked;
    if (Date.now() >= deadline) throw new Error(result.reason);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** 点 (x, y) をクリックする。そこでいちばん上にあるものが受け取る */
export function clickAt(session, x, y) {
  return run(
    session,
    (h, x, y) => {
      const el = document.elementFromPoint(x, y);
      if (!el) throw new Error(`Nothing at (${x}, ${y})`);
      h.fire(el, x, y);
      return h.describe(el);
    },
    x,
    y,
  );
}

/**
 * input・textarea・select の値を設定し、input と change を起こして、React に
 * 伝わるようにする。チェックボックスには click を使う。
 */
export function fill(session, selector, value) {
  return run(
    session,
    (h, selector, value) => {
      const el = document.querySelector(selector);
      if (!el) throw new Error(`Not found: ${selector}`);
      if (el.type === "checkbox" || el.type === "radio") {
        throw new Error(`Use click to toggle a checkbox: ${selector}`);
      }
      const proto =
        el instanceof HTMLSelectElement
          ? HTMLSelectElement.prototype
          : el instanceof HTMLTextAreaElement
            ? HTMLTextAreaElement.prototype
            : HTMLInputElement.prototype;
      el.focus();
      // プロトタイプの setter を使い、React が覚えている前の値に変更を
      // 飲み込まれないようにする
      Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
      if (el instanceof HTMLSelectElement && el.value !== value) {
        throw new Error(`No such option: ${value}`);
      }
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return h.describe(el);
    },
    selector,
    value,
  );
}

/**
 * キーを押して離す。選んだ要素か、フォーカスのあるものに。修飾キーは { shift, ctrl, alt,
 * meta }。
 */
export function press(session, key, { selector = null, shift = false, ctrl = false, alt = false, meta = false } = {}) {
  return run(
    session,
    (h, key, selector, modifiers) => {
      const target = selector ? document.querySelector(selector) : document.activeElement ?? document.body;
      if (!target) throw new Error(`Not found: ${selector}`);
      const init = { key, bubbles: true, cancelable: true, composed: true, ...modifiers };
      const notPrevented = target.dispatchEvent(new KeyboardEvent("keydown", init));
      target.dispatchEvent(new KeyboardEvent("keyup", init));
      return { target: h.describe(target), defaultPrevented: !notPrevented };
    },
    key,
    selector,
    { shiftKey: shift, ctrlKey: ctrl, altKey: alt, metaKey: meta },
  );
}

/**
 * 式が真になるまで待ち、その値を返す。時間切れなら、最後に見た値とともに失敗する。
 * @param {import('./inspector.js').Session} session
 * @param {string} expression
 */
export async function waitFor(session, expression, { timeoutMs = 10_000, intervalMs = 100 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last;
  for (;;) {
    try {
      last = await session.evaluate(expression);
      if (last) return last;
    } catch (err) {
      last = err;
    }
    if (Date.now() >= deadline) {
      const detail = last instanceof Error ? last.message : JSON.stringify(last);
      throw new Error(`Not truthy after ${timeoutMs}ms: ${expression} (last value: ${detail})`);
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

/** 現在の見開きか、縦に続けて読む表示のページ。差し替え中の古い見開きは含めない。 */
export const READING_FRAMES = `[...document.querySelectorAll(
  '.epub-content [data-active-chapter-view] iframe, .epub-content .scroll-page iframe'
)]`;

/** iframe が作られた直後の about:blank も complete を返すので、章の文書かどうかも確かめる。 */
export const CHAPTER_LOADED = `(frame) => {
  const doc = frame?.contentDocument;
  return !!doc?.body && doc.readyState === 'complete' && doc.URL === frame.src;
}`;

export const REMEMBER_BOOK_FRAMES = "window.e2eFramesBefore = new WeakSet(document.querySelectorAll('.epub-content iframe'))";

/** 表示中のページに、実際の章の文書が揃うまで待つ。afterOpen を使うときは先に枠を覚えておく。 */
export function waitForBookView(session, { title, afterOpen = false, minTextLength = 0, allowError = false, timeoutMs = 30_000 } = {}) {
  return waitFor(session, `(() => {
    if (${allowError} && document.querySelector('.error-message')) return true;
    if (!document.querySelector('.epub-content-visible')) return false;
    if (${title === undefined ? "false" : `document.querySelector('.book-title')?.textContent !== ${JSON.stringify(title)}`}) return false;
    const scroll = document.querySelector('.epub-content .scroll-view')?.getBoundingClientRect();
    const frames = ${READING_FRAMES}.filter((frame) => {
      const rect = frame.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && getComputedStyle(frame).visibility === 'visible'
        && (!scroll || (rect.bottom > scroll.top && rect.top < scroll.bottom));
    });
    const ready = (frame) => (${CHAPTER_LOADED})(frame)
      && (!${afterOpen} || !window.e2eFramesBefore?.has(frame));
    if (frames.length === 0 || !(scroll ? frames.some(ready) : frames.every(ready))) return false;
    return ${minTextLength} === 0 || frames.filter(ready)
      .some((frame) => frame.contentDocument.body.innerText.trim().length >= ${minTextLength});
  })()`, { timeoutMs });
}

/**
 * 画面の見出しと操作できるもの。それぞれのセレクタ付き。スクリーンショット無しで、何を
 * クリックできるかを知る方法。
 */
export function outline(session, { limit = 200 } = {}) {
  return run(
    session,
    (h, limit) => {
      const targets = document.querySelectorAll(
        "h1, h2, h3, button, a[href], input, select, textarea, [role=button], [role=dialog], dialog, iframe, img, [tabindex]",
      );
      const lines = [];
      for (const el of targets) {
        const visible = el.checkVisibility
          ? el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
          : el.getClientRects().length > 0;
        if (!visible) continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        const notes = [];
        if (el.disabled) notes.push("disabled");
        if (el.type === "checkbox" || el.type === "radio") notes.push(el.checked ? "checked" : "unchecked");
        else if ("value" in el && typeof el.value === "string" && el.localName !== "button" && el.value) {
          notes.push(`value=${JSON.stringify(el.value.slice(0, 60))}`);
        }
        const x = r.left + r.width / 2;
        const y = r.top + r.height / 2;
        const inView = x >= 0 && y >= 0 && x < innerWidth && y < innerHeight;
        if (!inView) notes.push("off screen");
        else {
          const top = document.elementFromPoint(x, y);
          if (top && top !== el && !el.contains(top) && !top.contains(el)) notes.push("covered");
        }
        const suffix = notes.length > 0 ? `  [${notes.join(", ")}]` : "";
        lines.push(`${h.describe(el)}  → ${h.selectorOf(el)}${suffix}`);
        if (lines.length >= limit) {
          lines.push(`… (stopped at ${limit})`);
          break;
        }
      }
      return lines.join("\n");
    },
    limit,
  );
}

/**
 * ページがまだ答えるか。アプリが終わった、ページのつなぎが閉じた、5 秒たっても答えが無い、のどれかなら
 * false。E2E が、前の試験の失敗でアプリや page を失ったかを、次の試験の前に見分けるために使う。
 * @param {import('./inspector.js').Session | undefined} session
 */
export async function isPageAlive(session, timeoutMs = 5_000) {
  if (!session) return false;
  let timer;
  try {
    await Promise.race([
      session.evaluate("1"),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("no answer")), timeoutMs); }),
    ]);
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * コンソールの知らせを集め始める。これを呼ぶ前に出したものも含む。stop() で終わる。
 * @param {import('./inspector.js').Session} session
 */
export async function watchConsole(session) {
  const messages = [];
  const stop = await session.watchConsole((message) => messages.push(message));
  return { messages, stop };
}
