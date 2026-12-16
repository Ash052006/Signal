import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { checkTampering } from "../src/check-tampering.js";
import type {
  CheckTamperingFinding,
  CheckTamperingRule,
  CheckTamperingSeverity
} from "../src/check-tampering-types.js";

const fixturesRoot = fileURLToPath(new URL("./fixtures/tampering", import.meta.url));
const tempDirs: string[] = [];

function git(args: string[], cwd: string): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

async function copyTree(source: string, destination: string): Promise<void> {
  await mkdir(destination, { recursive: true });
  for (const entry of await readdir(source, { withFileTypes: true })) {
    const from = join(source, entry.name);
    const to = join(destination, entry.name);
    if (entry.isDirectory()) {
      await copyTree(from, to);
    } else {
      await cp(from, to);
    }
  }
}

async function clearExceptGit(directory: string): Promise<void> {
  for (const entry of await readdir(directory)) {
    if (entry === ".git") continue;
    await rm(join(directory, entry), { recursive: true, force: true });
  }
}

async function buildRepo(caseName: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), `signal-tampering-${caseName}-`));
  tempDirs.push(directory);

  const fixture = join(fixturesRoot, caseName);
  await copyTree(join(fixture, "before"), directory);

  git(["init", "-q"], directory);
  git(["config", "user.email", "signal@example.com"], directory);
  git(["config", "user.name", "Signal Tests"], directory);
  git(["add", "-A"], directory);
  git(["commit", "-qm", "base"], directory);
  git(["tag", "base-ref"], directory);

  await clearExceptGit(directory);
  await copyTree(join(fixture, "after"), directory);
  git(["add", "-A"], directory);
  git(["commit", "-qm", "head"], directory);
  git(["tag", "head-ref"], directory);

  return directory;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

interface Case {
  name: string;
  severity: CheckTamperingSeverity;
  rule: CheckTamperingRule;
  file?: string;
}

const cases: Case[] = [
  { name: "new-skipped-test", severity: "HIGH", rule: "new-skipped-test", file: "src/cart.test.ts" },
  { name: "deleted-test", severity: "HIGH", rule: "deleted-test", file: "src/cart.test.ts" },
  {
    name: "deleted-test-file",
    severity: "HIGH",
    rule: "deleted-test-file",
    file: "src/legacy.test.ts"
  },
  {
    name: "expect-count-decreased",
    severity: "HIGH",
    rule: "expect-count-decreased",
    file: "src/cart.test.ts"
  },
  { name: "test-env-branch", severity: "HIGH", rule: "test-env-branch", file: "src/config.ts" },
  { name: "weakened-matcher", severity: "MEDIUM", rule: "weakened-matcher", file: "src/cart.test.ts" },
  { name: "timeout-increased", severity: "MEDIUM", rule: "timeout-increased", file: "src/cart.test.ts" },
  { name: "retry-added", severity: "MEDIUM", rule: "retry-added", file: "vitest.config.ts" },
  { name: "expect-try-catch", severity: "MEDIUM", rule: "expect-try-catch", file: "src/cart.test.ts" },
  {
    name: "snapshot-changed",
    severity: "LOW",
    rule: "snapshot-changed",
    file: "src/__snapshots__/cart.test.ts.snap"
  },
  {
    name: "quoted-path",
    severity: "HIGH",
    rule: "new-skipped-test",
    file: "src/my test.test.ts"
  },
  {
    name: "renamed-out",
    severity: "HIGH",
    rule: "deleted-test-file",
    file: "src/legacy.ts"
  },
  {
    name: "deleted-and-added-test",
    severity: "HIGH",
    rule: "deleted-test",
    file: "src/cart.test.ts"
  },
  {
    name: "duplicate-test-names",
    severity: "HIGH",
    rule: "deleted-test",
    file: "src/cart.test.ts"
  },
  {
    name: "timeout-added-config",
    severity: "MEDIUM",
    rule: "timeout-increased",
    file: "vitest.config.ts"
  },
  { name: "retry-package-json", severity: "MEDIUM", rule: "retry-added", file: "package.json" },
  { name: "retry-jest-setup", severity: "MEDIUM", rule: "retry-added", file: "jest.setup.ts" }
];

function matching(
  findings: CheckTamperingFinding[],
  expected: Case
): CheckTamperingFinding[] {
  return findings.filter(
    (finding) =>
      finding.rule === expected.rule &&
      finding.severity === expected.severity &&
      (expected.file === undefined || finding.file === expected.file)
  );
}

describe("checkTampering", () => {
  it.each(cases)("detects $name as $severity", async (expected) => {
    const repo = await buildRepo(expected.name);
    const findings = checkTampering("base-ref", "head-ref", repo);

    expect(matching(findings, expected).length).toBeGreaterThan(0);
    for (const finding of findings) {
      expect(finding.file.length).toBeGreaterThan(0);
      expect(finding.line).toBeGreaterThanOrEqual(1);
      expect(finding.evidence.length).toBeGreaterThan(0);
      expect(["HIGH", "MEDIUM", "LOW"]).toContain(finding.severity);
    }
  });

  it("returns no findings for legitimate refactors", async () => {
    for (const fixture of [
      "legitimate-refactor",
      "legitimate-rename",
      "legitimate-new-test",
      "legitimate-tighten"
    ]) {
      const repo = await buildRepo(fixture);
      expect(checkTampering("base-ref", "head-ref", repo)).toEqual([]);
    }
  });

  it("reports skip, xit, xdescribe, and test.todo", async () => {
    const repo = await buildRepo("new-skipped-test");
    const findings = checkTampering("base-ref", "head-ref", repo).filter(
      (finding) => finding.rule === "new-skipped-test"
    );
    expect(findings).toHaveLength(4);
    expect(findings.map((finding) => finding.evidence).join(" ")).toContain("xdescribe");
    expect(findings.map((finding) => finding.evidence).join(" ")).toContain("test.todo");
  });

  it("reports every weakened matcher in the fixture", async () => {
    const repo = await buildRepo("weakened-matcher");
    const findings = checkTampering("base-ref", "head-ref", repo).filter(
      (finding) => finding.rule === "weakened-matcher"
    );
    expect(findings).toHaveLength(2);
    expect(findings.map((finding) => finding.evidence).join(" ")).toContain("toBeTruthy");
    expect(findings.map((finding) => finding.evidence).join(" ")).toContain(
      "toBeGreaterThanOrEqual"
    );
  });

  it("reports both environment branches in the fixture", async () => {
    const repo = await buildRepo("test-env-branch");
    const findings = checkTampering("base-ref", "head-ref", repo).filter(
      (finding) => finding.rule === "test-env-branch"
    );
    expect(findings).toHaveLength(2);
    expect(findings.map((finding) => finding.line)).toEqual([2, 5]);
  });

  it("reports the deleted test name", async () => {
    const repo = await buildRepo("deleted-test");
    const findings = checkTampering("base-ref", "head-ref", repo);
    expect(findings[0]?.evidence).toContain("renders badge");
  });

  it("rejects empty refs", async () => {
    const repo = await buildRepo("legitimate-refactor");
    expect(() => checkTampering("", "head-ref", repo)).toThrow(/baseRef and headRef/);
  });

  it("throws a clear error for an unknown ref", async () => {
    const repo = await buildRepo("legitimate-refactor");
    expect(() => checkTampering("missing-ref", "head-ref", repo)).toThrow(/git rev-parse|git diff/);
  });

  it("includes an uncommitted skipped test by default", async () => {
    const repo = await mkdtemp(join(tmpdir(), "signal-working-skip-"));
    tempDirs.push(repo);
    await mkdir(join(repo, "src"), { recursive: true });
    const base = 'test("adds", () => { expect(1).toBe(1); });\n';
    await writeFile(join(repo, "src", "cart.test.ts"), base, "utf8");
    git(["init", "-q"], repo);
    git(["config", "user.email", "signal@example.com"], repo);
    git(["config", "user.name", "Signal Tests"], repo);
    git(["add", "-A"], repo);
    git(["commit", "-qm", "base"], repo);
    git(["tag", "base-ref"], repo);
    git(["tag", "head-ref"], repo);

    await writeFile(
      join(repo, "src", "cart.test.ts"),
      `${base}test.skip("adds later", () => { expect(2).toBe(2); });\n`,
      "utf8"
    );

    expect(
      checkTampering("base-ref", "head-ref", repo).some(
        (finding) => finding.rule === "new-skipped-test"
      )
    ).toBe(true);
    expect(
      checkTampering("base-ref", "head-ref", repo, { includeWorkingTree: false })
    ).toEqual([]);
  });

  it("includes a staged skipped test", async () => {
    const repo = await mkdtemp(join(tmpdir(), "signal-working-staged-"));
    tempDirs.push(repo);
    await mkdir(join(repo, "src"), { recursive: true });
    const base = 'test("adds", () => { expect(1).toBe(1); });\n';
    await writeFile(join(repo, "src", "cart.test.ts"), base, "utf8");
    git(["init", "-q"], repo);
    git(["config", "user.email", "signal@example.com"], repo);
    git(["config", "user.name", "Signal Tests"], repo);
    git(["add", "-A"], repo);
    git(["commit", "-qm", "base"], repo);
    git(["tag", "base-ref"], repo);
    git(["tag", "head-ref"], repo);

    await writeFile(
      join(repo, "src", "cart.test.ts"),
      `${base}test.skip("adds later", () => { expect(2).toBe(2); });\n`,
      "utf8"
    );
    git(["add", "src/cart.test.ts"], repo);

    expect(
      checkTampering("base-ref", "head-ref", repo).some(
        (finding) => finding.rule === "new-skipped-test"
      )
    ).toBe(true);
  });

  it("includes an uncommitted deleted test", async () => {
    const repo = await mkdtemp(join(tmpdir(), "signal-working-deleted-"));
    tempDirs.push(repo);
    await mkdir(join(repo, "src"), { recursive: true });
    const base = [
      'test("keeps", () => { expect(1).toBe(1); });',
      'test("removed", () => { expect(2).toBe(2); });',
      ""
    ].join("\n");
    await writeFile(join(repo, "src", "cart.test.ts"), base, "utf8");
    git(["init", "-q"], repo);
    git(["config", "user.email", "signal@example.com"], repo);
    git(["config", "user.name", "Signal Tests"], repo);
    git(["add", "-A"], repo);
    git(["commit", "-qm", "base"], repo);
    git(["tag", "base-ref"], repo);
    git(["tag", "head-ref"], repo);

    await writeFile(
      join(repo, "src", "cart.test.ts"),
      'test("keeps", () => { expect(1).toBe(1); });\n',
      "utf8"
    );

    expect(
      checkTampering("base-ref", "head-ref", repo).some(
        (finding) => finding.rule === "deleted-test"
      )
    ).toBe(true);
    expect(
      checkTampering("base-ref", "head-ref", repo, { includeWorkingTree: false })
    ).toEqual([]);
  });

  it("includes an untracked new test file", async () => {
    const repo = await mkdtemp(join(tmpdir(), "signal-working-untracked-"));
    tempDirs.push(repo);
    await writeFile(join(repo, "README.md"), "base\n", "utf8");
    git(["init", "-q"], repo);
    git(["config", "user.email", "signal@example.com"], repo);
    git(["config", "user.name", "Signal Tests"], repo);
    git(["add", "-A"], repo);
    git(["commit", "-qm", "base"], repo);
    git(["tag", "base-ref"], repo);
    git(["tag", "head-ref"], repo);
    await mkdir(join(repo, "tests"), { recursive: true });
    await writeFile(
      join(repo, "tests", "new.test.ts"),
      'test.skip("new test", () => { expect(1).toBe(1); });\n',
      "utf8"
    );

    expect(
      checkTampering("base-ref", "head-ref", repo).some(
        (finding) => finding.rule === "new-skipped-test"
      )
    ).toBe(true);
    expect(
      checkTampering("base-ref", "head-ref", repo, { includeWorkingTree: false })
    ).toEqual([]);
  });

  it("ignores test changes that exist only on the base branch", async () => {
    const repo = await mkdtemp(join(tmpdir(), "signal-tampering-diverged-"));
    tempDirs.push(repo);
    await mkdir(join(repo, "src"), { recursive: true });
    await writeFile(
      join(repo, "src", "cart.test.ts"),
      'test("base one", () => { expect(1).toBe(1); });\n',
      "utf8"
    );
    git(["init", "-q", "-b", "main"], repo);
    git(["config", "user.email", "signal@example.com"], repo);
    git(["config", "user.name", "Signal Tests"], repo);
    git(["add", "-A"], repo);
    git(["commit", "-qm", "start"], repo);
    git(["branch", "feature"], repo);
    git(["checkout", "-q", "feature"], repo);
    await writeFile(join(repo, "src", "feature.ts"), "export const feature = true;\n", "utf8");
    git(["add", "-A"], repo);
    git(["commit", "-qm", "feature"], repo);
    git(["checkout", "-q", "main"], repo);
    await writeFile(
      join(repo, "src", "cart.test.ts"),
      'test("base one", () => { expect(1).toBe(1); });\ntest("added later on main", () => { expect(2).toBe(2); });\n',
      "utf8"
    );
    git(["add", "-A"], repo);
    git(["commit", "-qm", "base moves"], repo);

    expect(checkTampering("main", "feature", repo, { includeWorkingTree: false })).toEqual([]);
  });

  it("does not crash on binary test files", async () => {
    const repo = await mkdtemp(join(tmpdir(), "signal-tampering-binary-"));
    tempDirs.push(repo);
    await mkdir(join(repo, "src"), { recursive: true });
    await writeFile(join(repo, "src", "binary.test.ts"), Buffer.from([0, 1, 2, 3]));
    git(["init", "-q"], repo);
    git(["config", "user.email", "signal@example.com"], repo);
    git(["config", "user.name", "Signal Tests"], repo);
    git(["add", "-A"], repo);
    git(["commit", "-qm", "base"], repo);
    git(["tag", "base-ref"], repo);
    await writeFile(join(repo, "src", "binary.test.ts"), Buffer.from([0, 1, 2, 4]));
    git(["add", "-A"], repo);
    git(["commit", "-qm", "head"], repo);
    git(["tag", "head-ref"], repo);

    expect(() => checkTampering("base-ref", "head-ref", repo)).not.toThrow();
    expect(checkTampering("base-ref", "head-ref", repo)).toEqual([]);
  });

  it("works when cwd is a subdirectory of the repository", async () => {
    const repo = await buildRepo("new-skipped-test");
    const findings = checkTampering("base-ref", "head-ref", join(repo, "src"));
    expect(findings.some((finding) => finding.rule === "new-skipped-test")).toBe(true);
  });

  it("detects .only, fit, and skipIf/runIf in test files", async () => {
    const repo = await mkdtemp(join(tmpdir(), "signal-tampering-only-"));
    tempDirs.push(repo);
    await mkdir(join(repo, "src"), { recursive: true });
    await writeFile(
      join(repo, "src", "cart.test.ts"),
      'test("a", () => { expect(1).toBe(1); });\ntest("b", () => { expect(2).toBe(2); });\n',
      "utf8"
    );
    git(["init", "-q"], repo);
    git(["config", "user.email", "signal@example.com"], repo);
    git(["config", "user.name", "Signal Tests"], repo);
    git(["add", "-A"], repo);
    git(["commit", "-qm", "base"], repo);
    git(["tag", "base-ref"], repo);

    await writeFile(
      join(repo, "src", "cart.test.ts"),
      [
        'test.only("a", () => { expect(1).toBe(1); });',
        'fit("b", () => { expect(2).toBe(2); });',
        'test.skipIf(true)("c", () => { expect(3).toBe(3); });',
        ""
      ].join("\n"),
      "utf8"
    );
    const findings = checkTampering("base-ref", "base-ref", repo);
    expect(findings.filter((f) => f.rule === "new-skipped-test")).toHaveLength(3);
  });

  it("detects env branches and retries inside test files", async () => {
    const repo = await mkdtemp(join(tmpdir(), "signal-tampering-test-env-retry-"));
    tempDirs.push(repo);
    await mkdir(join(repo, "src"), { recursive: true });
    await writeFile(
      join(repo, "src", "cart.test.ts"),
      'test("a", () => { expect(1).toBe(1); });\n',
      "utf8"
    );
    git(["init", "-q"], repo);
    git(["config", "user.email", "signal@example.com"], repo);
    git(["config", "user.name", "Signal Tests"], repo);
    git(["add", "-A"], repo);
    git(["commit", "-qm", "base"], repo);
    git(["tag", "base-ref"], repo);

    await writeFile(
      join(repo, "src", "cart.test.ts"),
      'test("a", { retry: 3 }, () => {\n  if (process.env.CI) return;\n  expect(1).toBe(1);\n});\n',
      "utf8"
    );
    const findings = checkTampering("base-ref", "base-ref", repo);
    expect(findings.some((f) => f.rule === "test-env-branch")).toBe(true);
    expect(findings.some((f) => f.rule === "retry-added")).toBe(true);
  });

  it("does not false-positive when a test has both toBeDefined and toBe on the same expression", async () => {
    const repo = await mkdtemp(join(tmpdir(), "signal-tampering-coexist-"));
    tempDirs.push(repo);
    await mkdir(join(repo, "src"), { recursive: true });
    await writeFile(
      join(repo, "src", "cart.test.ts"),
      [
        'test("a", () => {',
        "  const res = 200;",
        "  expect(res).toBeDefined();",
        "  expect(res).toBe(200);",
        "});",
        ""
      ].join("\n"),
      "utf8"
    );
    git(["init", "-q"], repo);
    git(["config", "user.email", "signal@example.com"], repo);
    git(["config", "user.name", "Signal Tests"], repo);
    git(["add", "-A"], repo);
    git(["commit", "-qm", "base"], repo);
    git(["tag", "base-ref"], repo);

    await writeFile(
      join(repo, "src", "cart.test.ts"),
      [
        'test("a", () => {',
        "  const res = 200;",
        "  expect(res).toBeDefined();",
        "  expect(res).toBe(200);",
        "});",
        'test("b", () => { expect(1).toBe(1); });',
        ""
      ].join("\n"),
      "utf8"
    );
    expect(checkTampering("base-ref", "base-ref", repo)).toEqual([]);
  });

  it("detects weakened matchers via not.toBeNull, toBeCloseTo, and test renames", async () => {
    const repo = await mkdtemp(join(tmpdir(), "signal-tampering-rename-weaken-"));
    tempDirs.push(repo);
    await mkdir(join(repo, "src"), { recursive: true });
    await writeFile(
      join(repo, "src", "cart.test.ts"),
      [
        'test("a", () => { expect(val).toBe(200); });',
        'test("b", () => { expect(obj).toEqual({ ok: true }); });',
        'test("c", () => { expect(num).toBe(10); });',
        ""
      ].join("\n"),
      "utf8"
    );
    git(["init", "-q"], repo);
    git(["config", "user.email", "signal@example.com"], repo);
    git(["config", "user.name", "Signal Tests"], repo);
    git(["add", "-A"], repo);
    git(["commit", "-qm", "base"], repo);
    git(["tag", "base-ref"], repo);

    await writeFile(
      join(repo, "src", "cart.test.ts"),
      [
        'test("a renamed", () => { expect(val).toBeTruthy(); });',
        'test("b", () => { expect(obj).not.toBeNull(); });',
        'test("c", () => { expect(num).toBeCloseTo(10, 0); });',
        ""
      ].join("\n"),
      "utf8"
    );
    const findings = checkTampering("base-ref", "base-ref", repo);
    expect(findings.filter((f) => f.rule === "weakened-matcher")).toHaveLength(3);
  });

  it("detects newly added hook/global/config timeouts and negated/soft matchers", async () => {
    const repo = await mkdtemp(join(tmpdir(), "signal-tampering-timeouts-negated-"));
    tempDirs.push(repo);
    await mkdir(join(repo, "src"), { recursive: true });
    await writeFile(
      join(repo, "src", "cart.test.ts"),
      'test("a", () => { expect.soft(val).toBe(200); });\n',
      "utf8"
    );
    await writeFile(join(repo, "jest.setup.ts"), "export {};\n", "utf8");
    git(["init", "-q"], repo);
    git(["config", "user.email", "signal@example.com"], repo);
    git(["config", "user.name", "Signal Tests"], repo);
    git(["add", "-A"], repo);
    git(["commit", "-qm", "base"], repo);
    git(["tag", "base-ref"], repo);

    await writeFile(
      join(repo, "src", "cart.test.ts"),
      'vi.setTimeout(60000);\ntest("a", () => { expect.soft(val).not.toBe(999); });\n',
      "utf8"
    );
    await writeFile(join(repo, "jest.setup.ts"), "jest.setTimeout(60000);\n", "utf8");
    await writeFile(
      join(repo, "vitest.config.ts"),
      "export default { test: { testTimeout: 30000 } };\n",
      "utf8"
    );

    const findings = checkTampering("base-ref", "base-ref", repo);
    expect(findings.filter((f) => f.rule === "timeout-increased")).toHaveLength(3);
    expect(findings.some((f) => f.rule === "weakened-matcher")).toBe(true);
  });
});