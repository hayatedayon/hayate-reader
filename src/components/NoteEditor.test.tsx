// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_NOTE_LENGTH } from "../reader/bookmarks";
import { act, cleanup, renderComponent } from "../testing/render";
import { NoteEditor } from "./NoteEditor";

afterEach(cleanup);

function type(field: HTMLTextAreaElement, text: string) {
  act(() => {
    field.value = text;
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function press(target: EventTarget, key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  act(() => void target.dispatchEvent(event));
  return event;
}

function button(container: HTMLElement, text: string) {
  return [...container.querySelectorAll("button")].find((b) => b.textContent === text);
}

function open(props: Partial<Parameters<typeof NoteEditor>[0]> = {}) {
  const onSave = vi.fn();
  const onClose = vi.fn();
  const { container } = renderComponent(<NoteEditor subject={undefined} onSave={onSave} onClose={onClose} {...props} />);
  const field = container.querySelector("textarea")!;
  return { container, field, onSave, onClose };
}

describe("NoteEditor", () => {
  it("starts in the text box, and saves what was written with Ctrl+Enter", () => {
    const { field, onSave, onClose } = open();
    expect(document.activeElement).toBe(field);
    type(field, "書き出しが有名");
    press(field, "Enter", { ctrlKey: true });
    expect(onSave).toHaveBeenCalledWith("書き出しが有名");
    expect(onClose).toHaveBeenCalled();
  });

  it("does not save on a plain Enter, which starts a new line", () => {
    const { field, onSave } = open();
    type(field, "一行目");
    press(field, "Enter");
    expect(onSave).not.toHaveBeenCalled();
  });

  it("counts the characters against the limit, and marks a note that is too long", () => {
    const { container, field } = open();
    type(field, "猫".repeat(12));
    expect(container.textContent).toContain(`12 / ${MAX_NOTE_LENGTH}`);
    type(field, "猫".repeat(MAX_NOTE_LENGTH + 5));
    expect(container.querySelector(".note-too-long")?.textContent).toBe(`${MAX_NOTE_LENGTH} / ${MAX_NOTE_LENGTH}`);
  });

  it("offers to delete a note only when there was one, and to remove the mark only when asked to", () => {
    const blank = open();
    expect(button(blank.container, "メモを消す")).toBeUndefined();
    expect(blank.container.textContent).toContain("このページにメモを残します");
    cleanup();

    const onRemove = vi.fn();
    const { container, onSave, onClose } = open({
      subject: { heading: "第一章", excerpt: "吾輩は猫である。", note: "前のメモ" },
      onRemove,
      removeLabel: "しおりごと外す",
    });
    expect(container.querySelector("textarea")!.value).toBe("前のメモ");
    expect(container.textContent).toContain("吾輩は猫である。");
    act(() => button(container, "メモを消す")!.click());
    expect(onSave).toHaveBeenCalledWith("");
    act(() => button(container, "しおりごと外す")!.click());
    expect(onRemove).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("closes without saving on Cancel, on Escape and on a click beside it", () => {
    const { container, field, onSave, onClose } = open();
    type(field, "書きかけ");
    act(() => button(container, "キャンセル")!.click());
    expect(onClose).toHaveBeenCalledTimes(1);

    // Esc は窓が受け取り、後ろのリーダーのキー操作には届かない
    const reader = vi.fn();
    window.addEventListener("keydown", reader);
    const escape = press(field, "Escape");
    window.removeEventListener("keydown", reader);
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(reader).not.toHaveBeenCalled();
    expect(escape.defaultPrevented).toBe(true);

    act(() => (container.querySelector(".dialog") as HTMLElement).click());
    expect(onClose).toHaveBeenCalledTimes(2);
    act(() => (container.querySelector(".dialog-overlay") as HTMLElement).click());
    expect(onClose).toHaveBeenCalledTimes(3);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("gives the focus back to where it was when it closes", () => {
    const before = document.createElement("button");
    document.body.append(before);
    before.focus();
    const { rerender } = renderComponent(<NoteEditor subject={undefined} onSave={() => {}} onClose={() => {}} />);
    expect(document.activeElement).not.toBe(before);
    rerender(null);
    expect(document.activeElement).toBe(before);
    before.remove();
  });
});
