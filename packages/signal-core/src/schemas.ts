import { z } from "zod";

export const testStatusSchema = z.enum(["passed", "failed", "skipped", "not_run"]);

export const testCaseResultSchema = z.object({
  id: z.string().optional(),
  name: z.string().min(1),
  file: z.string().optional(),
  status: testStatusSchema,
  message: z.string().optional(),
  durationMs: z.number().nonnegative().optional()
});

export const testRunSchema = z.object({
  id: z.string().optional(),
  exitCode: z.number().int().optional(),
  command: z.string().optional(),
  tests: z.array(testCaseResultSchema),
  parseWarnings: z.array(z.string()).optional()
});

export const orderProbeSchema = z.object({
  testId: z.string().min(1),
  mode: z.enum(["isolation", "shuffled", "subset", "reverse"]),
  status: z.enum(["passed", "failed", "not_run"])
});

export const failureClassSchema = z.enum([
  "REAL",
  "FLAKY",
  "ORDER_DEPENDENT",
  "UNREPRODUCIBLE"
]);

export const confidenceSchema = z.enum(["high", "medium", "low"]);

export const failureClassificationSchema = z.object({
  testId: z.string().min(1),
  name: z.string().min(1),
  file: z.string().optional(),
  classification: failureClassSchema,
  confidence: confidenceSchema,
  evidence: z.array(z.string()),
  observed: z.object({
    initial: z.number().int(),
    reruns: z.number().int(),
    passes: z.number().int(),
    fails: z.number().int(),
    notRun: z.number().int()
  })
});

export const tamperingFindingSchema = z.object({
  ruleId: z.string().min(1),
  severity: z.enum(["high", "medium", "low"]),
  category: z.enum(["test", "ci"]),
  file: z.string().min(1),
  line: z.number().int().positive().optional(),
  summary: z.string().min(1),
  evidence: z.string()
});

export const quarantineEntrySchema = z.object({
  testId: z.string().min(1),
  name: z.string().min(1),
  file: z.string().optional(),
  classification: failureClassSchema,
  reason: z.string(),
  confidence: confidenceSchema
});

export const quarantineFileSchema = z.object({
  version: z.literal(1),
  entries: z.array(quarantineEntrySchema)
});
