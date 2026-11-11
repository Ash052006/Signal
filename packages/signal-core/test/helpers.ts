import { normalizeTestId } from "../src/ids.js";
import type {
  FailureClassification,
  FailureClass,
  TestCaseResult,
  TestRun
} from "../src/types.js";

export function test(
  file: string | undefined,
  name: string,
  status: TestCaseResult["status"],
  message?: string
): TestCaseResult {
  return {
    id: normalizeTestId(file, name),
    name,
    ...(file ? { file } : {}),
    status,
    ...(message ? { message } : {})
  };
}

export function run(tests: TestCaseResult[], id?: string): TestRun {
  return { ...(id ? { id } : {}), tests };
}

export function classification(
  name: string,
  kind: FailureClass,
  overrides: Partial<FailureClassification> = {}
): FailureClassification {
  return {
    testId: `src/${name}.test.ts::${name}`,
    name,
    file: `src/${name}.test.ts`,
    classification: kind,
    confidence: "high",
    evidence: [`${name} is ${kind}`],
    observed: { initial: 1, reruns: 2, passes: 1, fails: 1, notRun: 0 },
    ...overrides
  };
}
