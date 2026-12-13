import { describe, expect, it } from "vitest";
import { detectFormat, parseTestOutput } from "../src/parse.js";

describe("vitest parsing", () => {
  const output = [
    " ❯ src/math.test.ts (3 tests | 2 failed) 12ms",
    "   ✓ adds numbers 5ms",
    "   × divides by zero 3ms",
    "   ↓ skips later"
  ].join("\n");

  it("reads statuses, files, and durations", () => {
    const parsed = parseTestOutput(output, "vitest");
    expect(parsed.tests).toHaveLength(3);
    expect(parsed.tests.map((test) => test.status)).toEqual(["passed", "failed", "skipped"]);
    expect(parsed.tests[0]?.file).toBe("src/math.test.ts");
    expect(parsed.tests[0]?.durationMs).toBe(5);
    expect(parsed.tests[1]?.id).toBe("src/math.test.ts::divides by zero");
  });

  it("reads verbose file > suite > test lines", () => {
    const parsed = parseTestOutput(
      " ✓ src/a.test.ts > suite > works 3ms\n × src/a.test.ts > suite > fails 4ms",
      "vitest"
    );
    expect(parsed.tests[0]?.file).toBe("src/a.test.ts");
    expect(parsed.tests[0]?.name).toBe("suite > works");
    expect(parsed.tests[1]?.status).toBe("failed");
  });

  it("reads a FAIL header without inventing a test", () => {
    const parsed = parseTestOutput(" FAIL  src/a.test.ts\n × breaks 2ms", "vitest");
    expect(parsed.tests).toHaveLength(1);
    expect(parsed.tests[0]?.file).toBe("src/a.test.ts");
  });
});

describe("jest parsing", () => {
  it("reads pass and fail markers", () => {
    const parsed = parseTestOutput(
      ["PASS src/a.test.js", "  ✓ passes (2 ms)", "FAIL src/b.test.js", "  ✕ fails (3 ms)"].join(
        "\n"
      ),
      "jest"
    );
    expect(parsed.tests).toHaveLength(2);
    expect(parsed.tests[0]?.file).toBe("src/a.test.js");
    expect(parsed.tests[1]?.status).toBe("failed");
  });

  it("falls back to failure bullets when there are no explicit lines", () => {
    const parsed = parseTestOutput("FAIL src/c.test.js\n  ● suite › broken", "jest");
    expect(parsed.tests).toHaveLength(1);
    expect(parsed.tests[0]?.name).toBe("suite › broken");
    expect(parsed.tests[0]?.status).toBe("failed");
  });

  it("ignores Console bullets", () => {
    const parsed = parseTestOutput("FAIL src/c.test.js\n  ● Console", "jest");
    expect(parsed.tests).toHaveLength(0);
  });
});

describe("pytest parsing", () => {
  it("reads FAILED and verbose status lines", () => {
    const parsed = parseTestOutput(
      [
        "FAILED tests/test_math.py::test_adds - AssertionError: expected 2",
        "tests/test_math.py::test_ok PASSED",
        "tests/test_math.py::test_skip SKIPPED"
      ].join("\n"),
      "pytest"
    );
    expect(parsed.tests).toHaveLength(3);
    expect(parsed.tests[0]?.file).toBe("tests/test_math.py");
    expect(parsed.tests[0]?.name).toBe("test_adds");
    expect(parsed.tests[0]?.message).toContain("expected 2");
    expect(parsed.tests[2]?.status).toBe("skipped");
  });
});

describe("JUnit XML parsing", () => {
  const xml = [
    "<testsuite>",
    '  <testcase name="adds" classname="Math" time="0.01"/>',
    '  <testcase name="fails" file="math.test.ts" time="0.02"><failure message="boom"/></testcase>',
    '  <testcase name="skips"><skipped/></testcase>',
    "</testsuite>"
  ].join("\n");

  it("maps passed, failed, and skipped", () => {
    const parsed = parseTestOutput(xml, "junit-xml");
    expect(parsed.tests.map((test) => test.status)).toEqual(["passed", "failed", "skipped"]);
    expect(parsed.tests[0]?.file).toBe("Math");
    expect(parsed.tests[0]?.durationMs).toBe(10);
    expect(parsed.tests[1]?.message).toBe("boom");
  });

  it("decodes XML entities", () => {
    const parsed = parseTestOutput(
      '<testcase name="a &amp; b"><failure message="x &lt; y"/></testcase>',
      "junit-xml"
    );
    expect(parsed.tests[0]?.name).toBe("a & b");
    expect(parsed.tests[0]?.message).toBe("x < y");
  });

  it("parses name accurately when classname appears first and supports single quotes", () => {
    const parsed = parseTestOutput(
      "<testcase classname='CartSuite' name='adds item' time='0.05'/>",
      "junit-xml"
    );
    expect(parsed.tests[0]?.file).toBe("CartSuite");
    expect(parsed.tests[0]?.name).toBe("adds item");
    expect(parsed.tests[0]?.durationMs).toBe(50);
  });
});

describe("Go parsing", () => {
  it("reads markers and captures the failure message", () => {
    const parsed = parseTestOutput(
      [
        "=== RUN   TestAdd",
        "--- PASS: TestAdd (0.00s)",
        "=== RUN   TestFail",
        "--- FAIL: TestFail (0.00s)",
        "    math_test.go:12: got 1 want 2"
      ].join("\n"),
      "go"
    );
    expect(parsed.tests).toHaveLength(2);
    expect(parsed.tests[1]?.status).toBe("failed");
    expect(parsed.tests[1]?.message).toContain("math_test.go:12");
  });
});

describe("generic parsing", () => {
  it("reads TAP and prefixed lines", () => {
    const parsed = parseTestOutput("ok 1 - alpha\nnot ok 2 - beta\nFAIL: gamma\nPASS: delta", "generic");
    expect(parsed.tests.map((test) => test.status)).toEqual([
      "passed",
      "failed",
      "failed",
      "passed"
    ]);
  });
});

describe("detectFormat", () => {
  it.each([
    ["<testcase name=\"x\"/>", "junit-xml"],
    ["--- FAIL: TestX (0.00s)", "go"],
    ["FAILED tests/a.py::test_x - boom", "pytest"],
    [" ❯ src/a.test.ts (1 test)", "vitest"],
    ["PASS src/a.test.js", "jest"],
    ["PASS src/a.test.js\n  ✕ fails", "jest"],
    ["✓ src/a.test.ts > works 1ms", "vitest"],
    ["not ok 1 - x", "generic"]
  ])("detects %s", (output, expected) => {
    expect(detectFormat(output)).toBe(expected);
  });
});

describe("parseTestOutput", () => {
  it("warns when nothing parses", () => {
    const parsed = parseTestOutput("all quiet", "auto");
    expect(parsed.tests).toHaveLength(0);
    expect(parsed.warnings[0]).toContain("No test results");
  });

  it("is deterministic", () => {
    const input = " ✓ src/a.test.ts > works 1ms";
    expect(parseTestOutput(input)).toEqual(parseTestOutput(input));
  });
});
