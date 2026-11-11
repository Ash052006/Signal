/** Escape a literal test name so Vitest treats it as a regex literal. */
export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Split a command string into argv without invoking a shell. */
export function splitCommand(input: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  let tokenStarted = false;

  for (let index = 0; index < input.length; index += 1) {
    const char = input[index] ?? "";

    if (quote !== null) {
      if (char === quote) {
        quote = null;
        tokenStarted = true;
        continue;
      }
      if (char === "\\" && quote === '"') {
        const next = input[index + 1];
        if (next === '"' || next === "\\" || next === "$" || next === "`") {
          current += next;
          index += 1;
          tokenStarted = true;
          continue;
        }
      }
      current += char;
      tokenStarted = true;
      continue;
    }

    if (char === '"' || char === "'") {
      quote = char;
      tokenStarted = true;
      continue;
    }

    if (/\s/.test(char)) {
      if (tokenStarted) {
        tokens.push(current);
        current = "";
        tokenStarted = false;
      }
      continue;
    }

    if (char === "\\") {
      const next = input[index + 1];
      if (next === undefined) {
        current += "\\";
        tokenStarted = true;
        continue;
      }
      if (/\s/.test(next) || next === '"' || next === "'" || next === "\\") {
        current += next;
        index += 1;
        tokenStarted = true;
        continue;
      }
      current += "\\";
      tokenStarted = true;
      continue;
    }

    current += char;
    tokenStarted = true;
  }

  if (quote !== null) throw new Error("Unterminated quote in testCommand.");
  if (tokenStarted) tokens.push(current);
  return tokens;
}

function baseName(token: string): string {
  const normalized = token.replace(/\\/g, "/");
  const index = normalized.lastIndexOf("/");
  return index === -1 ? normalized : normalized.slice(index + 1);
}

function isVitestToken(token: string): boolean {
  const name = baseName(token)
    .replace(/\.(?:cmd|exe|mjs|cjs|js)$/i, "")
    .replace(/@[^/]*$/, "");
  return name === "vitest";
}

function stripManagedArgs(args: string[]): string[] {
  const withValue = new Set([
    "--testNamePattern",
    "-t",
    "--outputFile",
    "--sequence.seed",
    "--shard"
  ]);
  const flags = new Set(["--changed", "--onlyChanged", "-b"]);
  const result: string[] = [];

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === undefined) continue;
    if (arg === "--reporter" || withValue.has(arg)) {
      index += 1;
      continue;
    }
    if (arg === "--bail") {
      if (/^\d+$/.test(args[index + 1] ?? "")) index += 1;
      continue;
    }
    if (
      arg.startsWith("--reporter=") ||
      arg.startsWith("--testNamePattern=") ||
      arg.startsWith("-t=") ||
      arg.startsWith("--outputFile=") ||
      arg.startsWith("--sequence.seed=") ||
      arg.startsWith("--shard=") ||
      arg.startsWith("--bail=")
    ) {
      continue;
    }
    if (flags.has(arg)) continue;
    result.push(arg);
  }

  return result;
}

function stripWatch(args: string[]): string[] {
  return args.filter((arg) => arg !== "--watch" && !arg.startsWith("--watch="));
}

function ensureRun(command: string, args: string[]): string[] {
  const commandIsVitest = isVitestToken(command);
  const vitestIndex = commandIsVitest ? -1 : args.findIndex(isVitestToken);
  if (!commandIsVitest && vitestIndex === -1) return args;

  const subIndex = vitestIndex === -1 ? 0 : vitestIndex + 1;
  const sub = args[subIndex];

  if (sub === "watch") {
    const copy = [...args];
    copy[subIndex] = "run";
    return copy;
  }
  if (sub !== "run" && sub !== "--run") {
    const copy = [...args];
    copy.splice(subIndex, 0, "run");
    return copy;
  }
  return args;
}

export interface VitestInvocation {
  command: string;
  args: string[];
}

/** Add JSON reporting plus caller-specific flags to a Vitest command. */
export function buildVitestCommand(
  testCommand: string,
  extraArgs: string[]
): VitestInvocation {
  const tokens = splitCommand(testCommand);
  const command = tokens[0];
  if (!command) throw new Error("testCommand is empty.");

  const args = ensureRun(command, stripWatch(stripManagedArgs(tokens.slice(1))));
  return { command, args: [...args, ...extraArgs] };
}