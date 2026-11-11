export type CheckTamperingSeverity = "HIGH" | "MEDIUM" | "LOW";

export type CheckTamperingRule =
  | "new-skipped-test"
  | "deleted-test"
  | "deleted-test-file"
  | "expect-count-decreased"
  | "test-env-branch"
  | "weakened-matcher"
  | "timeout-increased"
  | "retry-added"
  | "expect-try-catch"
  | "snapshot-changed";

export interface CheckTamperingFinding {
  severity: CheckTamperingSeverity;
  rule: CheckTamperingRule;
  file: string;
  line: number;
  evidence: string;
}