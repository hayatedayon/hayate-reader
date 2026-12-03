// 「1 つだけ選ぶ」ボタンの並び (role="radiogroup")。WAI-ARIA のラジオの作法を足す。
//
// role="radio" は、選んでいるものだけが Tab で止まり、ほかへは矢印キーで動いて、動いた先を選ぶ、
// という操作を約束する。読み上げの利用者はその操作を期待して矢印を押すので、約束を守る。
// 子のボタン (role="radio"・aria-checked) はそのまま渡し、tabindex は描いたあとにここで付ける
// (子は選んだ状態だけを持ち、並びの作法を知らなくてよい)。選んでいるものが無ければ、先頭が止まれる。

import { useLayoutEffect, useRef, type HTMLAttributes, type KeyboardEvent, type ReactNode } from "react";

interface RadioGroupProps extends Omit<HTMLAttributes<HTMLDivElement>, "role" | "onKeyDown"> {
  children: ReactNode;
}

const RADIOS = '[role="radio"]:not(:disabled)';

export function RadioGroup({ children, ...rest }: RadioGroupProps) {
  const ref = useRef<HTMLDivElement>(null);

  // 描くたびに付け直す (選ぶものが変わるので)。Preact が管理する属性ではない
  useLayoutEffect(() => {
    const radios = [...(ref.current?.querySelectorAll<HTMLElement>(RADIOS) ?? [])];
    const checked = radios.find((radio) => radio.getAttribute("aria-checked") === "true") ?? radios[0];
    for (const radio of radios) radio.tabIndex = radio === checked ? 0 : -1;
  });

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const keys = ["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp", "Home", "End"];
    if (!keys.includes(e.key)) return;
    const radios = [...(ref.current?.querySelectorAll<HTMLElement>(RADIOS) ?? [])];
    const at = radios.indexOf(document.activeElement as HTMLElement);
    if (at < 0 || radios.length === 0) return;
    const forward = e.key === "ArrowRight" || e.key === "ArrowDown";
    const to =
      e.key === "Home" ? 0 : e.key === "End" ? radios.length - 1 : (at + (forward ? 1 : -1) + radios.length) % radios.length;
    e.preventDefault();
    radios[to].focus();
    // 動いた先を選ぶ (ラジオの作法)
    radios[to].click();
  };

  return (
    <div {...rest} ref={ref} role="radiogroup" onKeyDown={onKeyDown}>
      {children}
    </div>
  );
}
