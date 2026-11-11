import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { FLAKE_COUNTER_FILE } from "../support/flake";

/** Runs once per vitest invocation, before any worker starts. */
export default function globalSetup(): void {
  const file = resolve(process.cwd(), FLAKE_COUNTER_FILE);
  let current = 0;
  try {
    current = Number(readFileSync(file, "utf8").trim()) || 0;
  } catch {
    current = 0;
  }
  writeFileSync(file, String(current + 1));
}