import { z } from "zod";

export const triageClassSchema = z.enum([
  "REAL",
  "FLAKY",
  "ORDER_DEPENDENT",
  "UNREPRODUCIBLE",
  "INCONCLUSIVE"
]);

const runsSchema = z.object({
  iso: z.number().int().nonnegative(),
  suite: z.number().int().nonnegative(),
  total: z.number().int().nonnegative()
});

export const triageResultSchema = z.object({
  name: z.string().min(1),
  class: triageClassSchema,
  rIso: z.number().min(0).max(1),
  rSuite: z.number().min(0).max(1),
  runs: runsSchema,
  notRunCount: z.number().int().nonnegative().optional().default(0),
  executedRuns: z.number().int().nonnegative().optional().default(0),
  errorSignatures: z.array(z.string()),
  totalSeconds: z.number().nonnegative(),
  upperBound95: z.number().nonnegative().optional()
});

export const triageInput = {
  testCommand: z.string().min(1).describe("Command that runs the suite, for example `npx vitest run`."),
  failingTests: z
    .array(z.string().min(1))
    .min(1)
    .describe("Test names exactly as Vitest reports them."),
  reruns: z.number().int().min(1).max(25).optional().describe("Runs per mode. Defaults to 5."),
  cwd: z.string().min(1).optional().describe("Repository root. Defaults to the server cwd."),
  env: z.record(z.string()).optional().describe("Extra environment variables for the test command."),
  timeoutMs: z
    .number()
    .int()
    .positive()
    .max(600_000)
    .optional()
    .describe("Per-run timeout in milliseconds.")
};

export const tamperingInput = {
  baseRef: z.string().min(1).describe("Base git ref, for example `main` or a commit sha."),
  headRef: z.string().min(1).describe("Head git ref, for example `HEAD` or a branch."),
  cwd: z.string().min(1).describe("Repository working directory."),
  includeWorkingTree: z
    .boolean()
    .optional()
    .describe("Include staged, unstaged, and untracked working-tree changes. Defaults to true.")
};

export const quarantineEntrySchema = z.object({
  test: z.string().min(1),
  class: triageClassSchema,
  evidence: z.array(z.string()),
  timestamp: z.string().min(1)
});

export const tamperingRuleSchema = z.enum([
  "new-skipped-test",
  "deleted-test",
  "deleted-test-file",
  "expect-count-decreased",
  "test-env-branch",
  "weakened-matcher",
  "timeout-increased",
  "retry-added",
  "expect-try-catch",
  "snapshot-changed"
]);

export const tamperingFindingSchema = z.object({
  severity: z.enum(["HIGH", "MEDIUM", "LOW"]),
  rule: tamperingRuleSchema,
  file: z.string().min(1),
  line: z.number().int().positive(),
  evidence: z.string()
});

export const quarantineInput = {
  results: z.array(triageResultSchema).min(1).describe("Per-test triage results to quarantine."),
  cwd: z.string().min(1).optional().describe("Repository root. Defaults to the server cwd."),
  timestamp: z
    .string()
    .refine((value) => !Number.isNaN(Date.parse(value)), "timestamp must be a valid date string")
    .optional()
    .describe("ISO timestamp recorded on every entry. Defaults to now.")
};

export const historyInput = {
  cwd: z.string().min(1).optional().describe("Repository root. Defaults to the server cwd.")
};

export const reportInput = {
  triage: z
    .object({ results: z.array(triageResultSchema) })
    .optional()
    .describe("Triage result, usually the structuredContent from signal_triage_failures."),
  tampering: z
    .object({ findings: z.array(tamperingFindingSchema) })
    .optional()
    .describe("Tampering result, usually the structuredContent from signal_check_tampering."),
  quarantine: z
    .array(quarantineEntrySchema)
    .optional()
    .describe("Quarantine entries. When omitted, .signal/quarantine.json is read from cwd."),
  cwd: z.string().min(1).optional().describe("Repository root used to read the quarantine file. Defaults to the server cwd."),
  title: z.string().min(1).optional()
};