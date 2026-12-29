// Provider-free. No model-supplied filesystem paths, diffs or commands.
import assert from "node:assert/strict";
import { verifyBehavior } from "../lib/verify-knowledge-behavior.mjs";
import { inventory } from "../lib/knowledge-inventory.mjs";
import { changes, fingerprint, mergeDomains, seal, selectPackets, verifySource } from "../lib/knowledge-snapshot.mjs";
import { decisionsFor, decisionHash, qualityOf } from "../lib/knowledge-quality.mjs";
import { readSource } from "../lib/knowledge.mjs";
import { parentOf, resolved } from "./factory-repair.mjs";

function select(facts, source, mode) {
  const { sourceSha256, contractSha256 } = facts;
  const packets = selectPackets(facts, source, mode);
  const unchanged = facts.packets.filter(p => !packets.includes(p));
  const retained = { packets: unchanged, domains: unchanged.map(p => source.domains.find(d => d.domain === p.domain)) };
  return { sourceSha256, contractSha256, previousSha256: fingerprint(source), packets,
    ...(unchanged.length && { retained }) };
}
export function generationInputs(mode) {
  return select(inventory(), readSource(), mode);
}

function origin(plan) {
  const { revision, runId, profile: { model } } = plan;
  return { revision, runId, model, planSha256: fingerprint(plan) };
}

export function reviewSnapshot(facts, previous, plan, responses) {
  const selected = select(facts, previous, plan.mode);
  for (const field of ["sourceSha256", "contractSha256", "previousSha256"]) assert.equal(plan[field], selected[field]);
  const identity = ({ domain, digest }) => ({ domain, digest });
  const parent = parentOf(plan);
  const current = resolved(plan, responses);
  const requested = new Set(plan.packets.map(p => p.domain));
  const complete = plan.packets.every(p => responses.filter(r => r.domain === p.domain).length === 1);
  assert.deepEqual((parent ? [...current.values()].map(v => v.row) : plan.packets).map(identity),
    selected.packets.map(identity), "stale inventory or partial plan");
  assert(responses.every(r => requested.has(r.domain)), "unexpected response");
  const domains = [...(selected.retained?.domains ?? [])];
  const excluded = [];
  for (const { row, owner } of current.values()) {
    if (row.quarantine) {
      assert(!row.candidate);
      excluded.push({ ...identity(row), receiptSha256: fingerprint(row), origin: origin(owner) });
      domains.push({ ...identity(row), quarantine: row.quarantine });
    } else domains.push({ ...identity(row), origin: origin(owner), candidate: row.candidate });
  }
  const { data, coverage, rejected, discoveries } = mergeDomains(facts, domains);
  for (const row of coverage.domains) row.selection = requested.has(row.domain) ? "requested" : "retained";
  coverage.requested = requested.size;
  coverage.responses = responses.length;
  coverage.excluded = excluded;
  const validRows = facts.packets.flatMap(p => rejected.some(r => r.domain === p.domain) ? [] : domains.filter(d => d.domain === p.domain));
  const valid = structuredClone(validRows).map(row => ({ ...row, candidate: { ...row.candidate,
    aliases: [], observations: [], compositions: [] } }));
  const executionComplete = complete && coverage.analyzed === coverage.total;
  const mechanicallyValid = executionComplete && rejected.every(r => r.diagnostic);
  const semanticallyValid = mechanicallyValid && rejected.length === 0;
  const quality = qualityOf(data);
  const counts = { accepted: 0, pending: coverage.candidateRecords, rejected: rejected.length,
    retainedDomains: facts.packets.length - requested.size };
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

export function acceptanceDecision(artifact, approved = false) {
  const { preview, coverage } = artifact.report;
  const exclusions = coverage.excluded.map(row => ({ ...row, decision: approved ? "exclude" : "pending" }));
  return { candidateSha256: fingerprint(artifact), decisions: decisionsFor(preview, approved ? "accept" : "pending"),
    ...(exclusions.length && { exclusions }) };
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
  assert(report.executionComplete && report.mechanicallyValid && report.coverage.analyzed === report.coverage.total);
  const decision = acceptanceDecision(artifact, true);
  if (decision.exclusions) {
    assert(report.status === "quarantined" && !report.semanticallyValid);
    assert.deepEqual(report.rejected.map(r => r.domain), decision.exclusions.map(d => d.domain));
  } else assert(report.status === "unapproved" && report.semanticallyValid && !report.rejected.length);
  assert(qualityOf(report.preview).ready, "Inadequate essential coverage");
  assert.equal(env.DECISIONS_SHA, fingerprint(decision), "Missing exact claim decisions or exclusions");
  verifyBehavior(report.preview, plan.sourceSha256);
  const snapshot = { schemaVersion: "1.0.0", status: "approved", sourceSha256: plan.sourceSha256,
    contractSha256: plan.contractSha256, domains: structuredClone(report.domains), decisions: decision.decisions,
    ...(decision.exclusions && { exclusions: decision.exclusions, reviewSha256: env.DECISIONS_SHA }) };
  // Keep the installed claim receipt stable. The source seal additionally
  // binds the maintainer's decision for every withheld domain.
  const source = seal(snapshot, origin(plan), env.APPROVE_DIGEST, decisionHash(report.preview, env.APPROVE_DIGEST));
  verifySource(source);
  return source;
}
