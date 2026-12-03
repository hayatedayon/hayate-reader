// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "../testing/render";
import { useOpenLink } from "./useOpenLink";

afterEach(cleanup);

function setup(found: boolean) {
  const goToHref = vi.fn(() => found);
  const showNotice = vi.fn();
  const { result } = renderHook(() => useOpenLink(goToHref, showNotice));
  return { open: result.current, goToHref, showNotice };
}

describe("useOpenLink", () => {
  it("moves within the book without a notice", () => {
    const t = setup(true);
    t.open({ kind: "book", href: "text/ch2.xhtml#s1" });
    expect(t.goToHref).toHaveBeenCalledWith("text/ch2.xhtml#s1");
    expect(t.showNotice).not.toHaveBeenCalled();
  });

  it("only shows the address of a link outside the book", () => {
    const t = setup(true);
    t.open({ kind: "outside", address: "https://example.com/" });
    expect(t.goToHref).not.toHaveBeenCalled();
    expect(t.showNotice).toHaveBeenCalledWith({ kind: "externalLink", address: "https://example.com/" });
  });

  it("says so when the destination is not in the book", () => {
    const t = setup(false);
    t.open({ kind: "book", href: "missing.xhtml" });
    expect(t.showNotice).toHaveBeenCalledWith({ kind: "linkNotFound" });
  });
});
