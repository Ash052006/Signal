import { writeFileSync } from "node:fs";
import { resolve } from "node:path";

const file = resolve(process.cwd(), ".flake-counter");
writeFileSync(file, "0");
console.log("Reset .flake-counter to 0.");
