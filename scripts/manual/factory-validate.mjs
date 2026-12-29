// Offline and secret-free. Rebuild the request plan and re-meter normalized
// responses before trusting anything in a previous job's artifact.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Ajv2020 } from "ajv/dist/2020.js";
import { checkDomainShape } from "../lib/knowledge-domain.mjs";
import { replayPlan, requestProfile, verifyPrefix } from "./factory-plan.mjs";
import { hash, meter } from "./proposal-contract.mjs";
import { generationInputs, review } from "./review.mjs";

export const candidateBytes = 16 * 1024 * 1024;

export function candidateFor(inputs, plan, responses) {
  assert(plan.mode !== "diagnostic", "Diagnostic runs cannot produce candidates");
  const { profile } = plan;
  const live = profile.mode === "live";
  const rebuilt = replayPlan(inputs, plan, responses);
  assert(plan.totals.requests > 0 && !plan.resume?.blocked.length);
  assert(Array.isArray(responses) && responses.length === rebuilt.requests.length);
  const quarantine = verifyPrefix(inputs, responses);
  const ajv = new Ajv2020({ strict: true });
  const accounting = { requests: 0, inputTokens: 0, outputTokens: 0, estimatedMicroUsd: 0,
    reservedInputTokens: 0, reservedOutputTokens: 0, reservedMicroUsd: 0 };
  for (const [i, request] of rebuilt.requests.entries()) {
    const { domain, digest, body } = request;
    const { candidate, usage } = responses[i];
    assert(Buffer.byteLength(JSON.stringify(candidate)) <= profile.limits.candidateBytes);
    checkDomainShape(body.text.format.schema, candidate);
    assert(ajv.validate(body.text.format.schema, candidate), "Invalid domain schema or data");
    const billed = live ? meter(requestProfile(plan, i), usage) : { usage: null, estimatedMicroUsd: 0 };
    const diagnostic = quarantine.get(domain);
    assert.deepEqual(responses[i], { domain, digest, candidate, ...billed,
      ...(diagnostic && { quarantine: diagnostic }) });
    if (live) {
      accounting.requests++;
      accounting.inputTokens += billed.usage.input_tokens;
      accounting.outputTokens += billed.usage.output_tokens;
      accounting.estimatedMicroUsd += billed.estimatedMicroUsd;
      accounting.reservedInputTokens += plan.packets[i].inputTokens;
      accounting.reservedOutputTokens += plan.packets[i].outputTokens;
      accounting.reservedMicroUsd += plan.packets[i].boundMicroUsd;
    }
  }
  const previousSpend = responses.slice(0, plan.resume?.reused ?? 0).reduce((n, r) => n + r.estimatedMicroUsd, 0);
  assert(accounting.estimatedMicroUsd - previousSpend <= plan.totals.boundMicroUsd);
  const report = review(plan, responses);
  for (const [domain, diagnostic] of quarantine)
    assert.deepEqual(report.rejected.find(r => r.domain === domain)?.diagnostic, diagnostic);
  const artifact = { plan, responses, report, accounting };
  assert(Buffer.byteLength(JSON.stringify(artifact)) <= candidateBytes);
  return artifact;
}

export function validateCandidate(bytes, env) {
  assert(Buffer.isBuffer(bytes) && bytes.length <= candidateBytes);
  assert(createHash("sha256").update(bytes).digest("hex") === env.APPROVE_DIGEST);
  const { plan, responses } = JSON.parse(bytes);
  assert(plan.revision === env.REVIEWED_REVISION && plan.runId === env.SOURCE_RUN);
  assert(plan.mode !== "diagnostic", "Diagnostic runs cannot be promoted");
  assert(plan.profile.mode === "live");
  const candidate = candidateFor(generationInputs(plan.mode), plan, responses);
  assert(candidate.report.status === "unapproved");
  assert(hash(candidate) === env.APPROVE_DIGEST);
  return candidate;
}
