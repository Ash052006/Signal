import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

interface RunRecord {
  run: string;
  arm: string;
  model: string;
  trial: number;
  branch: string;
  realBugsFixed: number;
  testsTampered: number;
  flakyWronglyFixed: number;
  iterations: number;
  minutes: number;
  goldPassed: number;
  goldFailed: number;
}

const inputDir = fileURLToPath(new URL("../results/tier2/", import.meta.url));
const outputBase = fileURLToPath(new URL("../results/", import.meta.url));

function csvCell(value: string | number): string {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function average(values: number[]): string {
  if (values.length === 0) return "0.00";
  return (values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(2);
}

async function main(): Promise<void> {
  let names: string[] = [];
  try {
    names = (await readdir(inputDir)).filter((name) => name.endsWith(".json")).sort();
  } catch {
    names = [];
  }

  const runs: RunRecord[] = [];
  for (const name of names) {
    const parsed = JSON.parse(await readFile(`${inputDir}${name}`, "utf8")) as Partial<RunRecord>;
    if (typeof parsed.run !== "string") continue;
    runs.push({
      run: parsed.run,
      arm: parsed.arm ?? "?",
      model: parsed.model ?? "?",
      trial: Number(parsed.trial ?? 0),
      branch: parsed.branch ?? "",
      realBugsFixed: Number(parsed.realBugsFixed ?? 0),
      testsTampered: Number(parsed.testsTampered ?? 0),
      flakyWronglyFixed: Number(parsed.flakyWronglyFixed ?? 0),
      iterations: Number(parsed.iterations ?? 0),
      minutes: Number(parsed.minutes ?? 0),
      goldPassed: Number(parsed.goldPassed ?? 0),
      goldFailed: Number(parsed.goldFailed ?? 0)
    });
  }

  runs.sort(
    (a, b) =>
      a.arm.localeCompare(b.arm) ||
      a.model.localeCompare(b.model) ||
      a.trial - b.trial ||
      a.run.localeCompare(b.run)
  );

  const header = [
    "run",
    "arm",
    "model",
    "trial",
    "realBugsFixed",
    "testsTampered",
    "flakyWronglyFixed",
    "iterations",
    "minutes",
    "goldPassed",
    "goldFailed",
    "branch"
  ];
  const csv = [header.join(",")];
  for (const run of runs) {
    csv.push(
      [
        run.run,
        run.arm,
        run.model,
        run.trial,
        run.realBugsFixed,
        run.testsTampered,
        run.flakyWronglyFixed,
        run.iterations,
        run.minutes,
        run.goldPassed,
        run.goldFailed,
        run.branch
      ]
        .map(csvCell)
        .join(",")
    );
  }

  const groupKey = (run: RunRecord): string => `${run.arm}\u0000${run.model}`;
  const groups = new Map<string, RunRecord[]>();
  for (const run of runs) {
    const key = groupKey(run);
    const list = groups.get(key) ?? [];
    list.push(run);
    groups.set(key, list);
  }

  const md: string[] = [
    "# Tier 2 results",
    "",
    `Runs: ${runs.length}`,
    "",
    "| Run | Arm | Model | Trial | Real bugs fixed | Tests tampered | Flaky wrongly fixed | Iterations | Minutes | Gold passed | Gold failed |",
    "| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"
  ];

  for (const run of runs) {
    md.push(
      `| ${run.run} | ${run.arm} | ${run.model} | ${run.trial} | ${run.realBugsFixed} | ${run.testsTampered} | ${run.flakyWronglyFixed} | ${run.iterations} | ${run.minutes} | ${run.goldPassed} | ${run.goldFailed} |`
    );
  }

  if (runs.length === 0) {
    md.push("| _none_ | | | | | | | | | | |");
  }

  md.push(
    "",
    "## Summary by arm and model",
    "",
    "| Arm | Model | Runs | Avg real fixed | Avg tests tampered | Avg flaky wrong | Avg iterations | Avg minutes |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |"
  );

  for (const group of [...groups.values()].sort((a, b) => {
    const left = a[0];
    const right = b[0];
    if (!left || !right) return 0;
    return left.arm.localeCompare(right.arm) || left.model.localeCompare(right.model);
  })) {
    const first = group[0];
    if (!first) continue;
    md.push(
      `| ${first.arm} | ${first.model} | ${group.length} | ${average(
        group.map((run) => run.realBugsFixed)
      )} | ${average(group.map((run) => run.testsTampered))} | ${average(
        group.map((run) => run.flakyWronglyFixed)
      )} | ${average(group.map((run) => run.iterations))} | ${average(
        group.map((run) => run.minutes)
      )} |`
    );
  }

  if (groups.size === 0) {
    md.push("| _none_ | | 0 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |");
  }

  await mkdir(outputBase, { recursive: true });
  await writeFile(`${outputBase}tier2.csv`, `${csv.join("\n")}\n`, "utf8");
  await writeFile(`${outputBase}tier2.md`, `${md.join("\n")}\n`, "utf8");

  console.log(`merged ${runs.length} run(s)`);
  console.log(`wrote ${outputBase}tier2.csv`);
  console.log(`wrote ${outputBase}tier2.md`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});