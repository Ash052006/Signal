import { describe, expect, it } from "vitest";
import {
  buildVitestCommand,
  escapeRegExp,
  splitCommand
} from "../src/triage-command.js";

describe("splitCommand", () => {
  it("splits plain arguments", () => {
    expect(splitCommand("npx vitest run")).toEqual(["npx", "vitest", "run"]);
  });

  it("keeps quoted values together", () => {
    expect(splitCommand(`npx vitest -t "adds totals"`)).toEqual([
      "npx",
      "vitest",
      "-t",
      "adds totals"
    ]);
  });

  it("handles single quotes and escaped spaces", () => {
    expect(splitCommand(`run 'a b' c\\ d`)).toEqual(["run", "a b", "c d"]);
  });

  it("keeps Windows path separators", () => {
    expect(splitCommand("C:\\tools\\vitest run")).toEqual(["C:\\tools\\vitest", "run"]);
  });

  it("rejects an unterminated quote", () => {
    expect(() => splitCommand(`npx vitest "unfinished`)).toThrow(/Unterminated/);
  });
});

describe("escapeRegExp", () => {
  it("escapes regex metacharacters", () => {
    expect(escapeRegExp("adds (2) totals?")).toBe("adds \\(2\\) totals\\?");
  });
});

describe("buildVitestCommand", () => {
  it("adds run and JSON reporting to npx vitest", () => {
    expect(buildVitestCommand("npx vitest", ["--reporter=json"])).toEqual({
      command: "npx",
      args: ["vitest", "run", "--reporter=json"]
    });
  });

  it("keeps an existing run subcommand", () => {
    expect(buildVitestCommand("npx vitest run", ["--reporter=json"])).toEqual({
      command: "npx",
      args: ["vitest", "run", "--reporter=json"]
    });
  });

  it("inserts run after vitest in a package-manager command", () => {
    expect(buildVitestCommand("pnpm exec vitest --coverage", ["--reporter=json"])).toEqual({
      command: "pnpm",
      args: ["exec", "vitest", "run", "--coverage", "--reporter=json"]
    });
  });

  it("replaces watch with run", () => {
    expect(buildVitestCommand("npx vitest watch", [])).toEqual({
      command: "npx",
      args: ["vitest", "run"]
    });
  });

  it("strips the caller's reporter flags", () => {
    expect(
      buildVitestCommand("npx vitest run --reporter=default", ["--reporter=json"])
    ).toEqual({
      command: "npx",
      args: ["vitest", "run", "--reporter=json"]
    });
  });

  it("strips caller filters and output flags that would narrow the rerun", () => {
    expect(
      buildVitestCommand(
        "npx vitest run -t cart --outputFile out.json --sequence.seed=7 --shard=1/2",
        ["--reporter=json", "--testNamePattern", "x"]
      )
    ).toEqual({
      command: "npx",
      args: ["vitest", "run", "--reporter=json", "--testNamePattern", "x"]
    });
  });

  it("strips bail so the shuffled suite sees every test", () => {
    expect(buildVitestCommand("npx vitest run --bail 2", [])).toEqual({
      command: "npx",
      args: ["vitest", "run"]
    });
  });

  it("leaves a non-vitest command alone", () => {
    expect(buildVitestCommand("npm test", ["--reporter=json"])).toEqual({
      command: "npm",
      args: ["test", "--reporter=json"]
    });
  });

  it("treats a direct vitest binary as vitest", () => {
    expect(buildVitestCommand("./node_modules/.bin/vitest", [])).toEqual({
      command: "./node_modules/.bin/vitest",
      args: ["run"]
    });
  });

  it("recognizes a versioned vitest token", () => {
    expect(buildVitestCommand("npx vitest@1.6.0", [])).toEqual({
      command: "npx",
      args: ["vitest@1.6.0", "run"]
    });
  });

  it("rejects an empty command", () => {
    expect(() => buildVitestCommand("   ", [])).toThrow(/empty/);
  });
});