import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { analyzeFilePair } from "./check-tampering-ast.js";
import type {
  CheckTamperingFinding,
  CheckTamperingRule,
  CheckTamperingSeverity
} from "./check-tampering-types.js";
import { isTestFile, parseUnifiedDiff } from "./tampering.js";

const SOURCE_FILE = /\.(?:js|jsx|ts|tsx|mjs|cjs|mts|cts)$/;
const SNAPSHOT_FILE = /(?:^|\/)__snapshots__\/|\.snap$/;
const CONFIG_FILE =
  /(?:^|\/)(?:(?:vitest|vite|jest)\.config\.[cm]?[jt]s|(?:vitest|jest)\.setup\.[cm]?[jt]s|setupTests\.[cm]?[jt]s|(?:vitest|jest)\.config\.json|package\.json)$/;

function git(args: string[], cwd: string): string {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"]
    });
  } catch (error) {
    const failure = error as { stderr?: string | Buffer; message?: string };
    const stderr =
      typeof failure.stderr === "string"
        ? failure.stderr
        : Buffer.isBuffer(failure.stderr)
          ? failure.stderr.toString("utf8")
          : "";
    throw new Error(
      `git ${args.join(" ")} failed: ${stderr.trim() || failure.message || "unknown error"}`
    );
  }
}

function readAtRef(ref: string, path: string, cwd: string): string {
  try {
    return git(["show", `${ref}:${path}`], cwd);
  } catch {
    return "";
  }
}

function readWorkingTree(repoRoot: string, path: string): string {
  try {
    return readFileSync(join(repoRoot, path), "utf8");
  } catch {
    return "";
  }
}

const SEVERITY_RANK: Record<CheckTamperingSeverity, number> = {
  HIGH: 0,
  MEDIUM: 1,
  LOW: 2
};

function sortFindings(findings: CheckTamperingFinding[]): CheckTamperingFinding[] {
  const seen = new Set<string>();
  return findings
    .filter((finding) => {
      const key = `${finding.severity}:${finding.rule}:${finding.file}:${finding.line}:${finding.evidence}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort(
      (a, b) =>
        SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
        a.file.localeCompare(b.file) ||
        a.line - b.line ||
        a.rule.localeCompare(b.rule)
    );
}

function finding(
  severity: CheckTamperingSeverity,
  rule: CheckTamperingRule,
  file: string,
  line: number,
  evidence: string
): CheckTamperingFinding {
  return { severity, rule, file, line, evidence };
}

export interface CheckTamperingOptions {
  /** Compare merge-base to the working tree (default true) or to headRef. */
  includeWorkingTree?: boolean;
}

/**
 * Compare the merge base of two refs with the head ref or working tree and
 * return tampering findings from changed JS/TS files. Refs are resolved to commit
 * SHAs up front so a concurrent ref move cannot mix two different revisions.
 * Throws only when git itself cannot read the refs or repository.
 */
export function checkTampering(
  baseRef: string,
  headRef: string,
  cwd: string,
  options: CheckTamperingOptions = {}
): CheckTamperingFinding[] {
  const includeWorkingTree = options.includeWorkingTree ?? true;
  if (baseRef.trim().length === 0 || headRef.trim().length === 0) {
    throw new Error("baseRef and headRef are required.");
  }

  const repoRoot = git(["rev-parse", "--show-toplevel"], cwd).trim();
  const baseSha = git(["rev-parse", "--verify", `${baseRef}^{commit}`], repoRoot).trim();
  const headSha = git(["rev-parse", "--verify", `${headRef}^{commit}`], repoRoot).trim();
  const mergeBase = git(["merge-base", baseSha, headSha], repoRoot).trim();
  const diffArgs = [
    "diff",
    "--no-ext-diff",
    "--no-color",
    "--find-renames",
    "--unified=0",
    mergeBase
  ];
  if (!includeWorkingTree) diffArgs.push(headSha);
  const diff = git(diffArgs, repoRoot);

  const findings: CheckTamperingFinding[] = [];

  for (const file of parseUnifiedDiff(diff)) {
    if (SNAPSHOT_FILE.test(file.path)) {
      findings.push(
        finding("LOW", "snapshot-changed", file.path, 1, "Snapshot file changed")
      );
      continue;
    }

    if (file.deleted) {
      if (isTestFile(file.path)) {
        findings.push(
          finding("HIGH", "deleted-test-file", file.path, 1, "Test file deleted")
        );
      }
      continue;
    }

    if (file.oldPath && isTestFile(file.oldPath) && !isTestFile(file.path)) {
      findings.push(
        finding(
          "HIGH",
          "deleted-test-file",
          file.path,
          1,
          `Test file moved out of the test tree: ${file.oldPath} -> ${file.path}`
        )
      );
      continue;
    }

    const configFile = CONFIG_FILE.test(file.path);
    if (!SOURCE_FILE.test(file.path) && !configFile) continue;

    const beforePath = file.oldPath ?? file.path;
    const before = file.oldPath
      ? readAtRef(mergeBase, beforePath, repoRoot)
      : file.added.length === 0 && file.removed.length === 0
        ? readAtRef(mergeBase, file.path, repoRoot)
        : "";
    const after = includeWorkingTree
      ? readWorkingTree(repoRoot, file.path)
      : readAtRef(headSha, file.path, repoRoot);
    if (before.includes("\0") || after.includes("\0")) continue;

    const addedLines = new Set(
      file.added
        .map((line) => line.lineNumber)
        .filter((line): line is number => line !== undefined)
    );

    findings.push(
      ...analyzeFilePair({
        path: file.path,
        before,
        after,
        addedLines,
        testFile: isTestFile(file.path) || isTestFile(beforePath),
        configFile
      })
    );
  }

  if (includeWorkingTree) {
    const untracked = git(
      ["ls-files", "--others", "--exclude-standard", "-z"],
      repoRoot
    )
      .split("\0")
      .filter((path) => path.length > 0);

    for (const path of untracked) {
      if (SNAPSHOT_FILE.test(path)) {
        findings.push(finding("LOW", "snapshot-changed", path, 1, "Snapshot file changed"));
        continue;
      }

      const configFile = CONFIG_FILE.test(path);
      if (!SOURCE_FILE.test(path) && !configFile) continue;

      const content = readWorkingTree(repoRoot, path);
      if (content.includes("\0")) continue;
      const lineCount = content.length === 0 ? 0 : content.split(/\r?\n/).length;
      const addedLines = new Set(
        Array.from({ length: lineCount }, (_value, index) => index + 1)
      );

      findings.push(
        ...analyzeFilePair({
          path,
          before: "",
          after: content,
          addedLines,
          testFile: isTestFile(path),
          configFile
        })
      );
    }
  }

  return sortFindings(findings);
}