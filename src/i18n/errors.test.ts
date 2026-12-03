import { describe, expect, it } from "vitest";
import { MESSAGES } from "./core";
import { errorMessage, toReaderError } from "./errors";

describe("toReaderError", () => {
  it("keeps the code and the detail the backend sent", () => {
    expect(toReaderError({ code: "invalidBook", detail: "no rootfile" })).toEqual({
      code: "invalidBook",
      detail: "no rootfile",
    });
    expect(toReaderError({ code: "bookNotOpen" })).toEqual({ code: "bookNotOpen" });
  });

  it("carries anything else as an unknown error with its text", () => {
    expect(toReaderError(new Error("boom"))).toEqual({ code: "unknown", detail: "boom" });
    expect(toReaderError("Lock error")).toEqual({ code: "unknown", detail: "Lock error" });
  });
});

describe("errorMessage", () => {
  it("translates a known code", () => {
    expect(errorMessage({ code: "fileNotFound" }, MESSAGES.ja)).toBe(MESSAGES.ja.errors.fileNotFound);
    expect(errorMessage({ code: "fileNotFound" }, MESSAGES.en)).toBe(MESSAGES.en.errors.fileNotFound);
  });

  it("falls back to a generic message for a code it does not know", () => {
    expect(errorMessage({ code: "fromTheFuture" }, MESSAGES.en)).toBe(MESSAGES.en.errors.unknown);
    expect(errorMessage({ code: "toString" }, MESSAGES.en)).toBe(MESSAGES.en.errors.unknown);
  });
});
