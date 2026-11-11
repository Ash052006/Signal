export interface TriageOptions {
  /** Full command that runs the suite, for example "npx vitest run". */
  testCommand: string;
  /** Test names as reported by Vitest (title or full name). */
  failingTests: string[];
  /** Runs per mode. Defaults to 5. */
  reruns?: number;
  cwd?: string;
  env?: Record<string, string>;
  /** Per-run timeout in milliseconds. Defaults to 120000. */
  timeoutMs?: number;
}

export interface ProcessRunInput {
  command: string;
  args: string[];
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
}

export interface ProcessRunResult {
  exitCode: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
}

/** Resolve after the process exits. Kill it and set timedOut when the timeout elapses. */
export type ProcessRunner = (input: ProcessRunInput) => Promise<ProcessRunResult>;

export interface TriageDeps {
  runner: ProcessRunner;
}

export type TriageClass =
  | "REAL"
  | "FLAKY"
  | "ORDER_DEPENDENT"
  | "UNREPRODUCIBLE"
  | "INCONCLUSIVE";

export interface TriageRuns {
  iso: number;
  suite: number;
  total: number;
}

export interface TriageResult {
  name: string;
  class: TriageClass;
  rIso: number;
  rSuite: number;
  runs: TriageRuns;
  /** Total attempts across isolation and suite that were skipped/pending/todo. */
  notRunCount: number;
  /** Total attempts across isolation and suite that actually executed. */
  executedRuns: number;
  errorSignatures: string[];
  totalSeconds: number;
  /** Present only for a fully executed, zero-failure test. */
  upperBound95?: number;
}

export type TriageErrorKind =
  | "invalid_options"
  | "command_failed"
  | "timeout"
  | "invalid_json"
  | "test_not_found"
  | "ambiguous_test"
  | "runner_error";

export type TriageStage = "options" | "isolation" | "suite";

export interface TriageErrorDetail {
  kind: TriageErrorKind;
  message: string;
  stage: TriageStage;
  test?: string;
  exitCode?: number | null;
  stderr?: string;
  stdout?: string;
}

export interface TriageFailure {
  ok: false;
  error: TriageErrorDetail;
}

export interface TriageSuccess {
  ok: true;
  results: TriageResult[];
  totalSeconds: number;
}

export type TriageResponse = TriageSuccess | TriageFailure;