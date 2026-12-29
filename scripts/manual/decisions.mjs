// Offline review helper. It emits pending records or checks the decisions
// supplied by the maintainer. There is no automatic acceptance mode.
import assert from "node:assert/strict";
import fs from "node:fs";
import { decisionsFor, decisionHash, qualityOf } from "../lib/knowledge-quality.mjs";
import { sha256Buffer } from "../lib/authoring-api-lib.mjs";

const [file, decisions, ...extra] = process.argv.slice(2);
assert(file && !extra.length && fs.statSync(file).size <= 16 * 1024 * 1024);
const raw = fs.readFileSync(file);
const candidateSha256 = sha256Buffer(raw);
const { report } = JSON.parse(raw);
assert.equal(report.status, "unapproved");
const data = report.preview;
assert(qualityOf(data).ready, "Insufficient coverage for promotion");
if (!decisions) {
  console.log(JSON.stringify({ candidateSha256, decisions: decisionsFor(data) }, null, 2));
} else {
  assert(fs.statSync(decisions).size <= 1024 * 1024);
  const reviewed = JSON.parse(fs.readFileSync(decisions));
  assert.deepEqual(reviewed, { candidateSha256, decisions: decisionsFor(data, "accept") },
    "Every exact claim requires a positive review. Reject the snapshot if any claim is unsupported.");
  console.log(decisionHash(data, candidateSha256));
}
