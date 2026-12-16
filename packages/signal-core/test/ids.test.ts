import { describe, expect, it } from "vitest";
import { mergeTests, normalizeName, normalizeTestId, testId } from "../src/ids.js";

describe("normalizeName", () => {
  it("collapses whitespace", () => {
    expect(normalizeName("  adds   two\tnumbers ")).toBe("adds two numbers");
  });
});

describe("normalizeTestId", () => {
  it("joins file and name", () => {
    expect(normalizeTestId("src/a.test.ts", " adds  numbers ")).toBe(
      "src/a.test.ts::adds numbers"
    );
  });

  it("normalizes backslashes and leading ./", () => {
    expect(normalizeTestId(".\\src\\a.test.ts", "works")).toBe("src/a.test.ts::works");
  });

  it("uses only the name when file is missing", () => {
    expect(normalizeTestId(undefined, "works")).toBe("works");
  });
});

describe("testId", () => {
  it("prefers an explicit id", () => {
    expect(testId({ id: "custom", file: "a.ts", name: "x" })).toBe("custom");
  });

  it("derives an id when missing", () => {
    expect(testId({ file: "a.ts", name: "x" })).toBe("a.ts::x");
  });
});

describe("mergeTests", () => {
  it("deduplicates by id", () => {
    const merged = mergeTests([
      { id: "a::x", name: "x", status: "passed" },
      { id: "a::x", name: "x", status: "passed" }
    ]);
    expect(merged).toHaveLength(1);
  });

  it("prefers a failure over a pass", () => {
    const merged = mergeTests([
      { id: "a::x", name: "x", status: "passed" },
      { id: "a::x", name: "x", status: "failed", message: "boom" }
    ]);
    expect(merged[0]?.status).toBe("failed");
    expect(merged[0]?.message).toBe("boom");
  });

  it("keeps a failure when a later observation passes", () => {
    const merged = mergeTests([
      { id: "a::x", name: "x", status: "failed" },
      { id: "a::x", name: "x", status: "passed" }
    ]);
    expect(merged[0]?.status).toBe("failed");
  });

  it("prefers the winning failure message over an earlier non-failing message", () => {
    const merged = mergeTests([
      { id: "a::x", name: "x", status: "skipped", message: "skip note" },
      { id: "a::x", name: "x", status: "failed", message: "assertion failed" }
    ]);
    expect(merged[0]?.status).toBe("failed");
    expect(merged[0]?.message).toBe("assertion failed");
  });
});
