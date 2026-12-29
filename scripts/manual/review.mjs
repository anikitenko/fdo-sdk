// Provider-free. No model-supplied filesystem paths, diffs or commands.
import assert from "node:assert/strict";
import { verifyBehavior } from "../lib/verify-knowledge-behavior.mjs";
import { inventory } from "../lib/knowledge-inventory.mjs";
import { changes, fingerprint, mergeDomains, seal, selectPackets, verifySource } from "../lib/knowledge-snapshot.mjs";
import { decisionsFor, decisionHash, qualityOf } from "../lib/knowledge-quality.mjs";
import { readSource } from "../lib/knowledge.mjs";

function select(facts, source, mode) {
  const { sourceSha256, contractSha256 } = facts;
  return { sourceSha256, contractSha256, previousSha256: fingerprint(source), packets: selectPackets(facts, source, mode) };
}
export function generationInputs(mode) {
  return select(inventory(), readSource(), mode);
}

function origin(plan) {
  const { revision, runId, profile: { model } } = plan;
  return { revision, runId, model, planSha256: fingerprint(plan) };
}

function responseOrigin(plan, domain) {
  const index = plan.packets.findIndex(p => p.domain === domain);
  while (plan.resume && index < plan.resume.reused) plan = plan.resume.plan;
  return origin(plan);
}

export function reviewSnapshot(facts, previous, plan, responses) {
  const selected = select(facts, previous, plan.mode);
  for (const field of ["sourceSha256", "contractSha256", "previousSha256"]) assert.equal(plan[field], selected[field]);
  const identity = ({ domain, digest }) => ({ domain, digest });
  assert.deepEqual(plan.packets.map(identity), selected.packets.map(identity), "stale inventory or partial plan");
  const domains = [];
  for (const packet of facts.packets) {
    if (!selected.packets.includes(packet)) {
      domains.push(previous.domains.find(d => d.domain === packet.domain && d.digest === packet.digest));
    } else {
      for (const response of responses.filter(r => r.domain === packet.domain))
        domains.push({ ...identity(response), origin: responseOrigin(plan, packet.domain), candidate: response.candidate });
    }
  }
  assert(responses.every(r => selected.packets.some(p => p.domain === r.domain)), "unexpected response");
  const { data, coverage, rejected, discoveries } = mergeDomains(facts, domains);
  const requested = new Set(selected.packets.map(p => p.domain));
  for (const row of coverage.domains) row.selection = requested.has(row.domain) ? "requested" : "retained";
  coverage.requested = requested.size;
  coverage.responses = responses.length;
  const validRows = domains.filter(d => !rejected.some(r => r.domain === d.domain));
  const valid = validRows.map(row => ({ ...row, candidate: { ...row.candidate,
    aliases: [], observations: [], compositions: [] } }));
  const executionComplete = selected.packets.every(p => responses.filter(r => r.domain === p.domain).length === 1);
  const mechanicallyValid = executionComplete && rejected.every(r => r.diagnostic);
  const semanticallyValid = mechanicallyValid && rejected.length === 0;
  const quality = qualityOf(data);
  const counts = { accepted: 0, pending: coverage.candidateRecords, rejected: 0, retainedDomains: facts.packets.length - selected.packets.length };
  for (const { candidate } of domains.filter(row => !validRows.includes(row))) {
    counts.rejected += Math.max(1, ["concepts", "rules", "recipes"].reduce((n, key) =>
      n + (Array.isArray(candidate?.[key]) ? candidate[key].length : 0), 0));
  }
  return {
    status: !mechanicallyValid ? "incomplete" : semanticallyValid ? "unapproved" : "quarantined",
    executionComplete, mechanicallyValid, semanticallyValid,
    counts, coverage, quality, rejected, discoveries, review: decisionsFor(data), releaseReady: false,
    domains: valid, preview: data, changes: changes(previous.domains, valid, facts),
  };
}

export function review(plan, responses) {
  return reviewSnapshot(inventory(), readSource(), plan, responses);
}

// Called only after independent replay of the whole artifact. Deployment
// authorization to spend and approval to propose a snapshot are separate.
export function approveSnapshot(artifact, env) {
  const { plan, report } = artifact;
  assert(plan.mode !== "diagnostic", "Diagnostic runs cannot be approved");
  assert.equal(env.APPROVE_DIGEST, fingerprint(artifact), "approval digest mismatch");
  assert.equal(plan.runId, env.SOURCE_RUN);
  assert.equal(plan.revision, env.REVIEWED_REVISION);
  assert.equal(plan.profile.mode, "live");
  assert.equal(report.status, "unapproved");
  assert(report.executionComplete && report.mechanicallyValid && report.semanticallyValid && !report.rejected.length &&
    report.coverage.analyzed === report.coverage.total);
  assert(qualityOf(report.preview).ready, "Inadequate essential coverage");
  assert.equal(env.DECISIONS_SHA, decisionHash(report.preview, env.APPROVE_DIGEST), "Missing exact claim decisions");
  verifyBehavior(report.preview, plan.sourceSha256);
  const snapshot = { schemaVersion: "1.0.0", status: "approved", sourceSha256: plan.sourceSha256,
    contractSha256: plan.contractSha256, domains: report.domains, decisions: decisionsFor(report.preview, "accept") };
  const source = seal(snapshot, origin(plan), env.APPROVE_DIGEST, env.DECISIONS_SHA);
  verifySource(source);
  return source;
}
