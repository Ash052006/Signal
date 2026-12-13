import { mergeTests, normalizeTestId, normalizeName } from "./ids.js";
import type { ParseFormat, ParsedRun, TestCaseResult, TestStatus } from "./types.js";

type ConcreteFormat = Exclude<ParseFormat, "auto">;

const FILE_AND_NAME_SEPARATOR = " > ";

function splitFileAndName(raw: string): { file?: string; name: string } {
  const text = raw.trim();
  const index = text.indexOf(FILE_AND_NAME_SEPARATOR);
  if (index === -1) {
    return { name: normalizeName(text) };
  }
  return {
    file: text.slice(0, index).trim(),
    name: normalizeName(text.slice(index + FILE_AND_NAME_SEPARATOR.length))
  };
}

function makeTest(
  file: string | undefined,
  name: string,
  status: TestStatus,
  extra: { message?: string; durationMs?: number } = {}
): TestCaseResult {
  const cleanName = normalizeName(name);
  const test: TestCaseResult = {
    id: normalizeTestId(file, cleanName),
    name: cleanName,
    status
  };
  if (file) test.file = file;
  if (extra.message) test.message = extra.message;
  if (extra.durationMs !== undefined) test.durationMs = extra.durationMs;
  return test;
}

function parseVitest(output: string): ParsedRun {
  const tests: TestCaseResult[] = [];
  let currentFile: string | undefined;

  for (const line of output.split(/\r?\n/)) {
    const fileMatch = /^\s*[❯>]\s+(.+?)\s+\(\d+\s+tests?/.exec(line);
    if (fileMatch?.[1]) {
      currentFile = fileMatch[1].trim();
      continue;
    }
    const failLine = /^\s*FAIL\s+(.+)$/.exec(line);
    if (failLine?.[1]) {
      const parsed = splitFileAndName(failLine[1]);
      if (parsed.file) {
        currentFile = parsed.file;
        tests.push(makeTest(parsed.file, parsed.name, "failed"));
      } else {
        currentFile = normalizeName(failLine[1]);
      }
      continue;
    }
    const statusLine =
      /^\s*([✓✔×✕✗↓])\s+(.+?)(?:\s+(\d+)\s*ms)?\s*$/.exec(line);
    if (!statusLine?.[1] || !statusLine[2]) continue;
    const marker = statusLine[1];
    const parsed = splitFileAndName(statusLine[2]);
    const file = parsed.file ?? currentFile;
    const status: TestStatus =
      marker === "✓" || marker === "✔"
        ? "passed"
        : marker === "↓"
          ? "skipped"
          : "failed";
    const duration = statusLine[3] ? Number(statusLine[3]) : undefined;
    tests.push(makeTest(file, parsed.name, status, { durationMs: duration }));
  }

  return {
    format: "vitest",
    tests: mergeTests(tests),
    warnings: tests.length === 0 ? ["No test results found in vitest output."] : []
  };
}

function parseJest(output: string): ParsedRun {
  const tests: TestCaseResult[] = [];
  const bullets: TestCaseResult[] = [];
  let currentFile: string | undefined;
  let explicitLines = 0;

  for (const line of output.split(/\r?\n/)) {
    const fileMatch = /^(PASS|FAIL)\s+(\S+)/.exec(line);
    if (fileMatch?.[2]) {
      currentFile = fileMatch[2];
      continue;
    }
    const pass = /^\s*✓\s+(.+?)(?:\s+\(\d+\s*ms\))?\s*$/.exec(line);
    if (pass?.[1]) {
      tests.push(makeTest(currentFile, pass[1], "passed"));
      explicitLines += 1;
      continue;
    }
    const fail = /^\s*✕\s+(.+?)(?:\s+\(\d+\s*ms\))?\s*$/.exec(line);
    if (fail?.[1]) {
      tests.push(makeTest(currentFile, fail[1], "failed"));
      explicitLines += 1;
      continue;
    }
    const skip = /^\s*○\s+skipped\s+(.+)$/.exec(line);
    if (skip?.[1]) {
      tests.push(makeTest(currentFile, skip[1], "skipped"));
      explicitLines += 1;
      continue;
    }
    const bullet = /^\s*●\s+(.+)$/.exec(line);
    if (bullet?.[1] && !/^Console\b/.test(bullet[1])) {
      bullets.push(makeTest(currentFile, bullet[1], "failed"));
    }
  }

  if (explicitLines === 0) tests.push(...bullets);
  return {
    format: "jest",
    tests: mergeTests(tests),
    warnings: tests.length === 0 ? ["No test results found in Jest output."] : []
  };
}

function parsePytest(output: string): ParsedRun {
  const tests: TestCaseResult[] = [];
  for (const line of output.split(/\r?\n/)) {
    const summary = /^(FAILED|ERROR)\s+(\S+?)(?:\s+-\s+(.*))?$/.exec(line.trim());
    if (summary?.[2]) {
      const location = summary[2];
      const separator = location.indexOf("::");
      const file = separator === -1 ? undefined : location.slice(0, separator);
      const name = separator === -1 ? location : location.slice(separator + 2);
      tests.push(makeTest(file, name, "failed", { message: summary[3]?.trim() }));
      continue;
    }
    const verbose = /^(\S+::\S+)\s+(PASSED|FAILED|SKIPPED|ERROR)\b/.exec(line.trim());
    if (verbose?.[1] && verbose[2]) {
      const separator = verbose[1].indexOf("::");
      const file = separator === -1 ? undefined : verbose[1].slice(0, separator);
      const name = separator === -1 ? verbose[1] : verbose[1].slice(separator + 2);
      const status: TestStatus =
        verbose[2] === "PASSED" ? "passed" : verbose[2] === "SKIPPED" ? "skipped" : "failed";
      tests.push(makeTest(file, name, status));
    }
  }
  return {
    format: "pytest",
    tests: mergeTests(tests),
    warnings: tests.length === 0 ? ["No test results found in pytest output."] : []
  };
}

function parseGo(output: string): ParsedRun {
  const tests: TestCaseResult[] = [];
  const lines = output.split(/\r?\n/);
  let current: { name: string; status: TestStatus } | undefined;
  let message: string | undefined;

  const flush = (): void => {
    if (!current) return;
    tests.push(makeTest(undefined, current.name, current.status, { message }));
    current = undefined;
    message = undefined;
  };

  for (const line of lines) {
    const marker = /^--- (FAIL|PASS|SKIP): (\S+)(?:\s+\([\d.]+s\))?/.exec(line);
    if (marker?.[1] && marker[2]) {
      flush();
      current = {
        name: marker[2],
        status: marker[1] === "PASS" ? "passed" : marker[1] === "SKIP" ? "skipped" : "failed"
      };
      continue;
    }
    if (current && /^\s+\S+_test\.go:\d+:/.test(line)) {
      message = message ? `${message}\n${line.trim()}` : line.trim();
      continue;
    }
    if (current && /^(=== RUN|ok\s|FAIL\s|PASS$)/.test(line)) flush();
  }
  flush();

  return {
    format: "go",
    tests: mergeTests(tests),
    warnings: tests.length === 0 ? ["No test results found in Go test output."] : []
  };
}

function decodeXml(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function parseJunitXml(output: string): ParsedRun {
  const tests: TestCaseResult[] = [];
  const testcase = /<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g;
  let match: RegExpExecArray | null;

  while ((match = testcase.exec(output)) !== null) {
    const attrs = match[1] ?? "";
    const body = match[2] ?? "";
    const attribute = (name: string): string | undefined => {
      const found = new RegExp(`(?:^|\\s)${name}=(?:"([^"]*)"|'([^']*)')`).exec(attrs);
      const raw = found?.[1] ?? found?.[2];
      return raw === undefined ? undefined : decodeXml(raw);
    };
    const name = attribute("name") ?? "unnamed test";
    const file = attribute("file") ?? attribute("classname");
    const time = attribute("time");
    const failureMessage = /<(?:failure|error)\b[^>]*\bmessage="([^"]*)"/.exec(body);
    const status: TestStatus = /<(?:failure|error)\b/.test(body)
      ? "failed"
      : /<skipped\b/.test(body)
        ? "skipped"
        : "passed";
    tests.push(
      makeTest(file, name, status, {
        message: failureMessage?.[1] ? decodeXml(failureMessage[1]) : undefined,
        durationMs: time === undefined ? undefined : Math.round(Number(time) * 1000)
      })
    );
  }

  return {
    format: "junit-xml",
    tests: mergeTests(tests),
    warnings: tests.length === 0 ? ["No <testcase> elements found in JUnit XML."] : []
  };
}

function parseGeneric(output: string): ParsedRun {
  const tests: TestCaseResult[] = [];
  for (const line of output.split(/\r?\n/)) {
    const tap = /^(not ok|ok)\s+\d+\s*(?:-\s*)?(.+)$/.exec(line.trim());
    if (tap?.[1] && tap[2]) {
      tests.push(makeTest(undefined, tap[2], tap[1] === "ok" ? "passed" : "failed"));
      continue;
    }
    const prefixed = /^(FAIL(?:ED)?|PASS(?:ED)?)\s*:\s*(.+)$/i.exec(line.trim());
    if (prefixed?.[1] && prefixed[2]) {
      tests.push(
        makeTest(undefined, prefixed[2], /^FAIL/i.test(prefixed[1]) ? "failed" : "passed")
      );
      continue;
    }
    const marked = /^\s*([✗✔])\s+(.+)$/.exec(line);
    if (marked?.[1] && marked[2]) {
      tests.push(makeTest(undefined, marked[2], marked[1] === "✔" ? "passed" : "failed"));
    }
  }
  return {
    format: "generic",
    tests: mergeTests(tests),
    warnings: tests.length === 0 ? ["No test results found in generic output."] : []
  };
}

export function detectFormat(output: string): ConcreteFormat {
  if (/<testcase\b/.test(output)) return "junit-xml";
  if (/^--- (?:FAIL|PASS|SKIP):/m.test(output)) return "go";
  if (/^(?:FAILED|ERROR)\s+\S+::/m.test(output) || /short test summary info/.test(output)) {
    return "pytest";
  }
  if (/❯/.test(output) || /Test Files\s+\d+/.test(output) || /↓/.test(output)) return "vitest";
  if (/^\s*●\s+/m.test(output)) return "jest";
  if (/^(?:PASS|FAIL)\s+\S+/m.test(output)) return "jest";
  if (/[✓✔×✕✗]/.test(output)) return "vitest";
  return "generic";
}

const PARSERS: Record<ConcreteFormat, (output: string) => ParsedRun> = {
  vitest: parseVitest,
  jest: parseJest,
  pytest: parsePytest,
  "junit-xml": parseJunitXml,
  go: parseGo,
  generic: parseGeneric
};

/** Parse a captured test run into stable test cases. Pure and deterministic. */
export function parseTestOutput(output: string, format: ParseFormat = "auto"): ParsedRun {
  const resolved: ConcreteFormat = format === "auto" ? detectFormat(output) : format;
  return PARSERS[resolved](output);
}
