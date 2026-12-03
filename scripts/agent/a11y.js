#!/usr/bin/env node
// 動いているアプリの画面を、アクセシビリティの面から点検する (node scripts/agent/a11y.js help)。
//
// - `contrast`: 画面に見えている文字・アイコン・入力欄の境界のコントラスト比 (WCAG 2.2 の AA。
//   文字 4.5:1、大きな文字と UI の部品 3:1) を、描かれた (computed) 色から求める。背景は祖先の
//   色と不透明度を下から重ねて求める (グラデーションと画像は求められず、印を付ける)。
// - `focus`: 範囲の中のフォーカスできる要素に順にフォーカスを移し、フォーカスの輪が見えるか
//   (outline か box-shadow があり、色が背景と 3:1 以上離れているか) を調べる。
// - `names`: 範囲の中の操作できる要素の role・名前・状態を、DOM の属性から (WAI-ARIA と HTML-AAM の
//   名前の求め方の近似で) 一覧にする。実際の読み上げの名前は at-spi で見る (HAYATE_AT_SPI=1)。
// - `forced`: 強制色 (forced-colors: active) のおおよその見え方を再現する (WebKitGTK では有効にできない)。
// - `theme`: 画面の色を用意したテーマ (light・dark・sepia) か自作の色に切り替える (表示の設定は変えず、
//   画面の CSS の変数だけを今の文書に直接足す。点検のためで、設定のファイルには書かない)。
//
// ページの中で動く関数はふつうの関数として書き、toString() で送るので、自分の外は何も見えない。
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { connectApp } from "./app.js";
import { derivePalette, isDarkBackground } from "../../src/theme/colors.ts";

export const BUILTIN = {
  light: { background: "#ffffff", text: "#1a1a1a", link: "#2b6cd4" },
  dark: { background: "#1a1a1a", text: "#e0e0e0", link: "#5aa9ff" },
  sepia: { background: "#f4ecd8", text: "#5b4636", link: "#8b6914" },
};

/** ページの中。範囲の中の見える文字とアイコンの前景・背景・比を求める */
export function pageContrast(scopeSelector) {
  const calm = document.createElement("style");
  // transition の途中の色を測らない
  calm.textContent = "*, *::before, *::after { transition: none !important; animation: none !important; }";
  document.head.append(calm);
  try {
    return measure(scopeSelector);
  } finally {
    calm.remove();
  }
  function measure(scopeSelector) {
  const parse = (text) => {
    const nums = text.match(/-?\d*\.?\d+(?:e-?\d+)?/g)?.map(Number) ?? [];
    if (text.startsWith("color(")) return [nums[0] * 255, nums[1] * 255, nums[2] * 255, nums[3] ?? 1];
    return [nums[0], nums[1], nums[2], nums[3] ?? 1];
  };
  const lum = ([r, g, b]) => {
    const [x, y, z] = [r, g, b].map((c) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * x + 0.7152 * y + 0.0722 * z;
  };
  const ratio = (a, b) => {
    const [hi, lo] = [lum(a), lum(b)].sort((p, q) => q - p);
    return (hi + 0.05) / (lo + 0.05);
  };
  const hex = ([r, g, b]) => `#${[r, g, b].map((c) => Math.round(c).toString(16).padStart(2, "0")).join("")}`;
  const over = (back, [r, g, b], alpha) => back.map((c, i) => c * (1 - alpha) + [r, g, b][i] * alpha);
  const label = (el) => {
    let text = el.localName;
    if (el.id) text += `#${el.id}`;
    const classes = [...el.classList].slice(0, 2);
    if (classes.length > 0) text += `.${classes.join(".")}`;
    return text;
  };
  /** 要素の背後の色。祖先の背景と不透明度を、根から順に重ねる */
  const backdrop = (el) => {
    const chain = [];
    for (let node = el; node; node = node.parentElement) chain.unshift(node);
    let back = [255, 255, 255];
    let opacity = 1;
    let unknown = null;
    for (const node of chain) {
      const style = getComputedStyle(node);
      opacity *= Number(style.opacity);
      const [r, g, b, a] = parse(style.backgroundColor);
      if (a > 0) back = over(back, [r, g, b], a * opacity);
      if (style.backgroundImage !== "none") unknown = style.backgroundImage.slice(0, 40);
    }
    return { back, opacity, unknown };
  };
  const scope = document.querySelector(scopeSelector);
  if (!scope) return { error: `no such scope: ${scopeSelector}` };
  const out = [];
  const visible = (el) => {
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return false;
    for (let node = el; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden") return false;
    }
    return true;
  };
  const all = [scope, ...scope.querySelectorAll("*")];
  for (const el of all) {
    if (!visible(el)) continue;
    const style = getComputedStyle(el);
    const ownText = [...el.childNodes]
      .filter((n) => n.nodeType === 3)
      .map((n) => n.textContent.trim())
      .join(" ")
      .trim();
    const { back, opacity, unknown } = backdrop(el);
    if (ownText) {
      const [r, g, b, a] = parse(style.color);
      const fg = over(back, [r, g, b], a * opacity);
      const size = parseFloat(style.fontSize);
      const weight = Number(style.fontWeight) || (style.fontWeight === "bold" ? 700 : 400);
      const large = size >= 24 || (size >= 18.66 && weight >= 700);
      const value = ratio(fg, back);
      out.push({
        kind: "text",
        el: label(el),
        text: ownText.slice(0, 28),
        fg: hex(fg),
        bg: hex(back),
        ratio: Math.round(value * 100) / 100,
        need: large ? 3 : 4.5,
        size,
        weight,
        pass: value >= (large ? 3 : 4.5),
        note: unknown ? `背景に ${unknown}` : "",
      });
    }
    // アイコン (svg の線と塗り)
    if (el.localName === "svg") {
      const st = getComputedStyle(el);
      const paint = [st.stroke, st.fill].find((p) => p && p !== "none" && !p.startsWith("url"));
      if (paint) {
        const [r, g, b, a] = parse(paint);
        const fg = over(back, [r, g, b], a * opacity);
        const value = ratio(fg, back);
        out.push({
          kind: "icon",
          el: label(el.parentElement ?? el),
          text: el.parentElement?.getAttribute("aria-label")?.slice(0, 28) ?? "",
          fg: hex(fg),
          bg: hex(back),
          ratio: Math.round(value * 100) / 100,
          need: 3,
          pass: value >= 3,
          note: unknown ? `背景に ${unknown}` : "",
        });
      }
    }
    // 入力欄・選択・スライダーなど、境界で見つけてもらう部品の枠
    if (el.matches("input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=color]), select, textarea")) {
      const [r, g, b, a] = parse(style.borderTopColor);
      const own = over(backdrop(el.parentElement).back, [r, g, b], a);
      const value = ratio(own, backdrop(el.parentElement).back);
      out.push({
        kind: "boundary",
        el: label(el),
        text: el.getAttribute("aria-label")?.slice(0, 28) ?? "",
        fg: hex(own),
        bg: hex(backdrop(el.parentElement).back),
        ratio: Math.round(value * 100) / 100,
        need: 3,
        pass: parseFloat(style.borderTopWidth) > 0 && value >= 3,
        note: parseFloat(style.borderTopWidth) > 0 ? "" : "枠なし",
      });
    }
  }
  return out;
  }
}

/** ページの中。範囲の中のフォーカスできる要素に順にフォーカスを移し、輪の見え方を測る */
export function pageFocus(scopeSelector) {
  const calm = document.createElement("style");
  calm.textContent = "*, *::before, *::after { transition: none !important; animation: none !important; }";
  document.head.append(calm);
  try {
    return measure(scopeSelector);
  } finally {
    calm.remove();
  }
  function measure(scopeSelector) {
  const parse = (text) => {
    const nums = text.match(/-?\d*\.?\d+(?:e-?\d+)?/g)?.map(Number) ?? [];
    return [nums[0], nums[1], nums[2], nums[3] ?? 1];
  };
  const lum = ([r, g, b]) => {
    const [x, y, z] = [r, g, b].map((c) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * x + 0.7152 * y + 0.0722 * z;
  };
  const ratio = (a, b) => {
    const [hi, lo] = [lum(a), lum(b)].sort((p, q) => q - p);
    return (hi + 0.05) / (lo + 0.05);
  };
  const over = (back, [r, g, b], alpha) => back.map((c, i) => c * (1 - alpha) + [r, g, b][i] * alpha);
  const backdrop = (el) => {
    const chain = [];
    for (let node = el; node; node = node.parentElement) chain.unshift(node);
    let back = [255, 255, 255];
    for (const node of chain) {
      const [r, g, b, a] = parse(getComputedStyle(node).backgroundColor);
      if (a > 0) back = over(back, [r, g, b], a);
    }
    return back;
  };
  const label = (el) => {
    let text = el.localName;
    if (el.id) text += `#${el.id}`;
    const classes = [...el.classList].slice(0, 2);
    if (classes.length > 0) text += `.${classes.join(".")}`;
    const name = el.getAttribute("aria-label") || (el.textContent ?? "").trim().replace(/\s+/g, " ");
    return name ? `${text} "${name.slice(0, 24)}"` : text;
  };
  const scope = document.querySelector(scopeSelector);
  if (!scope) return { error: `no such scope: ${scopeSelector}` };
  const focusable = [...scope.querySelectorAll("a[href], button, input, select, textarea, [tabindex]")].filter((el) => {
    if (el.disabled || el.tabIndex < 0 && !el.matches("[tabindex='-1']")) return false;
    if (el.closest("[inert]")) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && getComputedStyle(el).visibility !== "hidden";
  });
  const before = document.activeElement;
  const out = [];
  for (const el of focusable) {
    el.focus({ preventScroll: true });
    if (document.activeElement !== el) {
      out.push({ el: label(el), visible: false, note: "フォーカスできない" });
      continue;
    }
    const style = getComputedStyle(el);
    const focusVisible = el.matches(":focus-visible");
    const outlineWidth = parseFloat(style.outlineWidth);
    const hasOutline = style.outlineStyle !== "none" && outlineWidth > 0;
    const shadow = style.boxShadow !== "none" ? style.boxShadow : "";
    const back = backdrop(el.parentElement ?? el);
    let value = null;
    if (hasOutline) {
      const [r, g, b, a] = parse(style.outlineColor);
      value = ratio(over(back, [r, g, b], a), back);
    }
    out.push({
      el: label(el),
      focusVisible,
      outline: hasOutline ? `${style.outlineWidth} ${style.outlineStyle} ${style.outlineColor} +${style.outlineOffset}` : "なし",
      shadow,
      ratio: value === null ? null : Math.round(value * 100) / 100,
      visible: focusVisible && ((hasOutline && value >= 3) || shadow !== ""),
    });
  }
  if (before instanceof HTMLElement) before.focus({ preventScroll: true });
  else if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  return out;
  }
}

/** ページの中。操作できる要素の role・名前・状態の近似 */
export function pageNames(scopeSelector) {
  const scope = document.querySelector(scopeSelector);
  if (!scope) return { error: `no such scope: ${scopeSelector}` };
  const implicitRole = (el) => {
    const explicit = el.getAttribute("role");
    if (explicit) return explicit;
    switch (el.localName) {
      case "button": return "button";
      case "a": return el.hasAttribute("href") ? "link" : "";
      case "select": return "combobox";
      case "textarea": return "textbox";
      case "dialog": return "dialog";
      case "nav": return "navigation";
      case "aside": return "complementary";
      case "main": return "main";
      case "header": return "banner";
      case "footer": return "contentinfo";
      case "ul": case "ol": return "list";
      case "li": return "listitem";
      case "h1": case "h2": case "h3": case "h4": return "heading";
      case "input": {
        const type = el.type;
        if (type === "checkbox") return "checkbox";
        if (type === "radio") return "radio";
        if (type === "range") return "slider";
        if (type === "search") return "searchbox";
        if (type === "color") return "(color)";
        return "textbox";
      }
      default: return "";
    }
  };
  const textOf = (el, seen = new Set()) => {
    if (seen.has(el)) return "";
    seen.add(el);
    let text = "";
    for (const node of el.childNodes) {
      if (node.nodeType === 3) text += node.textContent;
      else if (node.nodeType === 1) {
        if (node.getAttribute("aria-hidden") === "true") continue;
        const style = getComputedStyle(node);
        if (style.display === "none" || style.visibility === "hidden") continue;
        text += ` ${node.getAttribute("aria-label") ?? textOf(node, seen)} `;
      }
    }
    return text.replace(/\s+/g, " ").trim();
  };
  const nameOf = (el) => {
    const labelledby = el.getAttribute("aria-labelledby");
    if (labelledby) {
      return labelledby
        .split(/\s+/)
        .map((id) => document.getElementById(id))
        .filter(Boolean)
        .map((n) => textOf(n))
        .join(" ");
    }
    const aria = el.getAttribute("aria-label");
    if (aria) return aria;
    if (el.labels && el.labels.length > 0) return [...el.labels].map((l) => textOf(l)).join(" ");
    if (["button", "a"].includes(el.localName) || ["button", "tab", "radio", "link", "menuitem", "heading"].includes(el.getAttribute("role") ?? "")) {
      return textOf(el);
    }
    if (el.localName.startsWith("h")) return textOf(el);
    return el.getAttribute("title") ?? "";
  };
  const states = (el) =>
    [
      "aria-pressed", "aria-selected", "aria-expanded", "aria-checked", "aria-current",
      "aria-controls", "aria-haspopup", "aria-modal", "aria-live", "aria-valuetext", "aria-valuenow",
      "aria-disabled", "aria-busy", "aria-describedby", "aria-description", "aria-keyshortcuts", "aria-orientation",
    ]
      .filter((a) => el.hasAttribute(a))
      .map((a) => `${a.slice(5)}=${el.getAttribute(a)}`)
      .concat(el.matches("input[type=range]") ? [`value=${el.value}`, `min=${el.min}`, `max=${el.max}`] : [])
      .concat(el.matches("input[type=checkbox], input[type=radio]") ? [`checked=${el.checked}`] : [])
      .concat(el.disabled ? ["disabled"] : [])
      .concat(el.closest("[inert]") ? ["inert"] : [])
      .join(" ");
  const selector =
    "button, a[href], input, select, textarea, [role], [tabindex], h1, h2, h3, h4, nav, aside, main, header, footer, ul, ol, iframe, [aria-live]";
  const out = [];
  for (const el of [scope, ...scope.querySelectorAll(selector)]) {
    if (el.getAttribute("aria-hidden") === "true") continue;
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") continue;
    if (rect.width === 0 && rect.height === 0 && !el.matches("[role=status], [role=alert], [aria-live]")) continue;
    const role = implicitRole(el);
    if (!role && !el.matches("iframe, [tabindex], [aria-live]")) continue;
    let id = el.localName;
    if (el.id) id += `#${el.id}`;
    const classes = [...el.classList].slice(0, 2);
    if (classes.length > 0) id += `.${classes.join(".")}`;
    out.push({ el: id, role: role || "(none)", name: nameOf(el).slice(0, 60), states: states(el) });
  }
  return out;
}

/**
 * ページの中。強制色 (forced-colors: active) のおおよその見え方を再現する (`on`)・元に戻す (`off`)。
 * この環境 (Linux の WebKitGTK) では強制色を有効にできないので、次の 2 つで近似する。ブラウザ
 * そのものの上書きではなく、実機の確認の代わりにはならない。
 * 1. スタイルシートの `@media (forced-colors: active)` の中の規則を外して、そのまま当てる。
 * 2. ブラウザが強制色で行う上書きを、見えている要素に直接当てる (作者が書いた色を、システムの色
 *    (CanvasText・Canvas・ButtonText・Highlight) に置き換え、影とグラデーションを外す。作者が
 *    システムの色を書いたものと `forced-color-adjust: none` の要素は、そのまま)。
 * 章の iframe の中の文書にも同じことをする。再現はその時点の見た目だけ (ポインタを乗せる・押すと
 * いった状態の変化は追わない。状態を作ってからもう一度 `on`)。
 */
export function pageForced(mode) {
  const KEY = "__a11yForced";
  const documents = () => [document, ...[...document.querySelectorAll("iframe")].map((f) => f.contentDocument).filter(Boolean)];
  const restore = (doc) => {
    doc.getElementById("a11y-forced-rules")?.remove();
    const saved = doc[KEY] ?? [];
    for (const [el, prop, value, priority] of saved.reverse()) {
      if (value) el.style.setProperty(prop, value, priority);
      else el.style.removeProperty(prop);
    }
    doc[KEY] = [];
  };
  if (mode === "off") {
    for (const doc of documents()) restore(doc);
    return "off";
  }
  let forced = 0;
  for (const doc of documents()) {
    restore(doc);
    // `@media (forced-colors: active) { … }` の中身を、<style> の原文から取り出す。CSSOM は使わない
    // (WebKitGTK は forced-color-adjust を知らず、規則から落としてしまう)。forced-color-adjust: none は
    // 同じ意味の自分用の変数 (--forced-color-adjust) に書き換えて、下で読む
    const rules = [];
    for (const sheet of doc.querySelectorAll("style")) {
      const text = sheet.textContent ?? "";
      for (let at = text.indexOf("@media (forced-colors: active)"); at !== -1; at = text.indexOf("@media (forced-colors: active)", at + 1)) {
        const open = text.indexOf("{", at);
        let depth = 0;
        let end = open;
        for (; end < text.length; end += 1) {
          if (text[end] === "{") depth += 1;
          else if (text[end] === "}" && --depth === 0) break;
        }
        rules.push(text.slice(open + 1, end).replaceAll("forced-color-adjust:", "--forced-color-adjust:"));
      }
    }
    const style = doc.createElement("style");
    style.id = "a11y-forced-rules";
    // transition の途中の色を写さない
    style.textContent = `*, *::before, *::after { transition: none !important; animation: none !important; }\n${rules.join("\n")}`;
    (doc.head ?? doc.documentElement).append(style);
    const win = doc.defaultView;
    // システムの色が、この環境でどの色になるか
    const probe = doc.createElement("span");
    doc.body.append(probe);
    const resolve = (keyword) => {
      probe.style.color = keyword;
      return win.getComputedStyle(probe).color;
    };
    const system = new Set(
      ["Canvas", "CanvasText", "ButtonFace", "ButtonText", "ButtonBorder", "Highlight", "HighlightText", "GrayText", "LinkText"].map(resolve),
    );
    probe.remove();
    doc[KEY] = [];
    const force = (el, prop, value) => {
      doc[KEY].push([el, prop, el.style.getPropertyValue(prop), el.style.getPropertyPriority(prop)]);
      el.style.setProperty(prop, value, "important");
      forced += 1;
    };
    const alpha = (c) => (c.startsWith("rgba") ? Number(c.match(/[\d.]+(?=\))/)[0]) : 1);
    for (const el of doc.querySelectorAll("*")) {
      const st = win.getComputedStyle(el);
      if (st.getPropertyValue("--forced-color-adjust").trim() === "none" || st.display === "none") continue;
      if (!system.has(st.color)) force(el, "color", "CanvasText");
      if (alpha(st.backgroundColor) > 0 && !system.has(st.backgroundColor) && !el.closest("svg")) {
        // 強制色の背景は Canvas。ボタンの面 (button) は ButtonFace
        force(el, "background-color", el.matches("button, input, select, textarea") ? "ButtonFace" : "Canvas");
      }
      for (const side of ["top", "right", "bottom", "left"]) {
        if (parseFloat(st[`border-${side}-width`]) > 0 && st[`border-${side}-style`] !== "none" && !system.has(st[`border-${side}-color`])) {
          force(el, `border-${side}-color`, "ButtonText");
        }
      }
      if (st.outlineStyle !== "none" && parseFloat(st.outlineWidth) > 0 && !system.has(st.outlineColor)) force(el, "outline-color", "Highlight");
      if (st.boxShadow !== "none") force(el, "box-shadow", "none");
      if (st.textShadow !== "none") force(el, "text-shadow", "none");
      if (st.backgroundImage !== "none" && !st.backgroundImage.startsWith("url(")) force(el, "background-image", "none");
      if (el instanceof win.SVGElement && el.closest("svg") && st.stroke !== "none" && !system.has(st.stroke)) force(el, "stroke", "currentColor");
      if (el instanceof win.SVGElement && el.closest("svg") && st.fill !== "none" && !st.fill.startsWith("url") && !system.has(st.fill)) force(el, "fill", "currentColor");
    }
  }
  return `on (${forced} overrides)`;
}

/**
 * 今の文書の色を、用意したテーマか自作の色 (`custom:#背景,#文字,#リンク`) にする。useTheme.ts と同じに、
 * `data-theme` と (自作のときは) 色から求めた CSS の変数を直接足す。設定のファイルには書かない
 * @param {import("./inspector.js").Session} session
 * @param {string} spec
 */
export async function applyTheme(session, spec) {
  const custom = spec.startsWith("custom:");
  const colors = custom
    ? (([background, text, link]) => ({ background, text, link }))(spec.slice(7).split(","))
    : BUILTIN[spec];
  if (!colors) throw new Error(`unknown theme: ${spec}`);
  const palette = derivePalette(colors);
  const dark = isDarkBackground(colors.background);
  await session.evaluate(`(() => {
    const root = document.documentElement;
    root.setAttribute("data-theme", ${JSON.stringify(custom ? "custom" : spec)});
    for (const [name, value] of Object.entries(${JSON.stringify(palette)})) {
      if (${custom}) root.style.setProperty(name, value); else root.style.removeProperty(name);
    }
    root.style.colorScheme = ${JSON.stringify(custom ? (dark ? "dark" : "light") : "")};
    return true;
  })()`);
  return colors;
}

export function table(rows, columns) {
  const widths = columns.map((c) => Math.max(c.length, ...rows.map((r) => String(r[c] ?? "").length)));
  const line = (cells) => cells.map((cell, i) => String(cell).padEnd(widths[i])).join("  ");
  return [line(columns), line(widths.map((w) => "-".repeat(w))), ...rows.map((r) => line(columns.map((c) => r[c] ?? "")))].join("\n");
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      scope: { type: "string", default: "body" },
      all: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      // 読んでいる間は、ツールバーのボタンもスライダーも隠れる。調べる前にポインタを動かして出す
      wake: { type: "string", default: "top" },
    },
  });
  const [command, ...rest] = positionals;
  if (!command || command === "help") {
    console.log(`Usage: node scripts/agent/a11y.js <command> [--scope <selector>] [--all] [--json]
  contrast     contrast of the visible text, icons and input borders in the scope (failures only, --all for all)
  focus        whether each focusable element in the scope gets a visible focus ring
  names        role, name and state of the interactive elements in the scope
  --wake top|bottom|none   move the pointer first so the toolbar (top) or the slider (bottom) shows (default top)
  forced [on|off]          approximate forced-colors: active (WebKitGTK cannot turn it on): apply the
                           @media (forced-colors: active) rules and the browser's colour overrides by hand
  theme <light|dark|sepia|custom:#bg,#text,#link>
               switch the colours of the current document (for the audit only)`);
    return;
  }
  const session = await connectApp();
  try {
    if (command === "forced") {
      console.log(await session.evaluate(`(${pageForced.toString()})(${JSON.stringify(rest[0] === "off" ? "off" : "on")})`));
      return;
    }
    if (command === "theme") {
      await applyTheme(session, rest[0] ?? "light");
      console.log(`theme: ${rest[0] ?? "light"}`);
      return;
    }
    const fn = { contrast: pageContrast, focus: pageFocus, names: pageNames }[command];
    if (!fn) throw new Error(`unknown command: ${command}`);
    if (values.wake !== "none") {
      const y = values.wake === "bottom" ? "window.innerHeight - 10" : "10";
      await session.evaluate(`window.dispatchEvent(new MouseEvent("mousemove", { clientX: 200, clientY: ${y} })); true`);
      // 出入りは 0.3 秒の transition。途中の値を測らない
      await new Promise((resolve) => setTimeout(resolve, 600));
    }
    const result = await session.evaluate(`(${fn.toString()})(${JSON.stringify(values.scope)})`);
    if (values.json) {
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    if (result?.error) throw new Error(result.error);
    if (command === "contrast") {
      const rows = values.all ? result : result.filter((r) => !r.pass);
      console.log(`${result.length} items, ${result.filter((r) => !r.pass).length} below AA (${values.scope})`);
      if (rows.length > 0) console.log(table(rows, ["kind", "el", "text", "fg", "bg", "ratio", "need", "size", "note"]));
    } else if (command === "focus") {
      const rows = values.all ? result : result.filter((r) => !r.visible);
      console.log(`${result.length} focusable, ${result.filter((r) => !r.visible).length} without a visible ring (${values.scope})`);
      if (rows.length > 0) console.log(table(rows, ["el", "focusVisible", "outline", "shadow", "ratio", "note"]));
    } else {
      console.log(table(result, ["el", "role", "name", "states"]));
    }
  } finally {
    await session.close();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
