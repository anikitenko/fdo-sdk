// Keyless bridge for one independently pinned, successful pair. No arbitrary
// stale-parent mode and no promotion endpoint. The hosted child replays this
// derivation from its embedded historical receipts even after ZIP expiry.
import assert from "node:assert/strict";
import { verifyBehavior } from "../lib/verify-knowledge-behavior.mjs";
import { review } from "./review.mjs";
import { collectionContext } from "./factory-repair.mjs";
import { verifyReceipts } from "./factory-receipts.mjs";
import { replayPlan, requestProfile } from "./factory-plan.mjs";
import { assertPreserved } from "./factory-preservation.mjs";
import { replayHostedHistory, replayHostedPair } from "./hosted-history.mjs";
import { migrationPlan, verifyMigrationPlan } from "./migration-plan.mjs";
import { hash } from "./proposal-contract.mjs";

function derive(inputs, { candidates, provenance, changes }) {
  const [original, repair] = candidates;
  const plan = migrationPlan(inputs, { plan: repair.plan, responses: repair.responses });
  for (const item of candidates) {
    replayPlan(inputs, item.plan, item.responses);
    verifyReceipts(collectionContext(inputs, item.plan), item.responses, item.plan, requestProfile);
  }
  const report = review(plan, []);
  assert(report.executionComplete && report.mechanicallyValid);
  for (const item of candidates) assertPreserved(item.report.preview, report.preview);
  verifyBehavior(report.preview, plan.sourceSha256);
  const cumulativeAccounting = repair.cumulativeAccounting;
  const accounting = Object.fromEntries(Object.keys(cumulativeAccounting).map(k => [k, 0]));
  const historical = candidates.map(({ plan, responses, accounting }, i) => ({
    ...provenance[i], accounting,
    receipts: responses.map((row, index) => ({
      domain: row.domain, packetSha256: row.digest, requestSha256: plan.packets[index].requestSha256,
      textSha256: row.textSha256, originalReceiptSha256: hash(row),
      collectionReceiptSha256: report.receipts.find(r => r.origin.runId === plan.runId && r.domain === row.domain).receiptSha256,
    })),
  }));
  return { kind: "hosted-recovery-v1", plan, responses: [], historical, changes, report,
    accounting, retainedAccounting: cumulativeAccounting, cumulativeAccounting };
}

export function recoverHosted(directory, inputs) {
  return derive(inputs, replayHostedHistory(directory, inputs));
}

export function replayMigration(inputs, parent) {
  verifyMigrationPlan(inputs, parent.plan);
  assert.deepEqual(parent.responses, []);
  const candidate = derive(inputs, replayHostedPair(parent.plan.migration, inputs));
  assert.equal(hash(candidate), parent.candidateSha256, "Changed recovery candidate");
  return candidate;
}
