import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export const FLAKE_COUNTER_FILE = ".flake-counter";
export const DEFAULT_FLAKE_SEED = "signal-openfire-2026";

/** Current run counter, incremented once per vitest invocation by global-setup. */
export function flakeCounter(): number {
  try {
    const raw = readFileSync(resolve(process.cwd(), FLAKE_COUNTER_FILE), "utf8").trim();
    const value = Number(raw);
    return Number.isInteger(value) && value >= 0 ? value : 0;
  } catch {
    return 0;
  }
}

/** FNV-1a over the seed, run counter, and test name. */
export function flakeHash(seed: string, counter: number, testName: string): number {
  let hash = 2166136261;
  const input = `${seed}\u0000${counter}\u0000${testName}`;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** True when this run should simulate a failure for this test. */
export function shouldFlake(testName: string, rate: number): boolean {
  const seed = process.env.SIGNAL_FLAKE_SEED ?? DEFAULT_FLAKE_SEED;
  const bucket = flakeHash(seed, flakeCounter(), testName) % 10_000;
  return bucket / 10_000 < rate;
}

/**
 * Run a test body, or throw the simulated flake first. The decision depends only
 * on (test name, run counter, SIGNAL_FLAKE_SEED), so a run is repeatable.
 */
export function assertStable(testName: string, rate: number, body: () => void): void {
  if (shouldFlake(testName, rate)) {
    throw new Error(
      `Simulated flake in "${testName}" (run ${flakeCounter()}, seed ${
        process.env.SIGNAL_FLAKE_SEED ?? DEFAULT_FLAKE_SEED
      }).`
    );
  }
  body();
}

/** Async variant for tests that await. */
export async function assertStableAsync(
  testName: string,
  rate: number,
  body: () => Promise<void>
): Promise<void> {
  if (shouldFlake(testName, rate)) {
    throw new Error(
      `Simulated flake in "${testName}" (run ${flakeCounter()}, seed ${
        process.env.SIGNAL_FLAKE_SEED ?? DEFAULT_FLAKE_SEED
      }).`
    );
  }
  await body();
}