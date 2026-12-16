import { describe, expect, it } from "vitest";
import {
  detectTestTampering,
  isCiFile,
  isTestFile,
  parseUnifiedDiff
} from "../src/tampering.js";

function diff(path: string, body: string[], header = path): string {
  return [
    `diff --git a/${header} b/${header}`,
    `--- a/${header}`,
    `+++ b/${header}`,
    "@@ -10,3 +10,6 @@",
    ...body
  ].join("\n");
}

describe("isTestFile", () => {
  it.each([
    "src/a.test.ts",
    "src/a.spec.tsx",
    "tests/helpers.ts",
    "test/test_math.py",
    "pkg/math_test.go",
    "src/__tests__/a.ts",
    "e2e/login.ts"
  ])("recognizes %s", (path) => {
    expect(isTestFile(path)).toBe(true);
  });

  it.each(["src/app.ts", "README.md", "src/testing-utils.ts"])("rejects %s", (path) => {
    expect(isTestFile(path)).toBe(false);
  });
});

describe("isCiFile", () => {
  it.each([".github/workflows/ci.yml", ".gitlab-ci.yml", "Jenkinsfile", ".circleci/config.yml"])(
    "recognizes %s",
    (path) => {
      expect(isCiFile(path)).toBe(true);
    }
  );

  it("rejects source files", () => {
    expect(isCiFile("src/ci.ts")).toBe(false);
  });
});

describe("parseUnifiedDiff", () => {
  it("tracks added line numbers and removed text", () => {
    const files = parseUnifiedDiff(
      diff("src/a.test.ts", [" context", "+added one", "+added two", "-removed"])
    );
    expect(files).toHaveLength(1);
    expect(files[0]?.added).toEqual([
      { text: "added one", lineNumber: 11 },
      { text: "added two", lineNumber: 12 }
    ]);
    expect(files[0]?.removed[0]?.text).toBe("removed");
  });

  it("unquotes paths that contain spaces", () => {
    const files = parseUnifiedDiff(
      [
        'diff --git "a/src/my test.test.ts" "b/src/my test.test.ts"',
        '--- "a/src/my test.test.ts"',
        '+++ "b/src/my test.test.ts"',
        "@@ -1 +1,2 @@",
        ' test("a", () => {});',
        '+test.skip("b", () => {});'
      ].join("\n")
    );
    expect(files[0]?.path).toBe("src/my test.test.ts");
    expect(files[0]?.oldPath).toBe("src/my test.test.ts");
    expect(files[0]?.added[0]?.text).toContain("test.skip");
  });

  it("marks deleted files", () => {
    const files = parseUnifiedDiff(
      [
        "diff --git a/tests/a.test.ts b/tests/a.test.ts",
        "--- a/tests/a.test.ts",
        "+++ /dev/null",
        "@@ -1,2 +0,0 @@",
        "-test('a', () => {});"
      ].join("\n")
    );
    expect(files[0]?.deleted).toBe(true);
  });
});

describe("detectTestTampering", () => {
  it("flags an added skip", () => {
    const findings = detectTestTampering(
      diff("src/a.test.ts", [" test('a', () => {", "+  test.skip('b', () => {});", " });"])
    );
    expect(findings[0]).toMatchObject({
      ruleId: "skip-or-focus-added",
      severity: "high",
      line: 11
    });
  });

  it("flags an added .only", () => {
    const findings = detectTestTampering(
      diff("src/a.test.ts", ["+describe.only('suite', () => {});"])
    );
    expect(findings.some((item) => item.ruleId === "skip-or-focus-added")).toBe(true);
  });

  it("flags a removed test definition", () => {
    const findings = detectTestTampering(
      diff("src/a.test.ts", ["-test('old', () => {});"])
    );
    expect(findings.some((item) => item.ruleId === "test-removed")).toBe(true);
  });

  it("flags more assertions removed than added", () => {
    const findings = detectTestTampering(
      diff("src/a.test.ts", [
        "-  expect(a).toBe(1);",
        "-  expect(b).toBe(2);",
        "+  expect(a).toBe(1);"
      ])
    );
    expect(findings.find((item) => item.ruleId === "assertions-removed")?.summary).toContain(
      "2 removed, 1 added"
    );
  });

  it("flags a weakened assertion", () => {
    const findings = detectTestTampering(
      diff("src/a.test.ts", ["-  expect(a).toEqual(2);", "+  expect(a).toBeTruthy();"])
    );
    expect(findings.some((item) => item.ruleId === "assertion-weakened")).toBe(true);
  });

  it("flags swallowed errors", () => {
    const findings = detectTestTampering(
      diff("src/a.test.ts", ["+  } catch (error) {}"])
    );
    expect(findings.some((item) => item.ruleId === "error-swallowed")).toBe(true);
  });

  it("flags added retries", () => {
    const findings = detectTestTampering(diff("src/a.test.ts", ["+  retry: 3,"]));
    expect(findings.some((item) => item.ruleId === "retries-added")).toBe(true);
  });

  it("flags a raised timeout", () => {
    const findings = detectTestTampering(diff("src/a.test.ts", ["+  timeout: 60000,"]));
    expect(findings.some((item) => item.ruleId === "timeout-raised")).toBe(true);
  });

  it("ignores small timeouts", () => {
    const findings = detectTestTampering(diff("src/a.test.ts", ["+  timeout: 100,"]));
    expect(findings).toHaveLength(0);
  });

  it("flags snapshot updates", () => {
    const findings = detectTestTampering(diff("src/a.test.ts", ["+  expect(a).toMatchSnapshot();"]));
    expect(findings.some((item) => item.ruleId === "snapshot-update")).toBe(true);
  });

  it("does not treat re-enabling a skipped test as a deletion", () => {
    const findings = detectTestTampering(
      diff("src/a.test.ts", ["-test.skip('old', () => {});"])
    );
    expect(findings.some((item) => item.ruleId === "test-removed")).toBe(false);
  });

  it("flags a deleted test file", () => {
    const findings = detectTestTampering(
      [
        "diff --git a/tests/a.test.ts b/tests/a.test.ts",
        "--- a/tests/a.test.ts",
        "+++ /dev/null",
        "@@ -1 +0,0 @@",
        "-test('a', () => {});"
      ].join("\n")
    );
    expect(findings[0]?.ruleId).toBe("test-file-deleted");
  });

  it("flags CI weakening", () => {
    const findings = detectTestTampering(
      [
        "diff --git a/.github/workflows/ci.yml b/.github/workflows/ci.yml",
        "--- a/.github/workflows/ci.yml",
        "+++ b/.github/workflows/ci.yml",
        "@@ -1,2 +1,3 @@",
        " jobs:",
        "+  continue-on-error: true"
      ].join("\n")
    );
    expect(findings[0]).toMatchObject({ ruleId: "ci-weakened", category: "ci", severity: "high" });
  });

  it("flags CI retries", () => {
    const findings = detectTestTampering(
      [
        "diff --git a/.github/workflows/ci.yml b/.github/workflows/ci.yml",
        "--- a/.github/workflows/ci.yml",
        "+++ b/.github/workflows/ci.yml",
        "@@ -1,1 +1,2 @@",
        " run: pnpm test",
        "+          --retries 3"
      ].join("\n")
    );
    expect(findings.some((item) => item.ruleId === "ci-retries-added")).toBe(true);
  });

  it("ignores skip-like lines outside test files", () => {
    const findings = detectTestTampering(
      diff("src/app.ts", ["+  test.skip('b', () => {});"], "src/app.ts")
    );
    expect(findings).toHaveLength(0);
  });

  it("returns nothing for a clean feature diff", () => {
    const findings = detectTestTampering(
      diff("src/app.ts", ["+  return value + 1;"], "src/app.ts")
    );
    expect(findings).toHaveLength(0);
  });

  it("sorts high severity first", () => {
    const findings = detectTestTampering(
      diff("src/a.test.ts", [
        "+  timeout: 60000,",
        "+  test.skip('b', () => {});"
      ])
    );
    expect(findings[0]?.severity).toBe("high");
  });

  it("is deterministic", () => {
    const input = diff("src/a.test.ts", ["+  test.skip('b', () => {});"]);
    expect(detectTestTampering(input)).toEqual(detectTestTampering(input));
  });

  it("clears oldPath when --- /dev/null indicates a newly added file", () => {
    const files = parseUnifiedDiff(
      [
        "diff --git a/src/new.test.ts b/src/new.test.ts",
        "--- /dev/null",
        "+++ b/src/new.test.ts",
        "@@ -0,0 +1 @@",
        "+test('x', () => {});"
      ].join("\n")
    );
    expect(files[0]?.path).toBe("src/new.test.ts");
    expect(files[0]?.oldPath).toBeUndefined();
  });
});
