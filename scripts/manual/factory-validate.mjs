// Offline and secret-free. Rebuild the request plan and re-meter normalized
// responses before trusting anything in a previous job's artifact.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Ajv2020 } from "ajv/dist/2020.js";
import { verifyReceipts } from "./factory-receipts.mjs";
import { collectionContext, parentOf } from "./factory-repair.mjs";
import { replayPlan, requestProfile } from "./factory-plan.mjs";
import { hash, meter } from "./proposal-contract.mjs";
import { acceptanceDecision, generationInputs, review } from "./review.mjs";
import { assertPreserved } from "./factory-preservation.mjs";
import { replayMigration } from "./migration.mjs";

export const candidateBytes = 16 * 1024 * 1024;

export function candidateFor(inputs, plan, responses) {
  assert(plan.mode !== "diagnostic", "Diagnostic runs cannot produce candidates");
  const { profile } = plan;
  const accumulating = plan.version === "factory-v6";
  const live = profile.mode === "live";
  const rebuilt = replayPlan(inputs, plan, responses);
  assert(plan.totals.requests > 0 && !plan.resume?.blocked.length);
  assert(Array.isArray(responses) && responses.length === rebuilt.requests.length);
  verifyReceipts(collectionContext(inputs, plan), responses, plan, requestProfile);
  const parent = parentOf(plan);
  const previous = parent && (parent.plan.migration ? replayMigration(inputs, parent) :
    candidateFor(inputs, parent.plan, parent.responses));
  if (previous) assert.equal(hash(previous), parent.candidateSha256, "Changed original candidate");
  const ajv = new Ajv2020({ strict: true });
  const accounting = { requests: 0, inputTokens: 0, outputTokens: 0, estimatedMicroUsd: 0,
    reservedInputTokens: 0, reservedOutputTokens: 0, reservedMicroUsd: 0 };
  const retainedAccounting = { ...(previous?.cumulativeAccounting ?? previous?.accounting ?? accounting) };
  for (const [i, request] of rebuilt.requests.entries()) {
    const { body } = request;
    const { candidate, usage } = responses[i];
    if (!responses[i].quarantine) assert(ajv.validate(body.text.format.schema, candidate), "Invalid domain schema or data");
    const billed = live ? meter(requestProfile(plan, i), usage) : { usage: null, estimatedMicroUsd: 0 };
    if (live) {
      const totals = accumulating && i < (plan.resume?.reused ?? 0) ? retainedAccounting : accounting;
      totals.requests++;
      totals.inputTokens += billed.usage.input_tokens;
      totals.outputTokens += billed.usage.output_tokens;
      totals.estimatedMicroUsd += billed.estimatedMicroUsd;
      totals.reservedInputTokens += plan.packets[i].inputTokens;
      totals.reservedOutputTokens += plan.packets[i].outputTokens;
      totals.reservedMicroUsd += plan.packets[i].boundMicroUsd;
    }
  }
  const previousSpend = responses.slice(0, plan.resume?.reused ?? 0).reduce((n, r) => n + r.estimatedMicroUsd, 0);
  assert(accounting.estimatedMicroUsd - (accumulating ? 0 : previousSpend) <= plan.totals.boundMicroUsd);
  const report = review(plan, responses);
  assert(report.executionComplete && report.mechanicallyValid);
  if (accumulating && previous) assertPreserved(previous.report.preview, report.preview);
  if (!accumulating) for (const row of responses.filter(r => r.quarantine))
    assert.deepEqual(report.rejected.find(r => r.domain === row.domain)?.diagnostic, row.quarantine);
  const artifact = { plan, responses, report, accounting };
  if (accumulating) artifact.retainedAccounting = retainedAccounting;
  if (previous || accumulating) {
    artifact.cumulativeAccounting = Object.fromEntries(Object.entries(accounting).map(([k, n]) => [k, retainedAccounting[k] + n]));
  }
  assert(Buffer.byteLength(JSON.stringify(artifact)) <= candidateBytes);
  return artifact;
}

export function replayCandidate(bytes, env) {
  assert(Buffer.isBuffer(bytes) && bytes.length <= candidateBytes);
  assert(createHash("sha256").update(bytes).digest("hex") === env.APPROVE_DIGEST);
  const { plan, responses } = JSON.parse(bytes);
  assert(!plan.migration, "A migration cannot be promoted");
  assert(plan.revision === env.REVIEWED_REVISION && plan.runId === env.SOURCE_RUN);
  assert(plan.mode !== "diagnostic", "Diagnostic runs cannot be promoted");
  assert(plan.profile.mode === "live");
  const candidate = candidateFor(generationInputs(plan.mode), plan, responses);
  assert(hash(candidate) === env.APPROVE_DIGEST);
  return candidate;
}

export function validateCandidate(bytes, env) {
  const candidate = replayCandidate(bytes, env);
  if (candidate.report.status === "quarantined") {
    assert(candidate.report.quality.ready && env.DECISIONS_SHA === hash(acceptanceDecision(candidate, true)),
      "Missing coverage or explicit exclusions");
  } else assert(candidate.report.status === "unapproved");
  return candidate;
}
