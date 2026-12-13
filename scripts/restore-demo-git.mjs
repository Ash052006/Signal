import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const bundle = resolve(root, "bench/demo-repo.bundle");
const demoRepo = resolve(root, "demo-repo");
const demoGit = resolve(demoRepo, ".git");

if (existsSync(demoGit)) {
  console.log("demo-repo/.git already exists.");
  process.exit(0);
}

if (!existsSync(bundle)) {
  throw new Error(`Missing bundle at ${bundle}`);
}

execFileSync("git", ["clone", "--bare", bundle, demoGit], { stdio: "inherit" });
execFileSync("git", ["-C", demoRepo, "config", "--bool", "core.bare", "false"], {
  stdio: "inherit"
});
execFileSync("git", ["-C", demoRepo, "symbolic-ref", "HEAD", "refs/heads/feature/checkout-retry"], {
  stdio: "inherit"
});
execFileSync("git", ["-C", demoRepo, "reset", "--mixed", "HEAD"], { stdio: "inherit" });
console.log("Restored demo-repo/.git from bench/demo-repo.bundle (HEAD -> feature/checkout-retry).");
