// @vitest-environment jsdom
// 表示のパネルの、名前を付けて保存した表示の設定。本物の useTheme と useDisplayPresets で動かす
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderComponent } from "../testing/render";
import { useDisplayPresets } from "../hooks/useDisplayPresets";
import { useTheme } from "../hooks/useTheme";
import { resetSettingsForTests, settleSettings } from "../settingsFile";
import { DisplayPresets } from "./DisplayPresets";

const saved = vi.hoisted(() => ({ calls: [] as Record<string, unknown>[] }));
vi.mock("../api", () => ({
  saveSettings: (changes: Record<string, unknown>) => {
    saved.calls.push(structuredClone(changes));
    return Promise.resolve();
  },
}));

let theme: ReturnType<typeof useTheme>;

function Harness() {
  const t = useTheme();
  useEffect(() => {
    theme = t;
  });
  const p = useDisplayPresets(t.settings, t.applyDisplayValues);
  return (
    <DisplayPresets
      presets={p.presets}
      activeId={p.activePresetId}
      onUse={p.use}
      onSave={p.savePreset}
      onOverwrite={p.overwrite}
      onRename={p.rename}
      onDelete={p.remove}
    />
  );
}

beforeEach(() => {
  resetSettingsForTests();
  saved.calls.length = 0;
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
});
afterEach(() => cleanup());

function setup() {
  const { container } = renderComponent(<Harness />);
  const q = (selector: string) => container.querySelector<HTMLElement>(selector);
  const rows = () => [...container.querySelectorAll<HTMLElement>(".preset-row")];
  const names = () => rows().map((row) => row.querySelector(".preset-option")?.textContent);
  const active = () => rows().filter((row) => row.querySelector(".preset-option.active")).map((row) => row.querySelector(".preset-option")?.textContent);
  const buttonIn = (root: ParentNode, label: string) =>
    [...root.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === label)!;
  const type = (value: string) =>
    act(() => {
      const input = q(".preset-form input") as HTMLInputElement;
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const submit = () =>
    act(() => {
      q(".preset-form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
  const saveCurrentAs = (name: string) => {
    act(() => q(".create-theme-button")!.click());
    type(name);
    submit();
  };
  return { q, rows, names, active, buttonIn, type, submit, saveCurrentAs, container };
}

describe("saved displays", () => {
  it("saves the current display under a name, and switches back to it in one press", () => {
    const { names, active, rows, saveCurrentAs } = setup();
    act(() => {
      theme.setFontFamily("ud-gothic");
      theme.setFontSize(24);
      theme.setSpreadMode("none");
    });
    saveCurrentAs("技術書");
    expect(names()).toEqual(["技術書"]);
    expect(active()).toEqual(["技術書"]);

    act(() => {
      theme.setFontFamily("rin-mincho");
      theme.setFontSize(16);
      theme.setSpreadMode("auto");
      theme.setTheme("sepia");
    });
    expect(active()).toEqual([]);

    act(() => rows()[0].querySelector<HTMLButtonElement>(".preset-option")!.click());
    expect(theme.settings).toMatchObject({ fontFamily: "ud-gothic", fontSize: 24, spreadMode: "none", theme: "sepia" });
    expect(active()).toEqual(["技術書"]);
  });

  it("is kept in the settings file", async () => {
    const { saveCurrentAs } = setup();
    saveCurrentAs("小説");
    await settleSettings();
    const presets = saved.calls.filter((c) => "presets" in c).at(-1)?.presets as { id: string; name: string }[];
    expect(presets).toHaveLength(1);
    expect(presets[0]).toMatchObject({ name: "小説", fontSize: 18 });
    expect(presets[0].id).toMatch(/^preset-/);
  });

  it("is renamed and overwritten, and the overwrite makes it the one in use", () => {
    const { names, active, rows, buttonIn, type, submit, saveCurrentAs } = setup();
    saveCurrentAs("小説");
    act(() => theme.setMargin(8));
    expect(active()).toEqual([]);

    act(() => buttonIn(rows()[0], "上書き").click());
    expect(active()).toEqual(["小説"]);

    act(() => buttonIn(rows()[0], "名前を変更").click());
    type("文庫");
    submit();
    expect(names()).toEqual(["文庫"]);
    expect(active()).toEqual(["文庫"]);
  });

  it("asks before it deletes", () => {
    const { names, rows, buttonIn, saveCurrentAs } = setup();
    saveCurrentAs("小説");
    act(() => buttonIn(rows()[0], "削除").click());
    expect(names()).toEqual(["小説"]);
    act(() => buttonIn(rows()[0], "削除する").click());
    expect(names()).toEqual([]);
  });

  it("is operated from the keyboard: the name field takes Enter, and Esc only leaves it", () => {
    const { q, names, saveCurrentAs, type } = setup();
    act(() => q(".create-theme-button")!.click());
    const input = q(".preset-form input") as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    type("あ");
    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    act(() => void input.dispatchEvent(escape));
    // パネルまで閉じないように、止める (useEscape は止められた Esc を見送る)
    expect(escape.defaultPrevented).toBe(true);
    expect(q(".preset-form")).toBeNull();
    expect(names()).toEqual([]);
    saveCurrentAs("い");
    expect(names()).toEqual(["い"]);
  });

  it("does not save an empty name, and stops offering a new one at the limit", () => {
    const { q, names, saveCurrentAs, type, submit } = setup();
    act(() => q(".create-theme-button")!.click());
    type("   ");
    expect((q(".preset-form button[type=submit]") as HTMLButtonElement).disabled).toBe(true);
    submit();
    expect(names()).toEqual([]);
    type("x");
    submit();
    for (let i = 1; i < 20; i++) saveCurrentAs(`n${i}`);
    expect(names()).toHaveLength(20);
    expect(q(".create-theme-button")).toBeNull();
  });
});
