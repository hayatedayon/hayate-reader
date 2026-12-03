import { describe, expect, it } from "vitest";
import { isReadingKey } from "./useChromeIdle";

describe("isReadingKey", () => {
  it("hides the toolbar for the keys that turn pages", () => {
    for (const key of ["ArrowLeft", "ArrowRight", "PageDown", " ", "j", "k", "Home", "End"]) {
      expect(isReadingKey(key), key).toBe(true);
    }
  });

  it("keeps it for keys that move the focus or open something", () => {
    for (const key of ["Tab", "Escape", "Enter", "b", "m", "?", "/"]) {
      expect(isReadingKey(key), key).toBe(false);
    }
  });
});
