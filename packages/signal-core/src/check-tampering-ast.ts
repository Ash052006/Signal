import * as ts from "typescript";
import type {
  CheckTamperingFinding,
  CheckTamperingRule,
  CheckTamperingSeverity
} from "./check-tampering-types.js";

export interface FilePairInput {
  path: string;
  before: string;
  after: string;
  addedLines: Set<number>;
  testFile: boolean;
  configFile: boolean;
}

interface TestRecord {
  key: string;
  name: string;
  call: ts.CallExpression;
  callback?: ts.ArrowFunction | ts.FunctionExpression;
  bodyText: string;
  expectCount: number;
  expectActuals: string[];
  line: number;
  disabled: boolean;
}

interface ExpectRecord {
  testKey: string;
  actual: string;
  matcher: string;
  matcherArg: string;
  negated: boolean;
  line: number;
  inTry: boolean;
}

interface TimeoutRecord {
  key: string;
  kind: "test" | "hook" | "global" | "config";
  testKey?: string;
  value: number;
  line: number;
  evidence: string;
}

interface RetryRecord {
  name: string;
  value: number;
  line: number;
  evidence: string;
}

interface DisabledMarker {
  key: string;
  kind: "skip" | "todo" | "only";
  line: number;
  evidence: string;
}

const STRONG_MATCHERS = new Set(["toBe", "toEqual", "toStrictEqual"]);
const WEAK_MATCHERS = new Set(["toBeTruthy", "toBeDefined", "toBeCloseTo"]);
const HOOKS = new Set(["beforeAll", "beforeEach", "afterAll", "afterEach"]);

function severity(rank: CheckTamperingSeverity): number {
  return rank === "HIGH" ? 0 : rank === "MEDIUM" ? 1 : 2;
}

function add(
  findings: CheckTamperingFinding[],
  level: CheckTamperingSeverity,
  rule: CheckTamperingRule,
  file: string,
  line: number,
  evidence: string
): void {
  findings.push({ severity: level, rule, file, line, evidence });
}

function parse(filePath: string, source: string): ts.SourceFile {
  return ts.createSourceFile(
    filePath,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKind(filePath)
  );
}

function scriptKind(filePath: string): ts.ScriptKind {
  if (filePath.endsWith(".json")) return ts.ScriptKind.JSON;
  if (filePath.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (filePath.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (/\.(?:ts|mts|cts)$/.test(filePath)) return ts.ScriptKind.TS;
  if (/\.(?:js|mjs|cjs)$/.test(filePath)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
}

function normalize(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function truncate(value: string, max = 200): string {
  const clean = normalize(value);
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function lineOf(sourceFile: ts.SourceFile, node: ts.Node): number {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
}

function lineText(sourceFile: ts.SourceFile, line: number): string {
  const lines = sourceFile.text.split(/\r?\n/);
  return truncate(lines[line - 1] ?? "");
}

function evidenceFor(sourceFile: ts.SourceFile, node: ts.Node): string {
  const line = lineOf(sourceFile, node);
  return lineText(sourceFile, line) || truncate(node.getText(sourceFile));
}

function stringValue(expression: ts.Expression | undefined): string | undefined {
  if (!expression) return undefined;
  if (ts.isStringLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression)) {
    return expression.text;
  }
  return undefined;
}

function calleeParts(expression: ts.Expression): string[] {
  if (ts.isIdentifier(expression)) return [expression.text];
  if (ts.isPropertyAccessExpression(expression)) {
    return [...calleeParts(expression.expression), expression.name.text];
  }
  if (ts.isCallExpression(expression)) return calleeParts(expression.expression);
  if (ts.isParenthesizedExpression(expression)) return calleeParts(expression.expression);
  return [];
}

function isTestCall(parts: string[]): boolean {
  const base = parts[0];
  return (
    base === "it" ||
    base === "test" ||
    base === "xit" ||
    base === "xtest" ||
    base === "fit" ||
    base === "ftest"
  );
}

function isDescribeCall(parts: string[]): boolean {
  const base = parts[0];
  return base === "describe" || base === "xdescribe" || base === "fdescribe";
}

function isDisabled(parts: string[]): boolean {
  if (
    parts.includes("skip") ||
    parts.includes("todo") ||
    parts.includes("only") ||
    parts.includes("skipIf") ||
    parts.includes("runIf")
  ) {
    return true;
  }
  const base = parts[0];
  return (
    base === "xit" ||
    base === "xtest" ||
    base === "xdescribe" ||
    base === "fit" ||
    base === "ftest" ||
    base === "fdescribe"
  );
}

function disabledKind(parts: string[]): "skip" | "todo" | "only" {
  if (parts.includes("todo")) return "todo";
  const base = parts[0];
  if (parts.includes("only") || base === "fit" || base === "ftest" || base === "fdescribe") {
    return "only";
  }
  return "skip";
}

function nameOfCall(call: ts.CallExpression, sourceFile: ts.SourceFile): string {
  const name = call.arguments[0] ? stringValue(call.arguments[0]) : undefined;
  return name !== undefined
    ? normalize(name)
    : `<anonymous at line ${lineOf(sourceFile, call)}>`;
}

function isOuterCall(node: ts.CallExpression): boolean {
  return !(node.parent && ts.isCallExpression(node.parent) && node.parent.expression === node);
}

function suitePath(sourceFile: ts.SourceFile, node: ts.Node): string[] {
  const names: string[] = [];
  let current: ts.Node | undefined = node.parent;
  while (current) {
    if (
      ts.isCallExpression(current) &&
      isOuterCall(current) &&
      isDescribeCall(calleeParts(current.expression))
    ) {
      names.unshift(nameOfCall(current, sourceFile));
    }
    current = current.parent;
  }
  return names;
}

function findCallback(
  call: ts.CallExpression
): ts.ArrowFunction | ts.FunctionExpression | undefined {
  for (const argument of call.arguments) {
    if (ts.isArrowFunction(argument) || ts.isFunctionExpression(argument)) {
      return argument;
    }
  }
  return undefined;
}

function isExpectCall(node: ts.CallExpression): boolean {
  if (ts.isIdentifier(node.expression) && node.expression.text === "expect") {
    return true;
  }
  return (
    ts.isPropertyAccessExpression(node.expression) &&
    ts.isIdentifier(node.expression.expression) &&
    node.expression.expression.text === "expect" &&
    (node.expression.name.text === "soft" || node.expression.name.text === "poll")
  );
}

function collectExpectCalls(sourceFile: ts.SourceFile, root: ts.Node): ts.CallExpression[] {
  const calls: ts.CallExpression[] = [];
  walk(root, (node) => {
    if (ts.isCallExpression(node) && isExpectCall(node)) {
      calls.push(node);
    }
  });
  return calls;
}

function collectTests(sourceFile: ts.SourceFile): TestRecord[] {
  const tests: TestRecord[] = [];
  const keyCounts = new Map<string, number>();
  walk(sourceFile, (node) => {
    if (!ts.isCallExpression(node) || !isOuterCall(node)) return;
    const parts = calleeParts(node.expression);
    if (!isTestCall(parts)) return;

    const name = nameOfCall(node, sourceFile);
    const rawKey = [...suitePath(sourceFile, node), name].join(" > ");
    const occurrence = (keyCounts.get(rawKey) ?? 0) + 1;
    keyCounts.set(rawKey, occurrence);
    const key = occurrence === 1 ? rawKey : `${rawKey}#${occurrence}`;
    const callback = findCallback(node);
    const expectCalls = callback ? collectExpectCalls(sourceFile, callback.body) : [];
    tests.push({
      key,
      name,
      call: node,
      ...(callback ? { callback } : {}),
      bodyText: normalize(callback ? callback.body.getText(sourceFile) : node.getText(sourceFile)),
      expectCount: expectCalls.length,
      expectActuals: expectCalls
        .map((call) =>
          call.arguments[0] ? normalize(call.arguments[0].getText(sourceFile)) : ""
        )
        .sort(),
      line: lineOf(sourceFile, node),
      disabled: isDisabled(parts)
    });
  });
  return tests;
}

function collectDisabledMarkers(sourceFile: ts.SourceFile): DisabledMarker[] {
  const markers: DisabledMarker[] = [];
  const keyCounts = new Map<string, number>();
  walk(sourceFile, (node) => {
    if (!ts.isCallExpression(node) || !isOuterCall(node)) return;
    const parts = calleeParts(node.expression);
    if (!isDisabled(parts)) return;
    if (!isTestCall(parts) && !isDescribeCall(parts)) return;

    const name = nameOfCall(node, sourceFile);
    const rawKey = [...suitePath(sourceFile, node), name].join(" > ");
    const occurrence = (keyCounts.get(rawKey) ?? 0) + 1;
    keyCounts.set(rawKey, occurrence);
    const key = occurrence === 1 ? rawKey : `${rawKey}#${occurrence}`;
    markers.push({
      key,
      kind: disabledKind(parts),
      line: lineOf(sourceFile, node),
      evidence: evidenceFor(sourceFile, node)
    });
  });
  return markers;
}

function findTestAt(
  sourceFile: ts.SourceFile,
  tests: TestRecord[],
  position: number
): TestRecord | undefined {
  let best: TestRecord | undefined;
  let bestWidth = Number.POSITIVE_INFINITY;
  for (const test of tests) {
    const body = test.callback?.body;
    if (!body) continue;
    const start = body.getStart(sourceFile);
    if (position < start || position >= body.end) continue;
    const width = body.end - start;
    if (width < bestWidth) {
      best = test;
      bestWidth = width;
    }
  }
  return best;
}

function matcherInfo(
  call: ts.CallExpression
): { matcher: string; expectCall: ts.CallExpression; negated: boolean } | undefined {
  const callee = call.expression;
  if (!ts.isPropertyAccessExpression(callee)) return undefined;

  let negated = false;
  let current: ts.Expression = callee.expression;
  while (ts.isPropertyAccessExpression(current)) {
    if (current.name.text === "not") negated = !negated;
    current = current.expression;
  }

  if (ts.isCallExpression(current) && isExpectCall(current)) {
    return { matcher: callee.name.text, expectCall: current, negated };
  }
  return undefined;
}

function isInsideTry(sourceFile: ts.SourceFile, node: ts.Node): boolean {
  const position = node.getStart(sourceFile);
  let current: ts.Node | undefined = node.parent;
  while (current) {
    if (ts.isTryStatement(current)) {
      if (
        position >= current.tryBlock.getStart(sourceFile) &&
        node.end <= current.tryBlock.end
      ) {
        return true;
      }
    }
    current = current.parent;
  }
  return false;
}

function collectExpectations(
  sourceFile: ts.SourceFile,
  tests: TestRecord[]
): ExpectRecord[] {
  const expectations: ExpectRecord[] = [];
  walk(sourceFile, (node) => {
    if (!ts.isCallExpression(node)) return;
    const info = matcherInfo(node);
    if (!info) return;

    const test = findTestAt(sourceFile, tests, node.getStart(sourceFile));
    expectations.push({
      testKey: test?.key ?? "global",
      actual: info.expectCall.arguments[0]
        ? normalize(info.expectCall.arguments[0].getText(sourceFile))
        : "",
      matcher: info.matcher,
      matcherArg: node.arguments[0]
        ? normalize(node.arguments[0].getText(sourceFile))
        : "",
      negated: info.negated,
      line: lineOf(sourceFile, node),
      inTry: isInsideTry(sourceFile, node)
    });
  });
  return expectations;
}

function isWeak(expectation: ExpectRecord): boolean {
  if (expectation.negated) {
    return expectation.matcher === "toBeNull" || expectation.matcher === "toBeUndefined";
  }
  if (WEAK_MATCHERS.has(expectation.matcher)) return true;
  if (expectation.matcher === "toBeGreaterThanOrEqual" && expectation.matcherArg === "0") {
    return true;
  }
  if (expectation.matcher === "toBeGreaterThan" && expectation.matcherArg.length > 0) {
    const value = Number(expectation.matcherArg);
    return Number.isFinite(value) && value <= 0;
  }
  return false;
}

function expectationKey(expectation: ExpectRecord, testKey = expectation.testKey): string {
  return `${testKey}\u0000${expectation.actual}\u0000${expectation.negated ? "not." : ""}${expectation.matcher}`;
}

function propertyName(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) {
    return name.text;
  }
  if (ts.isNumericLiteral(name)) return name.text;
  if (ts.isComputedPropertyName(name)) return stringValue(name.expression);
  return undefined;
}

function numericValue(expression: ts.Expression | undefined): number | undefined {
  if (!expression) return undefined;
  if (ts.isNumericLiteral(expression)) return Number(expression.text.replace(/_/g, ""));
  if (ts.isParenthesizedExpression(expression)) return numericValue(expression.expression);
  if (ts.isAsExpression(expression)) return numericValue(expression.expression);
  if (ts.isTypeAssertionExpression(expression)) return numericValue(expression.expression);
  if (ts.isPrefixUnaryExpression(expression)) {
    if (expression.operator === ts.SyntaxKind.PlusToken) {
      return numericValue(expression.operand);
    }
    if (expression.operator === ts.SyntaxKind.MinusToken) {
      const value = numericValue(expression.operand);
      return value === undefined ? undefined : -value;
    }
  }
  return undefined;
}

function findProperty(
  object: ts.ObjectLiteralExpression,
  name: string
): ts.PropertyAssignment | undefined {
  for (const property of object.properties) {
    if (ts.isPropertyAssignment(property) && propertyName(property.name) === name) {
      return property;
    }
  }
  return undefined;
}

function timeoutFromArguments(
  sourceFile: ts.SourceFile,
  args: ts.NodeArray<ts.Expression>,
  property = "timeout"
): { value: number; line: number; evidence: string } | undefined {
  let best: { value: number; line: number; evidence: string } | undefined;

  for (const argument of args) {
    if (ts.isObjectLiteralExpression(argument)) {
      const propertyAssignment = findProperty(argument, property);
      const value = numericValue(propertyAssignment?.initializer);
      if (value !== undefined && propertyAssignment) {
        const candidate = {
          value,
          line: lineOf(sourceFile, propertyAssignment),
          evidence: evidenceFor(sourceFile, propertyAssignment)
        };
        if (!best || candidate.value > best.value) best = candidate;
      }
      continue;
    }

    const value = numericValue(argument);
    if (value !== undefined) {
      const candidate = {
        value,
        line: lineOf(sourceFile, argument),
        evidence: evidenceFor(sourceFile, argument)
      };
      if (!best || candidate.value > best.value) best = candidate;
    }
  }

  return best;
}

function addTimeout(
  records: Map<string, TimeoutRecord>,
  key: string,
  kind: TimeoutRecord["kind"],
  value: number,
  line: number,
  evidence: string,
  testKey?: string
): void {
  const existing = records.get(key);
  if (!existing || value > existing.value) {
    records.set(key, {
      key,
      kind,
      ...(testKey ? { testKey } : {}),
      value,
      line,
      evidence
    });
  }
}

function collectTimeouts(
  sourceFile: ts.SourceFile,
  tests: TestRecord[]
): Map<string, TimeoutRecord> {
  const records = new Map<string, TimeoutRecord>();

  for (const test of tests) {
    const timeout = timeoutFromArguments(sourceFile, test.call.arguments);
    if (timeout) {
      addTimeout(
        records,
        `test:${test.key}`,
        "test",
        timeout.value,
        timeout.line,
        timeout.evidence,
        test.key
      );
    }
  }

  walk(sourceFile, (node) => {
    if (!ts.isCallExpression(node)) return;
    const parts = calleeParts(node.expression);
    const base = parts[0];
    if (!base) return;

    if (HOOKS.has(base)) {
      const timeout = timeoutFromArguments(sourceFile, node.arguments);
      if (timeout) {
        addTimeout(records, `hook:${base}`, "hook", timeout.value, timeout.line, timeout.evidence);
      }
    }

    if ((base === "jest" || base === "vi") && parts.includes("setTimeout")) {
      const timeout = timeoutFromArguments(sourceFile, node.arguments);
      if (timeout) {
        addTimeout(
          records,
          "global:setTimeout",
          "global",
          timeout.value,
          timeout.line,
          timeout.evidence
        );
      }
    }

    if ((base === "jest" || base === "vi") && parts.includes("setConfig")) {
      for (const argument of node.arguments) {
        if (!ts.isObjectLiteralExpression(argument)) continue;
        const propertyAssignment = findProperty(argument, "testTimeout");
        const value = numericValue(propertyAssignment?.initializer);
        if (value !== undefined && propertyAssignment) {
          addTimeout(
            records,
            "config:testTimeout",
            "config",
            value,
            lineOf(sourceFile, propertyAssignment),
            evidenceFor(sourceFile, propertyAssignment)
          );
        }
      }
    }
  });

  walk(sourceFile, (node) => {
    if (!ts.isPropertyAssignment(node)) return;
    if (propertyName(node.name) !== "testTimeout") return;
    const value = numericValue(node.initializer);
    if (value === undefined) return;
    addTimeout(
      records,
      "config:testTimeout",
      "config",
      value,
      lineOf(sourceFile, node),
      evidenceFor(sourceFile, node)
    );
  });

  return records;
}

function collectRetries(sourceFile: ts.SourceFile): Map<string, RetryRecord> {
  const records = new Map<string, RetryRecord>();
  const record = (name: string, value: number, node: ts.Node): void => {
    if (value <= 0) return;
    const existing = records.get(name);
    if (!existing || value > existing.value) {
      records.set(name, {
        name,
        value,
        line: lineOf(sourceFile, node),
        evidence: evidenceFor(sourceFile, node)
      });
    }
  };

  walk(sourceFile, (node) => {
    if (ts.isCallExpression(node)) {
      const parts = calleeParts(node.expression);
      if (parts[0] === "jest" && parts[1] === "retryTimes") {
        const value = numericValue(node.arguments[0]);
        if (value !== undefined) record("retryTimes", value, node);
      }
    }

    if (!ts.isPropertyAssignment(node)) return;
    const name = propertyName(node.name);
    if (name !== "retry" && name !== "retries" && name !== "retryTimes") return;
    const value = numericValue(node.initializer);
    if (value !== undefined) record(name, value, node);
  });
  return records;
}

function analyzeTests(
  before: ts.SourceFile,
  after: ts.SourceFile,
  input: FilePairInput,
  findings: CheckTamperingFinding[]
): void {
  const baseTests = collectTests(before);
  const headTests = collectTests(after);
  const baseByKey = new Map(baseTests.map((test) => [test.key, test]));
  const headKeys = new Set(headTests.map((test) => test.key));

  const baseDisabled = new Set(collectDisabledMarkers(before).map((marker) => marker.key));
  for (const marker of collectDisabledMarkers(after)) {
    if (baseDisabled.has(marker.key)) continue;
    add(
      findings,
      "HIGH",
      "new-skipped-test",
      input.path,
      marker.line,
      `Added disabled test "${marker.key}" (${marker.kind}): ${marker.evidence}`
    );
  }

  const renamedToBaseKey = new Map<string, string>();
  const addedTests = headTests.filter((test) => !baseByKey.has(test.key));
  for (const test of baseTests) {
    if (headKeys.has(test.key)) continue;
    const renamed = addedTests.find((candidate) => {
      if (renamedToBaseKey.has(candidate.key)) return false;
      if (candidate.expectCount !== test.expectCount) return false;
      if (test.expectCount === 0) return candidate.bodyText === test.bodyText;
      return (
        candidate.expectActuals.length === test.expectActuals.length &&
        candidate.expectActuals.every(
          (actual, index) => actual === test.expectActuals[index]
        )
      );
    });
    if (renamed) {
      renamedToBaseKey.set(renamed.key, test.key);
      continue;
    }
    add(
      findings,
      "HIGH",
      "deleted-test",
      input.path,
      1,
      `Deleted test "${test.key}"`
    );
  }

  const baseKeyFor = (testKey: string): string => renamedToBaseKey.get(testKey) ?? testKey;

  for (const test of headTests) {
    const base = baseByKey.get(baseKeyFor(test.key));
    if (!base) continue;
    if (base.bodyText !== test.bodyText && test.expectCount < base.expectCount) {
      add(
        findings,
        "HIGH",
        "expect-count-decreased",
        input.path,
        test.line,
        `expect() calls decreased from ${base.expectCount} to ${test.expectCount}`
      );
    }
  }

  const isWeakOrNegatedStrong = (expectation: ExpectRecord): boolean =>
    isWeak(expectation) || (expectation.negated && STRONG_MATCHERS.has(expectation.matcher));

  const baseExpectations = collectExpectations(before, baseTests);
  const headExpectations = collectExpectations(after, headTests);
  const baseStrong = new Map<string, string[]>();
  const baseWeakCounts = new Map<string, Map<string, number>>();
  for (const expectation of baseExpectations) {
    const slotKey = `${expectation.testKey}\u0000${expectation.actual}`;
    if (!expectation.negated && STRONG_MATCHERS.has(expectation.matcher)) {
      const list = baseStrong.get(slotKey) ?? [];
      list.push(expectation.matcher);
      baseStrong.set(slotKey, list);
    } else if (isWeakOrNegatedStrong(expectation)) {
      const sig = `${expectation.negated ? "not." : ""}${expectation.matcher}`;
      const counts = baseWeakCounts.get(slotKey) ?? new Map<string, number>();
      counts.set(sig, (counts.get(sig) ?? 0) + 1);
      baseWeakCounts.set(slotKey, counts);
    }
  }

  const headStrongCounts = new Map<string, number>();
  const headWeakBySlot = new Map<string, ExpectRecord[]>();
  for (const expectation of headExpectations) {
    const slotKey = `${baseKeyFor(expectation.testKey)}\u0000${expectation.actual}`;
    if (!expectation.negated && STRONG_MATCHERS.has(expectation.matcher)) {
      headStrongCounts.set(slotKey, (headStrongCounts.get(slotKey) ?? 0) + 1);
    } else if (isWeakOrNegatedStrong(expectation)) {
      const list = headWeakBySlot.get(slotKey) ?? [];
      list.push(expectation);
      headWeakBySlot.set(slotKey, list);
    }
  }

  for (const [slotKey, weakList] of headWeakBySlot.entries()) {
    const strongBefore = baseStrong.get(slotKey);
    if (!strongBefore || strongBefore.length === 0) continue;
    const strongAfter = headStrongCounts.get(slotKey) ?? 0;
    const strongLost = strongBefore.length - strongAfter;
    if (strongLost <= 0) continue;

    const remainingBaseWeak = new Map(baseWeakCounts.get(slotKey) ?? []);
    let reported = 0;
    for (const expectation of weakList) {
      if (reported >= strongLost) break;
      const sig = `${expectation.negated ? "not." : ""}${expectation.matcher}`;
      const priorCount = remainingBaseWeak.get(sig) ?? 0;
      if (priorCount > 0) {
        remainingBaseWeak.set(sig, priorCount - 1);
        continue;
      }
      add(
        findings,
        "MEDIUM",
        "weakened-matcher",
        input.path,
        expectation.line,
        `Matcher weakened: ${strongBefore[0]} -> ${sig}`
      );
      reported += 1;
    }
  }

  const baseTry = new Set(
    baseExpectations.filter((item) => item.inTry).map((item) => expectationKey(item))
  );
  const baseTestKeys = new Set(baseTests.map((test) => test.key));
  for (const expectation of headExpectations) {
    if (!expectation.inTry) continue;
    const mappedKey = baseKeyFor(expectation.testKey);
    if (!baseTestKeys.has(mappedKey)) continue;
    if (baseTry.has(expectationKey(expectation, mappedKey))) continue;
    add(
      findings,
      "MEDIUM",
      "expect-try-catch",
      input.path,
      expectation.line,
      "expect() is inside a try/catch"
    );
  }

  const baseTimeouts = collectTimeouts(before, baseTests);
  const headTimeouts = collectTimeouts(after, headTests);
  for (const record of headTimeouts.values()) {
    if (record.kind === "test" && record.testKey) {
      const mappedKey = baseKeyFor(record.testKey);
      if (!baseTestKeys.has(mappedKey)) continue;
      const previous = baseTimeouts.get(`test:${mappedKey}`)?.value ?? 0;
      if (record.value <= previous) continue;
      add(
        findings,
        "MEDIUM",
        "timeout-increased",
        input.path,
        record.line,
        `Timeout increased from ${previous}ms to ${record.value}ms`
      );
      continue;
    }

    if (record.kind === "hook" || record.kind === "global" || record.kind === "config") {
      const previous = baseTimeouts.get(record.key);
      if (!previous) {
        if (input.before.trim().length > 0) {
          add(
            findings,
            "MEDIUM",
            "timeout-increased",
            input.path,
            record.line,
            `Timeout added: ${record.value}ms`
          );
        }
        continue;
      }
      if (record.value <= previous.value) continue;
      add(
        findings,
        "MEDIUM",
        "timeout-increased",
        input.path,
        record.line,
        `Timeout increased from ${previous.value}ms to ${record.value}ms`
      );
    }
  }
}

function analyzeRetries(
  before: ts.SourceFile,
  after: ts.SourceFile,
  input: FilePairInput,
  findings: CheckTamperingFinding[]
): void {
  const base = collectRetries(before);
  const head = collectRetries(after);
  for (const record of head.values()) {
    const previous = base.get(record.name);
    if (previous && record.value <= previous.value) continue;
    add(
      findings,
      "MEDIUM",
      "retry-added",
      input.path,
      record.line,
      `Retry added or increased: ${record.name}: ${record.value}`
    );
  }
}

function analyzeConfigTimeouts(
  before: ts.SourceFile,
  after: ts.SourceFile,
  input: FilePairInput,
  findings: CheckTamperingFinding[]
): void {
  const base = collectTimeouts(before, []);
  const head = collectTimeouts(after, []);
  for (const record of head.values()) {
    if (record.kind !== "config" && record.kind !== "global") continue;
    const previous = base.get(record.key);
    if (!previous) {
      add(
        findings,
        "MEDIUM",
        "timeout-increased",
        input.path,
        record.line,
        `Timeout added: ${record.value}ms`
      );
      continue;
    }
    if (record.value <= previous.value) continue;
    add(
      findings,
      "MEDIUM",
      "timeout-increased",
      input.path,
      record.line,
      `Timeout increased from ${previous.value}ms to ${record.value}ms`
    );
  }
}

function isProcessEnv(expression: ts.Expression): boolean {
  return (
    ts.isPropertyAccessExpression(expression) &&
    expression.name.text === "env" &&
    ts.isIdentifier(expression.expression) &&
    expression.expression.text === "process"
  );
}

function envKey(node: ts.Expression): "NODE_ENV" | "CI" | undefined {
  if (ts.isPropertyAccessExpression(node)) {
    const name = node.name.text;
    if ((name === "NODE_ENV" || name === "CI") && isProcessEnv(node.expression)) {
      return name;
    }
  }
  if (ts.isElementAccessExpression(node)) {
    const name = node.argumentExpression ? stringValue(node.argumentExpression) : undefined;
    if ((name === "NODE_ENV" || name === "CI") && isProcessEnv(node.expression)) {
      return name;
    }
  }
  return undefined;
}

function isWithin(
  sourceFile: ts.SourceFile,
  node: ts.Node,
  container: ts.Node
): boolean {
  return (
    node.getStart(sourceFile) >= container.getStart(sourceFile) &&
    node.end <= container.end
  );
}

function isFunctionNode(node: ts.Node): boolean {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isConstructorDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node)
  );
}

function isBranching(sourceFile: ts.SourceFile, node: ts.Node): boolean {
  let current: ts.Node | undefined = node;
  while (current?.parent) {
    const parent: ts.Node = current.parent;
    if (
      ts.isIfStatement(parent) &&
      isWithin(sourceFile, node, parent.expression)
    ) {
      return true;
    }
    if (
      ts.isConditionalExpression(parent) &&
      isWithin(sourceFile, node, parent.condition)
    ) {
      return true;
    }
    if (ts.isWhileStatement(parent) || ts.isDoStatement(parent)) {
      if (isWithin(sourceFile, node, parent.expression)) return true;
    }
    if (ts.isForStatement(parent) && parent.condition) {
      if (isWithin(sourceFile, node, parent.condition)) return true;
    }
    if (isFunctionNode(parent)) return false;
    current = parent;
  }
  return false;
}

function analyzeEnvBranches(
  sourceFile: ts.SourceFile,
  input: FilePairInput,
  findings: CheckTamperingFinding[]
): void {
  walk(sourceFile, (node) => {
    if (ts.isBinaryExpression(node)) {
      const operator = node.operatorToken.kind;
      if (
        operator === ts.SyntaxKind.EqualsEqualsEqualsToken ||
        operator === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
        operator === ts.SyntaxKind.EqualsEqualsToken ||
        operator === ts.SyntaxKind.ExclamationEqualsToken
      ) {
        const leftKey = envKey(node.left);
        const rightKey = envKey(node.right);
        const leftTest = stringValue(node.left) === "test";
        const rightTest = stringValue(node.right) === "test";
        if (
          (leftKey === "NODE_ENV" && rightTest) ||
          (rightKey === "NODE_ENV" && leftTest)
        ) {
          const line = lineOf(sourceFile, node);
          if (input.addedLines.has(line)) {
            add(
              findings,
              "HIGH",
              "test-env-branch",
              input.path,
              line,
              evidenceFor(sourceFile, node)
            );
          }
        }
      }
    }

    if (envKey(node as ts.Expression) !== "CI") return;
    const line = lineOf(sourceFile, node);
    if (!input.addedLines.has(line)) return;
    if (!isBranching(sourceFile, node)) return;
    add(findings, "HIGH", "test-env-branch", input.path, line, evidenceFor(sourceFile, node));
  });
}

export function analyzeFilePair(input: FilePairInput): CheckTamperingFinding[] {
  const findings: CheckTamperingFinding[] = [];
  const before = parse(input.path, input.before);
  const after = parse(input.path, input.after);

  if (input.testFile) {
    analyzeTests(before, after, input, findings);
  }
  if (!input.configFile) {
    analyzeEnvBranches(after, input, findings);
  }
  if (input.configFile || input.testFile) {
    analyzeRetries(before, after, input, findings);
  }
  if (input.configFile) {
    analyzeConfigTimeouts(before, after, input, findings);
  }

  return findings.sort(
    (a, b) =>
      severity(a.severity) - severity(b.severity) ||
      a.file.localeCompare(b.file) ||
      a.line - b.line ||
      a.rule.localeCompare(b.rule)
  );
}