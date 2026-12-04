// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderComponent } from "../testing/render";
import { NoticeBanner } from "./NoticeBanner";

afterEach(cleanup);

describe("NoticeBanner for links", () => {
  it("shows the address of a link outside the book as text, never as markup", () => {
    const address = `https://example.com/"><img src=x onerror=alert(1)>`;
    const { container } = renderComponent(
      <NoticeBanner notice={{ kind: "externalLink", address }} onDismiss={() => {}} />
    );
    expect(container.querySelector(".notice-address")!.textContent).toBe(address);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector(".notice-text")!.textContent).toContain("開きません");
  });

  it("copies the address, when it can", () => {
    const onCopy = vi.fn();
    const { container } = renderComponent(
      <NoticeBanner notice={{ kind: "externalLink", address: "mailto:a@example.com" }} onDismiss={() => {}} onCopy={onCopy} />
    );
    act(() => container.querySelector<HTMLButtonElement>(".chapter-error-retry")!.click());
    expect(onCopy).toHaveBeenCalledWith("mailto:a@example.com");
  });

  it("says a link's destination was not found", () => {
    const { container } = renderComponent(<NoticeBanner notice={{ kind: "linkNotFound" }} onDismiss={() => {}} />);
    expect(container.querySelector(".notice-text")!.textContent).toContain("見つかりません");
    expect(container.querySelector(".notice-address")).toBeNull();
  });

  it("says both in English", () => {
    const { container } = renderComponent(
      <NoticeBanner notice={{ kind: "externalLink", address: "https://example.com/" }} onDismiss={() => {}} />,
      "en"
    );
    expect(container.querySelector(".notice-text")!.textContent).toContain("outside the book");
  });
});
