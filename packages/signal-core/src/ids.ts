import type { TestCaseResult } from "./types.js";

/** Collapse whitespace so the same test matches across reporters. */
export function normalizeName(name: string): string {
  return name.replace(/\s+/g, " ").trim();
}

/** Build the stable identity used everywhere: `file::name`. */
export function normalizeTestId(file: string | undefined, name: string): string {
  const cleanName = normalizeName(name);
  const cleanFile = file?.replace(/\\/g, "/").replace(/^\.\//, "").trim();
  return cleanFile ? `${cleanFile}::${cleanName}` : cleanName;
}

export function testId(test: Pick<TestCaseResult, "id" | "file" | "name">): string {
  return test.id || normalizeTestId(test.file, test.name);
}

/** Merge duplicate observations of one test, preferring a failure. */
export function mergeTests(tests: TestCaseResult[]): TestCaseResult[] {
  const byId = new Map<string, TestCaseResult>();
  for (const test of tests) {
    const id = testId(test);
    const existing = byId.get(id);
    if (!existing) {
      byId.set(id, { ...test, id });
      continue;
    }
    const winner = existing.status === "failed" || test.status !== "failed" ? existing : test;
    byId.set(id, {
      ...winner,
      id,
      file: winner.file ?? existing.file ?? test.file,
      message: winner.message ?? existing.message ?? test.message,
      durationMs: winner.durationMs ?? existing.durationMs ?? test.durationMs
    });
  }
  return [...byId.values()];
}
