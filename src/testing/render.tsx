// テストで hooks とコンポーネントを描く (jsdom の上で)。
//
// 画面と同じく Preact で描く (vite.config.ts の差し替えで、react の import は preact/compat に
// なる)。文言は日本語か英語を選んで渡す (I18nProvider はシステムの言語と localStorage を読むので、
// テストでは使わない)。

import { render, type ComponentChild } from "preact";
import { act } from "preact/test-utils";
import type { ReactNode } from "react";
import { I18nContext } from "../i18n/context";
import { MESSAGES, type Language } from "../i18n/core";

/** 描いたものを片付ける。afterEach で呼ぶ */
const mounted: HTMLElement[] = [];
export function cleanup() {
  for (const container of mounted.splice(0)) {
    act(() => render(null, container));
    container.remove();
  }
}

function withI18n(node: ReactNode, language: Language): ComponentChild {
  const value = { m: MESSAGES[language], language, preference: language, setPreference: () => {} };
  return <I18nContext.Provider value={value}>{node}</I18nContext.Provider>;
}

/** コンポーネントを描く。`container` の中を DOM として調べる */
export function renderComponent(node: ReactNode, language: Language = "ja") {
  const container = document.createElement("div");
  document.body.append(container);
  mounted.push(container);
  act(() => render(withI18n(node, language), container));
  return {
    container,
    rerender: (next: ReactNode) => act(() => render(withI18n(next, language), container)),
  };
}

/** フックを描いて、その返り値を `result.current` で見る */
export function renderHook<T>(hook: () => T) {
  const result = { current: undefined as unknown as T };
  function Probe() {
    result.current = hook();
    return null;
  }
  const { rerender } = renderComponent(<Probe />);
  return { result, rerender: () => rerender(<Probe />) };
}

export { act };
