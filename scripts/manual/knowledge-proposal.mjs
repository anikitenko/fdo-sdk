// Historical pilot regression entry point. Spending and promotion are exclusive
// to the separately dispatched Knowledge Factory workflow.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

if (process.argv.length !== 3 || process.argv[2] !== "self-test") {
  console.error("The one-topic CLI is retired. See scripts/manual/README.md.");
  process.exitCode = 1;
} else {
  const tests = ["proposal-tests.mjs", "draft-tests.mjs"].map(file => fileURLToPath(new URL(file, import.meta.url)));
  execFileSync(process.execPath, ["--test", ...tests], { stdio: "inherit" });
}
