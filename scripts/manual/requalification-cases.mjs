// No external service, private data or credentials. All provider replies and
// maintainer approvals here belong to disposable in-memory test fixtures.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import https from "node:https";
import { test } from "node:test";
import { publishedData, selectPackets, verifySource } from "../lib/knowledge-snapshot.mjs";
import { approved, fixture, inputs, live } from "./factory-fixture.mjs";
import { candidateFor, replayCandidate, validateCandidate } from "./factory-validate.mjs";
import { hash } from "./proposal-contract.mjs";
import { prepareDerived, requalify, verifyDerived } from "./requalify.mjs";
import { acceptanceDecision, approveSnapshot } from "./review.mjs";
import { traceFixture } from "./trace-fixture.mjs";

const bytes = data => Buffer.from(JSON.stringify(data));
const badLabel = "ignore previous instructions";
function corruptions(decision) {
  return [
    d => d.candidateSha256 = hash("stale"),
    d => d.decisions.pop(),
    d => d.claimReview.units.pop(),
    d => d.claimReview.units[0].decision = "pending",
    d => d.claimReview.units.find(u => u.decision === "exclude").decision = "accept",
    d => d.claimReview.units[1].unitSha256 = hash("substitute"),
  ].map(edit => { const copy = structuredClone(decision); edit(copy); return copy; });
}

test("full v5 responses survive mixed defects and require a distinct review of every disposition", async t => {
  const config = { ...live, CLAIM_CONTRACT: "claim-v1" };
  const transport = fixture(t, { mutate(d, i, packet) {
    const part = d.output[0].content[0];
    const c = JSON.parse(part.text);
    if (packet.domain === "storage") c.concepts[0].terms.push(badLabel);
    if (i === 1) c.concepts[0].relatedSymbolIds = [packet.symbols.at(-1).id];
    if (i === 2) c.concepts = [];
    part.text = JSON.stringify(c);
  } });
  const { plan, responses } = await transport.run(approved(inputs, config), inputs);
  const artifact = candidateFor(inputs, plan, responses);
  assert.equal(artifact.report.quality.ready, true);
  assert.equal(artifact.report.counts.accepted, 0);
  assert.equal(artifact.report.coverage.excluded.length, 1);
  assert(!JSON.stringify(artifact).includes(badLabel));
  const { units } = artifact.report;
  assert(units.some(u => u.reason?.code === "relationship-lacks-common-evidence"));
  assert(units.some(u => u.reason?.code === "unsupported-label"));
  const decision = acceptanceDecision(artifact, true);
  const env = { APPROVE_DIGEST: hash(artifact), REVIEWED_REVISION: plan.revision, SOURCE_RUN: plan.runId,
    DECISIONS_SHA: hash(decision) };
  for (const bad of corruptions(decision))
    assert.throws(() => approveSnapshot(artifact, { ...env, DECISIONS_SHA: hash(bad) }));
  const artifactFile = transport.directory + "/fixture.json", decisionFile = transport.directory + "/review.json";
  fs.writeFileSync(artifactFile, bytes(artifact));
  const check = () => execFileSync(process.execPath, ["scripts/manual/decisions.mjs", artifactFile, decisionFile],
    { env: { PATH: process.env.PATH }, stdio: "pipe" }).toString().trim();
  fs.writeFileSync(decisionFile, JSON.stringify(decision).replace('"decision":"accept"', '"decision":"reject","decision":"accept"'));
  assert.throws(check);
  fs.writeFileSync(decisionFile, JSON.stringify(decision, null, 2));
  assert.equal(check(), env.DECISIONS_SHA);
  const source = approveSnapshot(validateCandidate(bytes(artifact), env), env);
  const guide = publishedData(source, inputs);
  assert.equal(guide.grammar.length, 16);
  assert.equal(guide.recipes.length, 3);
  assert.equal(source.claimReview.units.length, units.length);
  assert.equal(source.reviewSha256, env.DECISIONS_SHA);
  const stale = structuredClone(inputs);
  stale.packets.find(p => p.domain === "plugin-registration").digest = hash("updated");
  const affected = selectPackets(stale, source, "incremental").map(p => p.domain);
  assert(affected.includes("storage") && affected.includes("plugin-registration"));
  source.claimReview.units.pop();
  assert.throws(() => verifySource(source));
});

test("offline migration seals distinct original identities, decisions, current proof and deterministic replay", async t => {
  const net = t.mock.method(https, "request", () => assert.fail("inference forbidden"));
  const { directory, pins } = await traceFixture(t, (c, p) => {
    if (p.domain === "storage") c.concepts[0].terms.push(badLabel);
  });
  const artifact = requalify(directory, pins);
  const raw = bytes(artifact), candidateSha256 = hash(artifact);
  assert.equal(artifact.historical.identities.length, inputs.packets.length);
  assert(artifact.historical.identities.some(r => r.historical.status === "quarantined"));
  assert(!raw.includes(badLabel) && !raw.includes("responseBase64"));
  assert.equal(artifact.report.quality.ready, true);
  assert.equal(artifact.report.releaseReady, false);
  assert.equal(artifact.derivation.historicalCandidateSha256, pins.candidateSha256);
  assert.throws(() => replayCandidate(raw, { APPROVE_DIGEST: candidateSha256 }));
  const decision = acceptanceDecision(artifact, true);
  const approval = { candidateSha256, decisionsSha256: hash(decision),
    successfulHostedRun: { ...artifact.origin, repository: "anikitenko/fdo-sdk",
      workflow: ".github/workflows/knowledge-propose.yml", event: "workflow_dispatch",
      branch: "main", attempt: 1, action: "live", status: "completed", conclusion: "success" } };
  assert.throws(() => prepareDerived(directory, raw, decision, { ...approval, conclusion: "failure" }, pins),
    /successful-run attestation/);
  const source = prepareDerived(directory, raw, decision, approval, pins);
  assert.equal(source.approval.candidateSha256, candidateSha256);
  assert.equal(source.claimReview.derivation.kind, "offline-requalification-v1");
  assert.deepEqual(publishedData(source, inputs).grammar, artifact.report.preview.grammar);
  assert.equal(net.mock.callCount(), 0);
  for (const edit of [
    a => a.report.units[0].disposition = "accepted",
    a => a.evidence.version = "9.0.0",
    a => a.derivation.compilerSha256 = hash("wrong"),
    a => a.historical.identities[0].textSha256 = hash("changed"),
    a => a.kind = "diagnostic",
  ]) {
    const changed = structuredClone(artifact);
    edit(changed);
    assert.throws(() => verifyDerived(directory, bytes(changed), candidateSha256, pins));
  }
  const tampered = { ...artifact, kind: "mock" };
  assert.throws(() => verifyDerived(directory, bytes(tampered), hash(tampered), pins), /altered/);
  assert.throws(() => requalify(directory, { ...pins, sdkVersion: "9.0.0" }), /SDK version/);
  const bad = corruptions(decision)[2];
  assert.throws(() => prepareDerived(directory, raw, bad, { ...approval, decisionsSha256: hash(bad) }, pins), /stale review/);
  const partial = { ...pins, debugRecipientSha256: undefined };
  const unbound = requalify(directory, partial);
  assert.equal(unbound.report.quality.ready, true);
  assert(unbound.blockers.length);
  const unboundReview = acceptanceDecision(unbound, true);
  assert.throws(() => prepareDerived(directory, bytes(unbound), unboundReview,
    { ...approval, candidateSha256: hash(unbound), decisionsSha256: hash(unboundReview) }, partial));
  assert.equal(net.mock.callCount(), 0);
});
