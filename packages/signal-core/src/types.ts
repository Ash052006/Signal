/** Public types shared by the core library and the MCP wrapper. */

export type TestStatus = "passed" | "failed" | "skipped" | "not_run";

export interface TestCaseResult {
  /** Stable identity. Normally `file::name`; see normalizeTestId. Optional on input. */
  id?: string;
  name: string;
  file?: string;
  status: TestStatus;
  message?: string;
  durationMs?: number;
}

export interface TestRun {
  /** Optional human label, for example "initial" or "rerun-2". */
  id?: string;
  exitCode?: number;
  command?: string;
  tests: TestCaseResult[];
  parseWarnings?: string[];
}

export type ParseFormat =
  | "auto"
  | "vitest"
  | "jest"
  | "pytest"
  | "junit-xml"
  | "go"
  | "generic";

export interface ParsedRun {
  format: Exclude<ParseFormat, "auto">;
  tests: TestCaseResult[];
  warnings: string[];
}

export type FailureClass =
  | "REAL"
  | "FLAKY"
  | "ORDER_DEPENDENT"
  | "UNREPRODUCIBLE";

export type OrderProbeMode = "isolation" | "shuffled" | "subset" | "reverse";

export interface OrderProbe {
  testId: string;
  mode: OrderProbeMode;
  status: "passed" | "failed" | "not_run";
}

export interface ClassificationCounts {
  initial: number;
  reruns: number;
  passes: number;
  fails: number;
  notRun: number;
}

export interface FailureClassification {
  testId: string;
  name: string;
  file?: string;
  classification: FailureClass;
  confidence: "high" | "medium" | "low";
  evidence: string[];
  observed: ClassificationCounts;
}

export type TamperingSeverity = "high" | "medium" | "low";
export type TamperingCategory = "test" | "ci";

export interface TamperingFinding {
  ruleId: string;
  severity: TamperingSeverity;
  category: TamperingCategory;
  file: string;
  line?: number;
  summary: string;
  evidence: string;
}

export interface QuarantineEntry {
  testId: string;
  name: string;
  file?: string;
  classification: FailureClass;
  reason: string;
  confidence: "high" | "medium" | "low";
}

export interface QuarantineFile {
  version: 1;
  entries: QuarantineEntry[];
}

export interface QuarantinePlan {
  /** Tests that may be quarantined (every non-REAL classification). */
  entries: QuarantineEntry[];
  /** REAL failures. Never quarantine these. */
  doNotQuarantine: QuarantineEntry[];
  /** Ready-to-write contents of signal.quarantine.json. */
  fileContents: string;
  notes: string[];
}

export type VerdictResult = "pass" | "fail" | "mixed";

export interface Verdict {
  result: VerdictResult;
  blocksMerge: boolean;
  counts: Record<FailureClass, number>;
  tamperingCount: number;
  reasons: string[];
}

export interface AnalyzeInput {
  initial?: TestRun;
  initialOutput?: string;
  format?: ParseFormat;
  reruns?: TestRun[];
  rerunOutputs?: string[];
  orderProbes?: OrderProbe[];
  diff?: string;
  existingQuarantine?: QuarantineFile;
}

export interface AnalysisResult {
  initial: TestRun;
  reruns: TestRun[];
  classifications: FailureClassification[];
  tampering: TamperingFinding[];
  quarantine: QuarantinePlan;
  verdict: Verdict;
  warnings: string[];
}
