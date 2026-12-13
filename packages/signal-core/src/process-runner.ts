import { spawn } from "node:child_process";
import type { ProcessRunner, ProcessRunResult } from "./triage-types.js";

const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_OUTPUT = 2_000_000;

export interface NodeProcessRunnerOptions {
  /** Keep at most this many characters of stdout and of stderr. */
  maxOutputChars?: number;
}

/** Create a local process runner with no shell and no network access of its own. */
function signalProcessGroup(
  child: ReturnType<typeof spawn>,
  signal: NodeJS.Signals
): void {
  if (child.pid === undefined) return;
  if (process.platform === "win32") {
    try {
      child.kill(signal);
    } catch {
      // The process may already be gone.
    }
    return;
  }
  try {
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // The group may already be gone.
    }
  }
}

/** Create a local process runner with no shell and no network access of its own. */
export function createNodeProcessRunner(
  options: NodeProcessRunnerOptions = {}
): ProcessRunner {
  const maxOutputChars = options.maxOutputChars ?? DEFAULT_MAX_OUTPUT;

  return (input) =>
    new Promise<ProcessRunResult>((resolve, reject) => {
      const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
      const started = Date.now();
      let stdout = "";
      let stderr = "";
      let timedOut = false;
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let graceTimer: ReturnType<typeof setTimeout> | undefined;
      let killTimer: ReturnType<typeof setTimeout> | undefined;
      let closeInfo: { code: number | null; signal: NodeJS.Signals | null } | undefined;

      const append = (current: string, chunk: string): string => {
        const next = current + chunk;
        return next.length <= maxOutputChars ? next : next.slice(-maxOutputChars);
      };

      const clearTimers = (): void => {
        if (timer !== undefined) clearTimeout(timer);
        if (graceTimer !== undefined) clearTimeout(graceTimer);
        if (killTimer !== undefined) clearTimeout(killTimer);
      };

      const finish = (code: number | null, signal: NodeJS.Signals | null): void => {
        if (settled) return;
        settled = true;
        clearTimers();
        resolve({
          exitCode: code,
          signal,
          stdout,
          stderr,
          timedOut,
          durationMs: Date.now() - started
        });
      };

      let child: ReturnType<typeof spawn>;
      try {
        child = spawn(input.command, input.args, {
          cwd: input.cwd,
          env: { ...process.env, ...input.env },
          shell: false,
          detached: true,
          stdio: ["ignore", "pipe", "pipe"]
        });
      } catch (error) {
        reject(error);
        return;
      }

      child.stdout?.on("data", (chunk: Buffer | string) => {
        stdout = append(stdout, chunk.toString());
      });
      child.stderr?.on("data", (chunk: Buffer | string) => {
        stderr = append(stderr, chunk.toString());
      });

      timer = setTimeout(() => {
        timedOut = true;
        signalProcessGroup(child, "SIGTERM");
        graceTimer = setTimeout(() => {
          signalProcessGroup(child, "SIGKILL");
          killTimer = setTimeout(() => {
            finish(closeInfo?.code ?? null, closeInfo?.signal ?? "SIGKILL");
          }, 50);
        }, 250);
      }, timeoutMs);

      child.on("error", (error) => {
        if (settled) return;
        settled = true;
        clearTimers();
        reject(new Error(`Failed to start "${input.command}": ${error.message}`));
      });

      child.on("close", (code, signal) => {
        closeInfo = { code, signal };
        finish(code, signal);
      });
    });
}

export const nodeProcessRunner: ProcessRunner = createNodeProcessRunner();