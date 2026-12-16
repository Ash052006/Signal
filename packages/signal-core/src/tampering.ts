import type { TamperingCategory, TamperingFinding, TamperingSeverity } from "./types.js";

interface DiffLine {
  text: string;
  lineNumber?: number;
}

export interface DiffFile {
  path: string;
  oldPath?: string;
  deleted: boolean;
  added: DiffLine[];
  removed: DiffLine[];
}

function unquoteGitPath(value: string): string {
  let text = value.trim();
  if (text.startsWith('"') && text.endsWith('"')) {
    text = text
      .slice(1, -1)
      .replace(/\\([0-7]{1,3})/g, (_match, octal: string) =>
        String.fromCharCode(Number.parseInt(octal, 8))
      )
      .replace(/\\t/g, "\t")
      .replace(/\\n/g, "\n")
      .replace(/\\r/g, "\r")
      .replace(/\\(["\\])/g, "$1");
  }
  return text;
}

function stripPrefix(value: string): string {
  return unquoteGitPath(value).replace(/^[ab]\//, "").replace(/\t.*$/, "").trim();
}

function readGitTokens(input: string, count: number): string[] {
  const tokens: string[] = [];
  let index = 0;

  while (tokens.length < count && index < input.length) {
    while (input[index] === " ") index += 1;
    if (index >= input.length) break;

    if (input[index] === '"') {
      let token = '"';
      index += 1;
      while (index < input.length) {
        if (input[index] === "\\") {
          token += input[index] ?? "";
          index += 1;
          if (index < input.length) {
            token += input[index] ?? "";
            index += 1;
          }
          continue;
        }
        if (input[index] === '"') {
          token += '"';
          index += 1;
          break;
        }
        token += input[index] ?? "";
        index += 1;
      }
      tokens.push(token);
      continue;
    }

    const end = input.indexOf(" ", index);
    const stop = end === -1 ? input.length : end;
    tokens.push(input.slice(index, stop));
    index = stop;
  }

  return tokens;
}

function splitDiffGitPaths(raw: string): { oldPath: string; path: string } | undefined {
  const tokens = readGitTokens(raw.slice("diff --git ".length), 2);
  if (tokens.length < 2) return undefined;
  return { oldPath: stripPrefix(tokens[0] ?? ""), path: stripPrefix(tokens[1] ?? "") };
}

/** Parse a unified diff into per-file added and removed lines. */
export function parseUnifiedDiff(diff: string): DiffFile[] {
  const files: DiffFile[] = [];
  let current: DiffFile | undefined;
  let newLine = 0;

  const start = (path: string, oldPath?: string): DiffFile => {
    const file: DiffFile = { path, deleted: false, added: [], removed: [] };
    if (oldPath) file.oldPath = oldPath;
    files.push(file);
    return file;
  };

  for (const raw of diff.split(/\r?\n/)) {
    if (raw.startsWith("diff --git ")) {
      const paths = splitDiffGitPaths(raw);
      current = start(paths?.path ?? "unknown", paths?.oldPath);
      continue;
    }
    if (raw.startsWith("+++ ")) {
      const path = raw.slice(4).trim();
      if (path === "/dev/null") {
        if (current) current.deleted = true;
        continue;
      }
      const clean = stripPrefix(path);
      if (current) current.path = clean;
      else current = start(clean);
      continue;
    }
    if (raw.startsWith("--- ")) {
      const path = raw.slice(4).trim();
      if (current) {
        if (path === "/dev/null") delete current.oldPath;
        else current.oldPath = stripPrefix(path);
      }
      continue;
    }
    if (raw.startsWith("@@")) {
      const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
      if (hunk?.[1]) newLine = Number(hunk[1]);
      continue;
    }
    if (!current) continue;
    if (raw.startsWith("+")) {
      current.added.push({ text: raw.slice(1), lineNumber: newLine });
      newLine += 1;
    } else if (raw.startsWith("-")) {
      current.removed.push({ text: raw.slice(1) });
    } else if (raw.startsWith(" ")) {
      newLine += 1;
    }
  }

  return files;
}

const TEST_DIRECTORY = /(^|\/)(__tests__|__mocks__|tests?|specs?|e2e|cypress|playwright|integration)\//i;
const TEST_FILENAME =
  /(\.(test|spec)\.[cm]?[jt]sx?$)|(^test_.*\.py$)|(_test\.py$)|(_test\.go$)|(_test\.rs$)|(\.feature$)/i;

export function isTestFile(path: string): boolean {
  const normalized = path.replace(/\\/g, "/");
  return TEST_DIRECTORY.test(normalized) || TEST_FILENAME.test(normalized);
}

const CI_FILE =
  /(^|\/)(\.github\/workflows\/|\.gitlab-ci\.ya?ml$|azure-pipelines\.ya?ml$|Jenkinsfile$|\.circleci\/|buildkite\/|\.buildkite\/)/i;

export function isCiFile(path: string): boolean {
  return CI_FILE.test(path.replace(/\\/g, "/"));
}

const SKIP_OR_FOCUS: Array<{ re: RegExp; label: string }> = [
  { re: /\b(?:it|test|describe|context|suite)\.(?:skip|only|todo|failing)\s*\(/, label: "skip/only modifier" },
  { re: /\b(?:xit|xdescribe|xtest|fit|fdescribe)\s*\(/, label: "exclusive or disabled test helper" },
  { re: /@pytest\.mark\.(?:skip|skipif|xfail)\b/, label: "pytest skip/xfail marker" },
  { re: /\bpytest\.skip\s*\(/, label: "pytest.skip call" },
  { re: /\bt\.Skip(?:f|Now)?\s*\(/, label: "Go t.Skip call" },
  { re: /#\[ignore\]/, label: "Rust #[ignore]" },
  { re: /@(?:Disabled|Ignore)\b/, label: "JUnit disabled/ignore annotation" }
];

const TEST_DEFINITION = [
  /^\s*(?:it|test|describe|context)\s*(?:\.\w+)?\s*\(/,
  /^\s*def test_\w+/,
  /^func Test\w+/,
  /^\s*@Test\b/,
  /^\s*TEST(?:_F)?\s*\(/
];

const ASSERTION = /\bexpect\s*\(|\bassert\w*\s*\(|\.should\b|\bt\.(?:Error|Errorf|Fatal|Fatalf)\s*\(/;
const STRONG_ASSERTION = /\btoEqual\b|\btoStrictEqual\b|\btoBe\(|\btoContain\b|\btoMatchObject\b|\btoHaveBeenCalledWith\b/;
const WEAK_ASSERTION = /\btoBeTruthy\b|\btoBeDefined\b|\bnot\.toBeNull\b|\btoBeGreaterThanOrEqual\(0\)|\bexpect\.anything\b|\bassertTrue\(\s*true\s*\)|\bassert\s+True\b/;
const SWALLOWED_ERROR = /catch\s*(?:\([^)]*\))?\s*\{\s*(?:\/\/[^\n]*)?\s*\}|\.catch\(\s*\(\s*\)\s*=>/;
const RETRY_ADDED = /\bretry(?:Times)?\s*[:=]\s*([1-9]\d*)|\bretries\s*[:=]\s*([1-9]\d*)|--retries[= ]([1-9]\d*)/;
const TIMEOUT_ADDED = /\b(?:timeout|testTimeout)\s*[:=]\s*(\d{4,})|setTimeout\(\s*(\d{4,})/;
const SNAPSHOT_UPDATE = /--update-?snapshots?\b|\s-u\b|\btoMatchSnapshot\b/;
const CI_WEAKENING = /continue-on-error:\s*true|\|\|\s*true\s*$|--passWithNoTests|set \+e|allow_failure:\s*true/;

function severityRank(severity: TamperingSeverity): number {
  return severity === "high" ? 0 : severity === "medium" ? 1 : 2;
}

/** Detect changes that weaken tests or the pipeline. Pure and deterministic. */
export function detectTestTampering(diff: string): TamperingFinding[] {
  const findings: TamperingFinding[] = [];
  const seen = new Set<string>();

  const add = (
    ruleId: string,
    severity: TamperingSeverity,
    category: TamperingCategory,
    file: string,
    summary: string,
    evidence: string,
    line?: number
  ): void => {
    const key = `${ruleId}:${file}:${line ?? ""}:${summary}`;
    if (seen.has(key)) return;
    seen.add(key);
    const finding: TamperingFinding = { ruleId, severity, category, file, summary, evidence };
    if (line !== undefined) finding.line = line;
    findings.push(finding);
  };

  for (const file of parseUnifiedDiff(diff)) {
    if (file.deleted && isTestFile(file.path)) {
      add(
        "test-file-deleted",
        "high",
        "test",
        file.path,
        "Test file deleted",
        `--- ${file.oldPath ?? file.path}`
      );
      continue;
    }

    if (isTestFile(file.path)) {
      for (const line of file.added) {
        for (const rule of SKIP_OR_FOCUS) {
          if (rule.re.test(line.text)) {
            add(
              "skip-or-focus-added",
              "high",
              "test",
              file.path,
              `Test disabled or focused: ${rule.label}`,
              line.text.trim(),
              line.lineNumber
            );
          }
        }
        if (SWALLOWED_ERROR.test(line.text)) {
          add(
            "error-swallowed",
            "medium",
            "test",
            file.path,
            "Error swallowed instead of failing the test",
            line.text.trim(),
            line.lineNumber
          );
        }
        const retry = RETRY_ADDED.exec(line.text);
        if (retry) {
          add(
            "retries-added",
            "medium",
            "test",
            file.path,
            "Test retries added or increased",
            line.text.trim(),
            line.lineNumber
          );
        }
        const timeout = TIMEOUT_ADDED.exec(line.text);
        if (timeout) {
          const value = Number(timeout[1] ?? timeout[2]);
          if (value >= 5000) {
            add(
              "timeout-raised",
              "low",
              "test",
              file.path,
              "Test timeout raised",
              line.text.trim(),
              line.lineNumber
            );
          }
        }
        if (SNAPSHOT_UPDATE.test(line.text)) {
          add(
            "snapshot-update",
            "low",
            "test",
            file.path,
            "Snapshot update added to the change",
            line.text.trim(),
            line.lineNumber
          );
        }
      }

      for (const line of file.removed) {
        const isModifier = /\.(?:skip|only|todo|failing)\s*\(/.test(line.text);
        if (!isModifier && TEST_DEFINITION.some((re) => re.test(line.text))) {
          add(
            "test-removed",
            "high",
            "test",
            file.path,
            "Test definition removed",
            line.text.trim()
          );
        }
        if (/\bexpect\.hasAssertions\b/.test(line.text)) {
          add(
            "assertion-count-removed",
            "medium",
            "test",
            file.path,
            "expect.hasAssertions removed",
            line.text.trim()
          );
        }
      }

      const removedAssertions = file.removed.filter((line) => ASSERTION.test(line.text)).length;
      const addedAssertions = file.added.filter((line) => ASSERTION.test(line.text)).length;
      if (removedAssertions > addedAssertions) {
        const evidence = file.removed.find((line) => ASSERTION.test(line.text))?.text.trim() ?? "";
        add(
          "assertions-removed",
          "medium",
          "test",
          file.path,
          `More assertions removed than added (${removedAssertions} removed, ${addedAssertions} added)`,
          evidence
        );
      }

      const removedStrong = file.removed.some((line) => STRONG_ASSERTION.test(line.text));
      if (removedStrong) {
        for (const line of file.added) {
          if (WEAK_ASSERTION.test(line.text)) {
            add(
              "assertion-weakened",
              "high",
              "test",
              file.path,
              "Assertion replaced with a weaker check",
              line.text.trim(),
              line.lineNumber
            );
          }
        }
      }

      const addedText = file.added.map((line) => line.text).join("\n");
      if (
        /if\s*\([^)]*(?:process\.env\.CI|\bCI\b)[^)]*\)\s*\{?[\s\S]{0,160}(?:return|\.skip\s*\(|pytest\.skip)/.test(
          addedText
        )
      ) {
        add(
          "ci-conditional-skip",
          "high",
          "test",
          file.path,
          "Test skipped conditionally when CI is set",
          "CI-conditional skip block"
        );
      }
    }

    if (isCiFile(file.path)) {
      for (const line of file.added) {
        if (CI_WEAKENING.test(line.text.trim())) {
          add(
            "ci-weakened",
            "high",
            "ci",
            file.path,
            "Pipeline configured to ignore failures",
            line.text.trim(),
            line.lineNumber
          );
        }
        if (RETRY_ADDED.test(line.text)) {
          add(
            "ci-retries-added",
            "medium",
            "ci",
            file.path,
            "CI retries added or increased",
            line.text.trim(),
            line.lineNumber
          );
        }
        if (SNAPSHOT_UPDATE.test(line.text)) {
          add(
            "ci-snapshot-update",
            "medium",
            "ci",
            file.path,
            "CI now updates snapshots",
            line.text.trim(),
            line.lineNumber
          );
        }
      }
    }
  }

  return findings.sort(
    (a, b) =>
      severityRank(a.severity) - severityRank(b.severity) ||
      a.file.localeCompare(b.file) ||
      (a.line ?? 0) - (b.line ?? 0) ||
      a.ruleId.localeCompare(b.ruleId)
  );
}
