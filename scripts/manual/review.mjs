// Provider-free. No model-supplied filesystem paths, diffs or commands.
import assert from "node:assert/strict";
import { verifyBehavior } from "../lib/verify-knowledge-behavior.mjs";
import { inventory } from "../lib/knowledge-inventory.mjs";
import { changes, fingerprint, mergeDomains, seal, selectPackets, verifyDependencies, verifySource } from "../lib/knowledge-snapshot.mjs";
import { decisionsFor, decisionHash, qualityOf } from "../lib/knowledge-quality.mjs";
import { readSource } from "../lib/knowledge.mjs";
import { origin, parentOf, projectRows, projectSet, resolved } from "./factory-repair.mjs";
import { accumulationContract, contract } from "../lib/knowledge-claims.mjs";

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

function reviewCollection(facts, previous, selected, plan, responses) {
  const retained = selected.retained?.domains ?? [];
  const { domains, units, receipts } = projectSet(facts, plan, responses, retained);
  const identity = ({ domain, digest }) => ({ domain, digest });
  assert.deepEqual(domains.map(identity), selected.packets.map(identity), "Partial or stale collection");
  const verified = new Set(units.filter(u => u.disposition === "verified").map(u => u.receiptSha256));
  const excluded = [];
  for (const row of domains) {
    const proofs = receipts.filter(r => r.domain === row.domain);
    if (row.quarantine) excluded.push(proofs[0]);
    else row.origin = (proofs.find(p => verified.has(p.receiptSha256)) ?? proofs[0]).origin;
  }
  const requested = new Set(plan.packets.map(p => p.domain));
  const report = reportFor(facts, previous, [...retained, ...domains], excluded, requested, responses.length, true, units);
  if (retained.length) {
    report.retainedSource = { sourceSha256: fingerprint(previous),
      reviewSha256: previous.reviewSha256 ?? previous.approval.decisionsSha256 };
    const inherited = [previous.claimReview?.receipts, previous.claimReview?.retainedSource?.receipts]
      .flatMap(rows => rows ?? []).filter(r => retained.some(d => d.domain === r.domain));
    if (inherited.length) report.retainedSource.receipts = inherited;
  }
  // In an independent refresh of approved source, changed SDK packets
  // invalidate old proofs. Omissions from still-current packets require a
  // separate reviewed decision. Repair of a candidate cannot opt into this.
  const { removed, changed, stale } = report.changes;
  const superseded = [...removed, ...changed.map(c => c.previous)]
    .filter(r => !stale.some(s => s.id === r.id && s.kind === r.kind))
    .map(({ id, kind, domain, digest, sha256 }) => ({ id, kind, domain, digest, sha256 }));
  if (superseded.length) report.superseded = superseded;
  return { ...report, contract: accumulationContract, receipts };
}

export function reviewSnapshot(facts, previous, plan, responses) {
  const selected = select(facts, previous, plan.mode);
  for (const field of ["sourceSha256", "contractSha256", "previousSha256"]) assert.equal(plan[field], selected[field]);
  if (plan.version === "factory-v6") return reviewCollection(facts, previous, selected, plan, responses);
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
  const projected = plan.version === "factory-v5" && projectRows(facts, current, domains);
  for (const { row: receipt, owner } of current.values()) {
    const row = projected && !receipt.quarantine ? projected.domains.find(d => d.domain === receipt.domain) : receipt;
    if (row.quarantine) {
      assert(!row.candidate);
      excluded.push({ ...identity(row), receiptSha256: fingerprint(receipt), origin: origin(owner) });
      domains.push({ ...identity(row), quarantine: row.quarantine });
    } else domains.push({ ...identity(row), origin: origin(owner), candidate: row.candidate });
  }
  return reportFor(facts, previous, domains, excluded, requested, responses.length, complete, projected?.units);
}

export function reportFor(facts, previous, domains, excluded, requested, responseCount, complete, units) {
  const { data, coverage, rejected, discoveries } = mergeDomains(facts, domains);
  if (units) verifyDependencies(domains, data);
  for (const row of coverage.domains) row.selection = requested.has(row.domain) ? "requested" : "retained";
  coverage.requested = requested.size;
  coverage.responses = responseCount;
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
  if (units) counts.units = Object.fromEntries(["verified", "review-only", "rejected"].map(disposition =>
    [disposition, units.filter(u => u.disposition === disposition).length]));
  return {
    status: !mechanicallyValid ? "incomplete" : semanticallyValid ? "unapproved" : "quarantined",
    executionComplete, mechanicallyValid, semanticallyValid,
    counts, coverage, quality, rejected, discoveries, review: decisionsFor(data), releaseReady: false,
    ...(units && { contract, units }),
    ...(units && previous.claimReview && selectedFromPrevious(valid, previous) && {
      retainedSource: { sourceSha256: fingerprint(previous), reviewSha256: previous.reviewSha256 },
    }),
    domains: valid, preview: data, changes: changes(previous.domains, valid, facts),
  };
}

function selectedFromPrevious(valid, previous) {
  return valid.some(row => previous.domains.some(d => row.domain === d.domain && fingerprint(row) === fingerprint(d)));
}

export function review(plan, responses) {
  return reviewSnapshot(inventory(), readSource(), plan, responses);
}

export function acceptanceDecision(artifact, approved = false) {
  const { preview, coverage, units, receipts } = artifact.report;
  const exclusions = coverage.excluded.map(row => ({ ...row, decision: approved ? "exclude" : "pending" }));
  const claimReview = units && { contract: artifact.report.contract, ...(receipts && { receipts }),
    ...(artifact.derivation && { derivation: artifact.derivation }),
    ...(artifact.report.retainedSource && { retainedSource: artifact.report.retainedSource }),
    ...(artifact.report.superseded && { superseded: artifact.report.superseded.map(r =>
      ({ ...r, decision: approved ? "supersede" : "pending" })) }),
    units: units.map(u => ({ id: u.id, unitSha256: fingerprint(u),
      ...(receipts && { receiptSha256: u.receiptSha256,
        ...(u.disposition === "verified" && u.projectedId && { projectedId: u.projectedId }) }),
      decision: !approved ? "pending" : u.disposition === "verified" ? "accept" : "exclude" })) };
  return { candidateSha256: fingerprint(artifact), decisions: decisionsFor(preview, approved ? "accept" : "pending"),
    ...(exclusions.length && { exclusions }), ...(claimReview && { claimReview }) };
}

// Called only after independent replay of the whole artifact. Deployment
// authorization to spend and approval to propose a snapshot are separate.
export function approveSnapshot(artifact, env) {
  const { plan, report } = artifact;
  assert(!artifact.derivation && !artifact.kind && !plan.migration);
  assert(plan.mode !== "diagnostic", "Diagnostic runs cannot be approved");
  assert.equal(env.APPROVE_DIGEST, fingerprint(artifact), "approval digest mismatch");
  assert.equal(plan.runId, env.SOURCE_RUN);
  assert.equal(plan.revision, env.REVIEWED_REVISION);
  assert.equal(plan.profile.mode, "live");
  return reviewedSource(artifact, env, origin(plan), plan);
}

// Both callers must replay the entire artifact from their respective trusted
// inputs before reaching this common final decision and executable test gate.
export function reviewedSource(artifact, env, provenance, evidence) {
  const { report } = artifact;
  assert.equal(env.APPROVE_DIGEST, fingerprint(artifact));
  assert(!artifact.blockers?.length);
  assert(report.executionComplete && report.mechanicallyValid && report.coverage.analyzed === report.coverage.total);
  const decision = acceptanceDecision(artifact, true);
  if (decision.exclusions) {
    assert(report.status === "quarantined" && !report.semanticallyValid);
    assert.deepEqual(report.rejected.map(r => r.domain), decision.exclusions.map(d => d.domain));
  } else assert(report.status === "unapproved" && report.semanticallyValid && !report.rejected.length);
  assert(qualityOf(report.preview).ready, "Inadequate essential coverage");
  assert.equal(env.DECISIONS_SHA, fingerprint(decision), "Missing exact claim decisions or exclusions");
  verifyBehavior(report.preview, evidence.sourceSha256);
  const snapshot = { schemaVersion: "1.0.0", status: "approved", sourceSha256: evidence.sourceSha256,
    contractSha256: evidence.contractSha256, domains: structuredClone(report.domains), decisions: decision.decisions,
    ...(decision.exclusions && { exclusions: decision.exclusions }),
    ...(decision.claimReview && { claimReview: decision.claimReview }),
    ...((decision.exclusions || decision.claimReview) && { reviewSha256: env.DECISIONS_SHA }) };
  // Keep the installed claim receipt stable. The source seal additionally
  // binds the maintainer's decision for every withheld domain.
  const source = seal(snapshot, provenance, env.APPROVE_DIGEST, decisionHash(report.preview, env.APPROVE_DIGEST));
  verifySource(source);
  return source;
}
