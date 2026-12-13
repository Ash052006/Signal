import {
  buildReport,
  checkTampering,
  nodeProcessRunner,
  triageFailures
} from "@signal/core";
import type {
  CheckTamperingFinding,
  ProcessRunner,
  ReportQuarantineEntry,
  TriageResponse,
  TriageResult
} from "@signal/core";
import {
  readHistory,
  readQuarantine,
  recordTriageHistory,
  summarizeHistory,
  writeQuarantine
} from "./store.js";
import type { HistorySummary } from "./store.js";

export class ToolError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details?: unknown
  ) {
    super(message);
    this.name = "ToolError";
  }
}

export interface HandlerResult {
  text: string;
  data: Record<string, unknown>;
}

export interface TriageArgs {
  testCommand: string;
  failingTests: string[];
  reruns?: number;
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
}

export interface TamperingArgs {
  baseRef: string;
  headRef: string;
  cwd: string;
  includeWorkingTree?: boolean;
}

export interface QuarantineArgs {
  results: TriageResult[];
  cwd?: string;
  timestamp?: string;
}

export interface HistoryArgs {
  cwd?: string;
}

export interface ReportArgs {
  triage?: { results: TriageResult[] };
  tampering?: { findings: CheckTamperingFinding[] };
  quarantine?: ReportQuarantineEntry[];
  cwd?: string;
  title?: string;
}

export interface HandlerDeps {
  runner?: ProcessRunner;
  now?: () => Date;
}

function cell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function historyNote(history: Record<string, unknown> | undefined): string {
  if (!history) return "";
  if (history.recorded) return `\nHistory recorded to \`${String(history.path)}\` (${String(history.totalRuns)} run(s)).`;
  return `\nHistory was not recorded: ${String(history.warning ?? "unknown error")}.`;
}

export function formatTriage(
  response: TriageResponse & { ok: true },
  history?: Record<string, unknown>
): string {
  const lines = ["## Triage complete", ""];
  if (response.results.length === 0) {
    lines.push("No failing tests were classified.");
  } else {
    const counts = {
      REAL: 0,
      FLAKY: 0,
      ORDER_DEPENDENT: 0,
      UNREPRODUCIBLE: 0,
      INCONCLUSIVE: 0
    };
    for (const result of response.results) counts[result.class] += 1;
    lines.push(
      `${response.results.length} failing test(s): ${counts.REAL} REAL, ${counts.FLAKY} FLAKY, ${counts.ORDER_DEPENDENT} ORDER_DEPENDENT, ${counts.UNREPRODUCIBLE} UNREPRODUCIBLE, ${counts.INCONCLUSIVE} INCONCLUSIVE.`,
      "",
      "| Test | Class | rIso | rSuite | Evidence |",
      "| --- | --- | --- | --- | --- |"
    );
    for (const result of response.results) {
      lines.push(
        `| ${cell(result.name)} | ${result.class} | ${result.rIso} | ${result.rSuite} | ${cell(
          result.errorSignatures.join("; ").slice(0, 160)
        )} |`
      );
    }
  }
  lines.push(historyNote(history));
  return `${lines.join("\n").trimEnd()}\n`;
}

export function formatTampering(findings: CheckTamperingFinding[]): string {
  if (findings.length === 0) return "## Tampering scan\n\nNo tampering findings.\n";
  const lines = ["## Tampering scan", "", `${findings.length} finding(s):`, ""];
  for (const finding of findings) {
    lines.push(
      `- **${finding.severity}** \`${finding.rule}\` at \`${finding.file}:${finding.line}\` — ${finding.evidence}`
    );
  }
  return `${lines.join("\n")}\n`;
}

export function formatQuarantine(result: {
  path: string;
  entries: Array<{ test: string; class: string; timestamp: string }>;
  skippedReal: number;
}): string {
  const lines = [
    "## Quarantine written",
    "",
    `Path: \`${result.path}\``,
    `Entries: ${result.entries.length}`,
    `Skipped REAL: ${result.skippedReal}`
  ];
  if (result.entries.length > 0) {
    lines.push("");
    for (const entry of result.entries) {
      lines.push(`- \`${entry.test}\` (${entry.class}) ${entry.timestamp}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

export function formatHistory(summary: HistorySummary): string {
  const lines = ["## Test history", "", `${summary.totalRuns} run(s) recorded.`];
  if (summary.tests.length === 0) {
    lines.push("", "No per-test history yet.");
    return `${lines.join("\n")}\n`;
  }
  lines.push(
    "",
    "| Test | Runs | Flake rate | Last class |",
    "| --- | --- | --- | --- |"
  );
  for (const item of summary.tests) {
    lines.push(
      `| ${cell(item.test)} | ${item.runs} | ${(item.flakeRate * 100).toFixed(1)}% | ${item.lastClass ?? "unknown"} |`
    );
  }
  return `${lines.join("\n")}\n`;
}

export function createHandlers(deps: HandlerDeps = {}) {
  const runner = deps.runner ?? nodeProcessRunner;
  const now = deps.now ?? (() => new Date());

  return {
    async triage(args: TriageArgs): Promise<HandlerResult> {
      const response = await triageFailures(
        {
          testCommand: args.testCommand,
          failingTests: args.failingTests,
          ...(args.reruns !== undefined ? { reruns: args.reruns } : {}),
          ...(args.cwd !== undefined ? { cwd: args.cwd } : {}),
          ...(args.env !== undefined ? { env: args.env } : {}),
          ...(args.timeoutMs !== undefined ? { timeoutMs: args.timeoutMs } : {})
        },
        { runner }
      );

      if (!response.ok) {
        throw new ToolError(response.error.kind, response.error.message, response.error);
      }

      const cwd = args.cwd ?? process.cwd();
      let history: Record<string, unknown> | undefined;
      try {
        const recorded = await recordTriageHistory(response.results, {
          cwd,
          command: args.testCommand,
          at: now().toISOString()
        });
        history = { recorded: true, path: recorded.path, totalRuns: recorded.totalRuns };
      } catch (error) {
        history = {
          recorded: false,
          warning: error instanceof Error ? error.message : String(error)
        };
      }

      return {
        text: formatTriage(response, history),
        data: { ...response, history }
      };
    },

    tampering(args: TamperingArgs): HandlerResult {
      try {
        const findings = checkTampering(args.baseRef, args.headRef, args.cwd, {
          includeWorkingTree: args.includeWorkingTree ?? true
        });
        return {
          text: formatTampering(findings),
          data: { ok: true, findings }
        };
      } catch (error) {
        throw new ToolError(
          "GIT_ERROR",
          error instanceof Error ? error.message : String(error),
          { baseRef: args.baseRef, headRef: args.headRef }
        );
      }
    },

    async quarantine(args: QuarantineArgs): Promise<HandlerResult> {
      try {
        const written = await writeQuarantine(args.results, {
          cwd: args.cwd ?? process.cwd(),
          ...(args.timestamp !== undefined ? { timestamp: args.timestamp } : {})
        });
        return {
          text: formatQuarantine(written),
          data: { ok: true, ...written }
        };
      } catch (error) {
        throw new ToolError(
          "QUARANTINE_ERROR",
          error instanceof Error ? error.message : String(error)
        );
      }
    },

    async history(args: HistoryArgs): Promise<HandlerResult> {
      try {
        const file = await readHistory(args.cwd ?? process.cwd());
        const summary = summarizeHistory(file);
        return {
          text: formatHistory(summary),
          data: { ok: true, ...summary }
        };
      } catch (error) {
        throw new ToolError(
          "HISTORY_ERROR",
          error instanceof Error ? error.message : String(error)
        );
      }
    },

    async report(args: ReportArgs): Promise<HandlerResult> {
      if (!args.triage || !args.tampering) {
        throw new ToolError(
          "MISSING_INPUT",
          "signal_report requires both `triage` and `tampering` results. Pass the structuredContent from signal_triage_failures and signal_check_tampering."
        );
      }

      let quarantine = args.quarantine;
      if (!quarantine) {
        try {
          const stored = await readQuarantine(args.cwd ?? process.cwd());
          if (stored.length > 0) quarantine = stored;
        } catch (error) {
          throw new ToolError(
            "QUARANTINE_ERROR",
            error instanceof Error ? error.message : String(error)
          );
        }
      }

      const report = buildReport({
        triage: args.triage,
        tampering: args.tampering,
        ...(quarantine !== undefined ? { quarantine } : {}),
        ...(args.title !== undefined ? { title: args.title } : {})
      });

      return {
        text: report.body,
        data: { ok: true, ...report }
      };
    }
  };
}

export type Handlers = ReturnType<typeof createHandlers>;