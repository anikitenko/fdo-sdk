// Read-only workflow job, after explicit candidate digest approval. The
// protected write job independently verifies the resulting source file hash.
import assert from "node:assert/strict";
import fs from "node:fs";
import { regularFile } from "../lib/package-path.mjs";
import { sha256Buffer } from "../lib/authoring-api-lib.mjs";
import { compileKnowledge, serialize } from "../lib/knowledge.mjs";
import { candidateBytes, validateCandidate } from "./factory-validate.mjs";
import { approveSnapshot } from "./review.mjs";

function promote(env) {
  assert.equal(process.argv.length, 2);
  assert(env.GITHUB_ACTIONS === "true" && env.GITHUB_EVENT_NAME === "workflow_dispatch" &&
    env.GITHUB_REF === "refs/heads/main" && env.GITHUB_SHA === env.REVIEWED_REVISION);
  const file = regularFile(".", "knowledge-candidates/candidate.json");
  assert(fs.statSync(file).size <= candidateBytes);
  const bytes = fs.readFileSync(file);
  assert.equal(sha256Buffer(bytes), env.APPROVE_DIGEST);
  const artifact = validateCandidate(bytes, env);
  const source = approveSnapshot(artifact, env);
  const compiled = compileKnowledge(process.cwd(), source);
  assert.equal(JSON.parse(compiled["knowledge.json"]).status, "generated");
  const next = serialize(source);
  assert(Buffer.byteLength(next) <= 8 * 1024 * 1024);
  const destination = regularFile(".", "scripts/knowledge/generated.json");
  const scratch = destination + ".next";
  fs.writeFileSync(scratch, next, { flag: "wx", mode: 0o600 });
  fs.renameSync(scratch, destination);
  console.log(JSON.stringify({ candidateSha256: env.APPROVE_DIGEST, fileSha256: sha256Buffer(next),
    decisionsSha256: env.DECISIONS_SHA, accepted: source.decisions.length, excludedDomains: source.exclusions?.length ?? 0,
    policy: artifact.report.quality.policy, readyForSnapshotPR: true }));
}

try { promote(process.env); }
catch { console.error("Snapshot promotion rejected."); process.exitCode = 1; }
