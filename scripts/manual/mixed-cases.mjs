// No network, real approval, repository writes or provider credentials.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { optionalGuide } from "../knowledge/consumer.mjs";
import { rehearsalArchive } from "../knowledge/evaluation/rehearse.mjs";
import { assertReleasePolicy } from "../lib/knowledge.mjs";
import { decisionHash } from "../lib/knowledge-quality.mjs";
import { publishedData, selectPackets } from "../lib/knowledge-snapshot.mjs";
import { extractArchive } from "../lib/package-archive.mjs";
import { approved, fixture, inputs, live, now, revision, small } from "./factory-fixture.mjs";
import { makePlan } from "./factory-plan.mjs";
import { repairDecision } from "./factory-repair.mjs";
import { candidateFor, validateCandidate } from "./factory-validate.mjs";
import { rehearseMixed, reviewEnv } from "./mixed-rehearsal.mjs";
import { hash } from "./proposal-contract.mjs";
import { acceptanceDecision, approveSnapshot } from "./review.mjs";

const bytes = data => Buffer.from(JSON.stringify(data));
test("59 metered receipts, explicit exclusions and independently authorized repair through an installed consumer", async t => {
  const { candidate, repaired, source, next, config, decision, ledger } = await rehearseMixed(t);
  const digest = hash(candidate);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sdk-mixed-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const candidateFile = path.join(dir, "candidate.json");
  const decisionFile = path.join(dir, "decisions.json");
  fs.writeFileSync(candidateFile, bytes(candidate));
  const decide = (...args) => execFileSync(process.execPath, ["scripts/manual/decisions.mjs", "--repair", candidateFile, ...args],
    { stdio: "pipe", env: { HOME: dir, PATH: process.env.PATH, TMPDIR: dir } }).toString().trim();
  const pending = JSON.parse(decide());
  assert(pending.domains.every(d => d.decision === "pending"));
  for (const d of pending.domains) d.decision = "repair";
  assert.deepEqual(pending, decision);
  fs.writeFileSync(decisionFile, bytes(pending));
  assert.equal(decide(decisionFile), config.DECISIONS_SHA);
  assert(fs.readFileSync(candidateFile).equals(bytes(candidate)));

  for (const patch of [{ GITHUB_RUN_ID: live.GITHUB_RUN_ID }, { APPROVE_DIGEST: hash("wrong") },
    { SOURCE_RUN: "555" }, { DECISIONS_SHA: "" }, { MODEL: "other" }, { GENERATION: "incremental" },
    { REVIEWED_REVISION: "b".repeat(40) }, { RATE: "126,500,1" }])
    assert.throws(() => makePlan(next, { ...config, ...patch }, now));
  for (const edit of [
    copy => copy.responses[0].candidate.concepts[0].terms = ["browser api"],
    copy => copy.responses[1].quarantine.path = "/rules/0",
    copy => copy.responses[1].textSha256 = hash("substitute"),
    copy => copy.responses[1].quarantine.claimId = "private",
    copy => copy.responses.reverse(),
  ]) {
    const repair = structuredClone(next.repair);
    edit(repair);
    assert.throws(() => makePlan({ ...inputs, repair }, config, now));
  }
  assert.deepEqual(repairDecision(inputs, { ...repaired, candidateSha256: hash(repaired) }).domains, []);

  // An alternate, explicit maintainer decision may exclude nonessential
  // failures. Approval of just the surviving claims cannot authorize this.
  const env = reviewEnv(candidate);
  const silent = decisionHash(candidate.report.preview, digest);
  assert.throws(() => approveSnapshot(candidate, { ...env, DECISIONS_SHA: silent }));
  const missing = acceptanceDecision(candidate, true);
  missing.exclusions.pop();
  assert.throws(() => approveSnapshot(candidate, { ...env, DECISIONS_SHA: hash(missing) }));
  const partial = approveSnapshot(validateCandidate(bytes(candidate), env), env);
  assert.equal(partial.exclusions.length, 7);
  assert.equal(partial.reviewSha256, env.DECISIONS_SHA);
  assert.deepEqual(selectPackets(inputs, partial, "incremental").map(p => p.domain), decision.domains.map(d => d.domain));
  const guide = publishedData(partial, inputs);
  assert.deepEqual(guide.concepts, candidate.report.preview.concepts);
  assertReleasePolicy({ ...guide, sdk: { version: "1.17.0" } });
  for (const { domain } of partial.exclusions) {
    for (const rows of [partial.domains, guide.concepts, guide.grammar, guide.recipes])
      assert(!rows.some(r => r.domain === domain));
  }
  const changed = structuredClone(partial);
  changed.exclusions.pop();
  assert.throws(() => publishedData(changed, inputs));
  assert.equal(hash(candidate), digest);

  // Exercise package binding, the same archive loader and release quality gate.
  const installed = path.join(dir, "node_modules/@anikitenko/fdo-sdk");
  fs.mkdirSync(path.dirname(installed), { recursive: true });
  extractArchive(rehearsalArchive(dir, source), installed);
  const { guidance } = optionalGuide(createRequire(path.join(dir, "consumer.cjs")));
  assert.equal(guidance.status, "generated");
  assert.equal(guidance.snapshot.candidateSha256, hash(repaired));
  assert.deepEqual(guidance.grammar, repaired.report.preview.grammar);
  assertReleasePolicy(guidance);
  assert.doesNotMatch(JSON.stringify(guidance), /api function|selection after teardown|privatehandle|untrusted payload/);
  t.diagnostic(JSON.stringify({ collected: ledger.accounting, candidateSha256: digest, excluded: partial.exclusions.length,
    repair: repaired.accounting, total: repaired.cumulativeAccounting, snapshotSha256: source.approval.snapshotSha256,
    installed: guidance.status, claims: source.decisions.length }));
});

test("an essential abstention blocks approval and narrows a new plan to the gap", async t => {
  const attempt = fixture(t, { mutate(response, i, packet) {
    if (packet.domain !== "storage") return;
    const part = response.output[0].content[0];
    const candidate = JSON.parse(part.text);
    candidate.concepts = []; candidate.rules = []; candidate.recipes = [];
    candidate.abstentions = [{ reason: "insufficient-evidence", symbolIds: packet.symbols.map(s => s.id) }];
    part.text = JSON.stringify(candidate);
  } });
  const result = await attempt.run(approved(inputs), inputs);
  const artifact = candidateFor(inputs, result.plan, result.responses);
  assert(artifact.report.quality.gaps.includes("persistence"));
  assert.throws(() => approveSnapshot(artifact, reviewEnv(artifact)), /coverage/);
  const parent = { ...result, candidateSha256: hash(artifact) };
  const decision = repairDecision(inputs, parent, "repair");
  assert.deepEqual(decision.domains.map(d => d.domain), ["storage"]);
  const repair = { ...parent, decisionsSha256: hash(decision) };
  const { plan } = makePlan({ ...inputs, repair }, { ...live, SOURCE_RUN: live.GITHUB_RUN_ID,
    APPROVE_DIGEST: hash(artifact), DECISIONS_SHA: hash(decision), GITHUB_RUN_ID: "555" }, now);
  assert.equal(plan.totals.requests, 1);
});

test("unexpected validator faults stop collection even after a properly billed response", async t => {
  const changed = structuredClone(small);
  const attempt = fixture(t, { mutate() {
    // Simulate an internal inventory failure, outside the untrusted response.
    Object.defineProperty(changed.packets[0], "symbols", { get() { throw Error("private fault"); } });
  } });
  await assert.rejects(attempt.run(approved(changed), changed, { head: () => revision }), /stopped/);
  assert.equal(attempt.calls.length, 1);
  const file = fs.readFileSync(path.join(attempt.directory, "checkpoint.json"), "utf8");
  assert.doesNotMatch(file, /private fault/);
  assert.equal(JSON.parse(file).ledger.accounting.estimatedMicroUsd, 425);
  assert.deepEqual(JSON.parse(file).responses, []);
});
