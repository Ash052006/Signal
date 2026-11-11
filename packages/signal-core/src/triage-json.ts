const ANSI_PATTERN = /\u001b\[[0-9;]*[A-Za-z]/g;

export function stripAnsi(value: string): string {
  return value.replace(ANSI_PATTERN, "");
}

export interface VitestAssertion {
  fullName?: string;
  title?: string;
  ancestorTitles?: string[];
  status?: string;
  failureMessages?: string[];
}

export interface VitestFileResult {
  name?: string;
  assertionResults?: VitestAssertion[];
}

export interface VitestReport {
  testResults?: VitestFileResult[];
}

function normalizeLabel(value: string): string {
  return stripAnsi(value)
    .replace(/\s*>\s*/g, " > ")
    .replace(/\s+/g, " ")
    .trim();
}

function assertionFullName(assertion: VitestAssertion): string {
  if (assertion.fullName) return assertion.fullName;
  const parts = [...(assertion.ancestorTitles ?? []), assertion.title ?? ""].filter(
    (part) => part.length > 0
  );
  return parts.join(" > ");
}

/** Parse JSON even when Vitest prints logs before or after the report. */
export function extractJson(stdout: string): unknown {
  const trimmed = stdout.trim();
  if (trimmed.length > 0) {
    try {
      return JSON.parse(trimmed);
    } catch {
      // Fall through to a line-start scan.
    }
  }

  const starts: number[] = [];
  for (const match of stdout.matchAll(/^\{/gm)) {
    if (match.index !== undefined) starts.push(match.index);
  }

  for (let index = starts.length - 1; index >= 0; index -= 1) {
    const start = starts[index];
    if (start === undefined) continue;
    const tail = stdout.slice(start);
    try {
      return JSON.parse(tail);
    } catch {
      const end = tail.lastIndexOf("}");
      if (end > 0) {
        try {
          return JSON.parse(tail.slice(0, end + 1));
        } catch {
          // Try an earlier line-start brace.
        }
      }
    }
  }

  throw new Error("Vitest did not emit a JSON report.");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function assertOptionalString(value: unknown, label: string): void {
  if (value !== undefined && typeof value !== "string") {
    throw new Error(`Vitest JSON report has a non-string ${label}.`);
  }
}

/** Parse and validate the Jest-compatible JSON structure Vitest emits. */
export function parseVitestReport(stdout: string): VitestReport {
  const value = extractJson(stdout);
  if (!isRecord(value)) {
    throw new Error("Vitest JSON report is not an object.");
  }
  if (!Array.isArray(value.testResults)) {
    throw new Error("Vitest JSON report is missing testResults.");
  }

  for (const file of value.testResults) {
    if (!isRecord(file)) {
      throw new Error("Vitest JSON report has a non-object testResults entry.");
    }
    const assertions = file.assertionResults;
    if (assertions === undefined) continue;
    if (!Array.isArray(assertions)) {
      throw new Error("Vitest JSON report has non-array assertionResults.");
    }
    for (const assertion of assertions) {
      if (!isRecord(assertion)) {
        throw new Error("Vitest JSON report has a non-object assertion.");
      }
      assertOptionalString(assertion.fullName, "fullName");
      assertOptionalString(assertion.title, "title");
      assertOptionalString(assertion.status, "status");
      if (assertion.ancestorTitles !== undefined) {
        if (
          !Array.isArray(assertion.ancestorTitles) ||
          assertion.ancestorTitles.some((item) => typeof item !== "string")
        ) {
          throw new Error("Vitest JSON report has invalid ancestorTitles.");
        }
      }
      if (assertion.failureMessages !== undefined) {
        if (
          !Array.isArray(assertion.failureMessages) ||
          assertion.failureMessages.some((item) => typeof item !== "string")
        ) {
          throw new Error("Vitest JSON report has invalid failureMessages.");
        }
      }
    }
  }

  return value as VitestReport;
}

/** All tests matching a full name, title, or trailing `suite > name` segment. */
function comparisonKey(value: string): string {
  return normalizeLabel(value).replace(/\s*\>\s*/g, " ").replace(/\s+/g, " ").trim();
}

export function findAssertions(
  report: VitestReport,
  requestedName: string
): VitestAssertion[] {
  const target = comparisonKey(requestedName);
  const exact: VitestAssertion[] = [];
  const suffix: VitestAssertion[] = [];

  for (const file of report.testResults ?? []) {
    for (const assertion of file.assertionResults ?? []) {
      const title = comparisonKey(assertion.title ?? "");
      const full = comparisonKey(assertionFullName(assertion));
      if (full === target || title === target) {
        exact.push(assertion);
      } else if (full.endsWith(` ${target}`)) {
        suffix.push(assertion);
      }
    }
  }

  return exact.length > 0 ? exact : suffix;
}

/** Find the first matching test. Use findAssertions when ambiguity matters. */
export function findAssertion(
  report: VitestReport,
  requestedName: string
): VitestAssertion | undefined {
  return findAssertions(report, requestedName)[0];
}

export function isFailedAssertion(assertion: VitestAssertion): boolean {
  const status = (assertion.status ?? "").toLowerCase();
  return status === "failed" || status === "fail";
}

export function isNotRunAssertion(assertion: VitestAssertion): boolean {
  const status = (assertion.status ?? "").toLowerCase();
  return status === "skipped" || status === "pending" || status === "todo" || status === "not_run";
}

/** Deduplicated first lines of all failure messages on one assertion. */
export function failureSignatures(assertion: VitestAssertion): string[] {
  const messages = Array.isArray(assertion.failureMessages)
    ? assertion.failureMessages
    : [];
  const signatures: string[] = [];

  for (const message of messages) {
    if (typeof message !== "string") continue;
    const firstLine = stripAnsi(message)
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0);
    if (firstLine) signatures.push(firstLine);
  }

  return [...new Set(signatures)];
}