import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { TriageClass, TriageResult } from "@signal/core";

export const SIGNAL_DIR = ".signal";
export const QUARANTINE_FILE = "quarantine.json";
export const HISTORY_FILE = "history.json";
const MAX_HISTORY_RUNS = 200;

export interface QuarantineEntry {
  test: string;
  class: TriageClass;
  evidence: string[];
  timestamp: string;
}

export interface QuarantineFile {
  version: 1;
  entries: QuarantineEntry[];
}

export interface HistoryEntry {
  test: string;
  class: TriageClass;
}

export interface HistoryRun {
  at: string;
  command?: string;
  results: HistoryEntry[];
}

export interface HistoryFile {
  version: 1;
  runs: HistoryRun[];
}

export interface TestHistory {
  test: string;
  runs: number;
  flakyRuns: number;
  flakeRate: number;
  classes: Record<TriageClass, number>;
  lastClass: TriageClass | null;
}

export interface HistorySummary {
  totalRuns: number;
  tests: TestHistory[];
}

export function quarantinePath(cwd: string): string {
  return resolve(cwd, SIGNAL_DIR, QUARANTINE_FILE);
}

export function historyPath(cwd: string): string {
  return resolve(cwd, SIGNAL_DIR, HISTORY_FILE);
}

async function readJson<T>(path: string, fallback: T): Promise<T> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    throw error;
  }

  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new Error(`Invalid JSON in ${path}.`);
  }
}

const pathLocks = new Map<string, Promise<unknown>>();

function withPathLock<T>(path: string, work: () => Promise<T>): Promise<T> {
  const prior = pathLocks.get(path) ?? Promise.resolve();
  const next = prior.then(work, work);
  const cleanup = next.then(
    () => {
      if (pathLocks.get(path) === cleanup) pathLocks.delete(path);
    },
    () => {
      if (pathLocks.get(path) === cleanup) pathLocks.delete(path);
    }
  );
  pathLocks.set(path, cleanup);
  return next;
}

async function writeJson(path: string, value: unknown): Promise<void> {
  const dir = dirname(path);
  await mkdir(dir, { recursive: true });
  const tempPath = join(dir, `.tmp-${process.pid}-${randomUUID()}.json`);
  try {
    await writeFile(tempPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
    await rename(tempPath, path);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}

export async function readQuarantine(cwd: string): Promise<QuarantineEntry[]> {
  const file = await readJson<unknown>(quarantinePath(cwd), { version: 1, entries: [] });
  if (!file || typeof file !== "object" || !Array.isArray((file as QuarantineFile).entries)) {
    throw new Error(`Invalid quarantine file at ${quarantinePath(cwd)}: missing entries array.`);
  }
  return (file as QuarantineFile).entries;
}

export interface QuarantineWriteResult {
  path: string;
  entries: QuarantineEntry[];
  skippedReal: number;
}

export async function writeQuarantine(
  results: TriageResult[],
  options: { cwd: string; timestamp?: string }
): Promise<QuarantineWriteResult> {
  const path = quarantinePath(options.cwd);
  return withPathLock(path, async () => {
    const timestamp = options.timestamp ?? new Date().toISOString();
    const existing = await readQuarantine(options.cwd);

    const byTest = new Map<string, QuarantineEntry>();
    for (const entry of existing) byTest.set(entry.test, entry);

    let skippedReal = 0;
    for (const result of results) {
      if (result.class === "REAL") {
        skippedReal += 1;
        byTest.delete(result.name);
        continue;
      }
      byTest.set(result.name, {
        test: result.name,
        class: result.class,
        evidence: result.errorSignatures,
        timestamp
      });
    }

    const entries = [...byTest.values()].sort((a, b) => a.test.localeCompare(b.test));
    await writeJson(path, { version: 1, entries } satisfies QuarantineFile);
    return { path, entries, skippedReal };
  });
}

export async function readHistory(cwd: string): Promise<HistoryFile> {
  const file = await readJson<unknown>(historyPath(cwd), { version: 1, runs: [] });
  if (!file || typeof file !== "object" || !Array.isArray((file as HistoryFile).runs)) {
    throw new Error(`Invalid history file at ${historyPath(cwd)}: missing runs array.`);
  }
  return file as HistoryFile;
}

export interface HistoryWriteResult {
  path: string;
  recorded: boolean;
  totalRuns: number;
}

export async function appendHistory(
  run: HistoryRun,
  cwd: string
): Promise<HistoryWriteResult> {
  const path = historyPath(cwd);
  return withPathLock(path, async () => {
    const history = await readHistory(cwd);
    history.runs.push(run);
    if (history.runs.length > MAX_HISTORY_RUNS) {
      history.runs = history.runs.slice(-MAX_HISTORY_RUNS);
    }
    await writeJson(path, history);
    return { path, recorded: true, totalRuns: history.runs.length };
  });
}

function emptyClasses(): Record<TriageClass, number> {
  return {
    REAL: 0,
    FLAKY: 0,
    ORDER_DEPENDENT: 0,
    UNREPRODUCIBLE: 0,
    INCONCLUSIVE: 0
  };
}

export function summarizeHistory(history: HistoryFile): HistorySummary {
  const tests = new Map<string, TestHistory>();

  for (const run of history.runs) {
    for (const entry of run.results) {
      const current =
        tests.get(entry.test) ??
        ({
          test: entry.test,
          runs: 0,
          flakyRuns: 0,
          flakeRate: 0,
          classes: emptyClasses(),
          lastClass: null
        } satisfies TestHistory);

      current.runs += 1;
      current.classes[entry.class] += 1;
      current.lastClass = entry.class;
      if (entry.class === "FLAKY") current.flakyRuns += 1;
      tests.set(entry.test, current);
    }
  }

  const result = [...tests.values()]
    .map((item) => ({
      ...item,
      flakeRate: item.runs === 0 ? 0 : item.flakyRuns / item.runs
    }))
    .sort((a, b) => a.test.localeCompare(b.test));

  return { totalRuns: history.runs.length, tests: result };
}

export async function recordTriageHistory(
  results: TriageResult[],
  options: { cwd: string; command: string; at?: string }
): Promise<HistoryWriteResult> {
  return appendHistory(
    {
      at: options.at ?? new Date().toISOString(),
      command: options.command,
      results: results.map((result) => ({ test: result.name, class: result.class }))
    },
    options.cwd
  );
}