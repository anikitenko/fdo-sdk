// Offline only. No automatic acceptance or repair mode. The maintainer
// supplies a separate decision file. Never rewrite the original candidate.
import assert from "node:assert/strict";
import fs from "node:fs";
import { qualityOf } from "../lib/knowledge-quality.mjs";
import { acceptanceDecision, generationInputs } from "./review.mjs";
import { repairDecision } from "./factory-repair.mjs";
import { candidateBytes, replayCandidate } from "./factory-validate.mjs";
import { hash } from "./proposal-contract.mjs";

try {
  const args = process.argv.slice(2);
  const repair = args[0] === "--repair";
  if (repair) args.shift();
  const [file, decisions, ...extra] = args;
  assert(file && !extra.length && fs.statSync(file).size <= candidateBytes);
  const raw = fs.readFileSync(file);
  const parsed = JSON.parse(raw);
  const { plan } = parsed;
  const candidateSha256 = hash(parsed);
  const artifact = repair && plan.migration ?
    (await import("./migration.mjs")).replayMigration(generationInputs("full"),
      { plan, responses: parsed.responses, candidateSha256 }) :
    replayCandidate(raw, { APPROVE_DIGEST: candidateSha256,
      REVIEWED_REVISION: plan.revision, SOURCE_RUN: plan.runId });
  assert(raw.equals(Buffer.from(JSON.stringify(artifact))));
  let expected;
  if (repair) {
    const selection = repairDecision(generationInputs(plan.mode), { ...artifact, candidateSha256 },
      decisions ? "repair" : "pending");
    assert(selection.domains.length || (!decisions && selection.blocked?.length), "No affected domains");
    expected = selection;
  } else {
    assert(qualityOf(artifact.report.preview).ready, "Insufficient coverage for promotion");
    expected = acceptanceDecision(artifact, Boolean(decisions));
  }
  if (!decisions) console.log(JSON.stringify(expected, null, 2));
  else {
    const stat = fs.lstatSync(decisions);
    assert(stat.isFile() && stat.size <= 8 * 1024 * 1024);
    const rawDecision = fs.readFileSync(decisions, "utf8").trim();
    const reviewed = JSON.parse(rawDecision);
    // Reject duplicate keys, including escaped spellings. Allow the helper's
    // indented format and a compact file.
    assert(rawDecision === JSON.stringify(reviewed) || rawDecision === JSON.stringify(reviewed, null, 2));
    assert.deepEqual(reviewed, expected, "Every claim, exclusion or repair requires an exact decision.");
    console.log(hash(expected));
  }
} catch {
  console.error("Decision rejected. Check the original artifact, required coverage and every decision.");
  process.exitCode = 1;
}
