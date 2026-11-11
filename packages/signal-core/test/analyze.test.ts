import { describe, expect, it } from "vitest";
import { analyze } from "../src/analyze.js";
import { run, test } from "./helpers.js";

const initialFail = [" ❯ src/math.test.ts (1 test | 1 failed) 2ms", "   × adds 1ms"].join("\n");
const rerunPass = [" ❯ src/math.test.ts (1 test | 0 failed) 2ms", "   ✓ adds 1ms"].join("\n");

describe("analyze", () => {
  it("runs the full pipeline from raw output", () => {
    const result = analyze({ initialOutput: initialFail, rerunOutputs: [rerunPass, rerunPass] });
    expect(result.classifications).toHaveLength(1);
    expect(result.classifications[0]?.classification).toBe("UNREPRODUCIBLE");
    expect(result.verdict.result).toBe("mixed");
    expect(result.quarantine.entries).toHaveLength(1);
  });

  it("accepts structured runs", () => {
    const result = analyze({
      initial: run([test("src/a.test.ts", "real", "failed")]),
      reruns: [
        run([test("src/a.test.ts", "real", "failed")], "r1"),
        run([test("src/a.test.ts", "real", "failed")], "r2")
      ]
    });
    expect(result.classifications[0]?.classification).toBe("REAL");
    expect(result.verdict.result).toBe("fail");
  });

  it("fails on high-severity tampering even when tests pass", () => {
    const result = analyze({
      initialOutput: " ✓ src/a.test.ts > works 1ms",
      diff: [
        "diff --git a/src/a.test.ts b/src/a.test.ts",
        "--- a/src/a.test.ts",
        "+++ b/src/a.test.ts",
        "@@ -1,1 +1,2 @@",
        " test('a', () => {});",
        "+test.skip('b', () => {});"
      ].join("\n")
    });
    expect(result.verdict.result).toBe("fail");
    expect(result.tampering[0]?.ruleId).toBe("skip-or-focus-added");
  });

  it("throws when there is no initial evidence", () => {
    expect(() => analyze({})).toThrow(/initial/);
  });

  it("is mixed, with a warning, when nothing parses", () => {
    const result = analyze({ initialOutput: "no tests here" });
    expect(result.verdict.result).toBe("mixed");
    expect(result.warnings.join(" ")).toContain("No test results were parsed");
  });

  it("does not downgrade a tampering failure when nothing parses", () => {
    const result = analyze({
      initialOutput: "no tests here",
      diff: [
        "diff --git a/src/a.test.ts b/src/a.test.ts",
        "--- a/src/a.test.ts",
        "+++ b/src/a.test.ts",
        "@@ -1,1 +1,2 @@",
        " test('a', () => {});",
        "+test.skip('b', () => {});"
      ].join("\n")
    });
    expect(result.verdict.result).toBe("fail");
  });

  it("merges an existing quarantine registry", () => {
    const result = analyze({
      initialOutput: initialFail,
      rerunOutputs: [rerunPass],
      existingQuarantine: {
        version: 1,
        entries: [
          {
            testId: "src/old.test.ts::old",
            name: "old",
            classification: "FLAKY",
            reason: "known",
            confidence: "low"
          }
        ]
      }
    });
    expect(result.quarantine.entries).toHaveLength(2);
    expect(result.quarantine.notes.join(" ")).toContain("Kept 1 existing");
  });

  it("is deterministic", () => {
    const input = { initialOutput: initialFail, rerunOutputs: [rerunPass] };
    expect(analyze(input)).toEqual(analyze(input));
  });
});
