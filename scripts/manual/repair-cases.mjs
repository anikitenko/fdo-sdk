// Never dispatch. Private tests replay the pinned pair. Only the new replies
// in these tests use an in-memory provider, and no source file is written.
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import path from "node:path";
import { approved, fixture, inputs, live, now } from "./factory-fixture.mjs";
import { makePlan } from "./factory-plan.mjs";
import { assertPreserved } from "./factory-preservation.mjs";
import { repairDecision } from "./factory-repair.mjs";
import { candidateFor, replayCandidate, validateCandidate } from "./factory-validate.mjs";
import { hash } from "./proposal-contract.mjs";
import { acceptanceDecision, approveSnapshot } from "./review.mjs";
import { recoveryFiles } from "./recover.mjs";

const luna = { ...live, CLAIM_CONTRACT: "claim-v2", REASONING: "none", RATE: "250,500,1000000" };
const sol = { ...luna, MODEL: "gpt-6.2-sol", REASONING: "medium", RATE: "5000,10000,2000000" };
const bytes = value => Buffer.from(JSON.stringify(value));

function next(candidate, runId) {
  const { plan, responses } = candidate;
  const parent = { plan, responses, candidateSha256: hash(candidate) };
  const selection = repairDecision(inputs, parent, "repair");
  const repair = { ...parent, decisionsSha256: hash(selection) };
  const data = { ...inputs, repair };
  const env = { ...sol, SOURCE_RUN: plan.runId, GITHUB_RUN_ID: runId, APPROVE_DIGEST: parent.candidateSha256,
    DECISIONS_SHA: repair.decisionsSha256, ...(plan.migration && { MIGRATION: "true" }) };
  return { data, env };
}

test("omission, quarantine and partial recipe do not erase paid proofs on successive sealed repairs", async t => {
  const generation = fixture(t, { mutate(raw, _, packet) {
    if (packet.domain !== "storage") return;
    const part = raw.output[0].content[0], discovery = JSON.parse(part.text);
    discovery.rules = discovery.rules.filter(r => r.when !== "default-memory-store");
    part.text = JSON.stringify(discovery);
  } });
  const start = await generation.run(approved(inputs, luna), inputs);
  const original = candidateFor(inputs, start.plan, start.responses);
  assert.deepEqual(original.report.quality.gaps, ["persistence"]);
  let previous = original;
  for (const id of ["124", "125", "126"]) {
    const { data, env } = next(previous, id);
    const repair = fixture(t, { mutate(raw) {
      raw.reasoning = { effort: "medium" };
      const part = raw.output[0].content[0], discovery = JSON.parse(part.text);
      discovery.rules = discovery.rules.filter(r => r.when === "default-memory-store" && id === "126");
      discovery.recipes = discovery.recipes.filter(r => r.id === "retry");
      discovery.recipes[0].steps.pop();
      part.text = id === "125" ? "{}" : JSON.stringify(discovery);
    } });
    const result = await repair.run(approved(data, env), data);
    assert.equal(repair.calls.length, 1);
    const current = candidateFor(inputs, result.plan, result.responses);
    assertPreserved(previous.report.preview, current.report.preview);
    assert.equal(current.accounting.requests, 1);
    assert.deepEqual(current.retainedAccounting, previous.cumulativeAccounting);
    assert.equal(current.report.receipts.length, current.cumulativeAccounting.requests);
    assert.equal(current.report.quality.ready, id === "126");
    if (id === "125") {
      assert(current.report.units.some(u => u.kind === "receipt" && u.disposition === "rejected"));
      assert(!current.report.coverage.excluded.some(e => e.domain === "storage"));
    } else assert(current.report.units.some(u => u.reason?.code === "incomplete-or-unordered-workflow"));
    previous = current;
  }
  const env = { ...sol, SOURCE_RUN: previous.plan.runId, APPROVE_DIGEST: hash(previous) };
  assert.deepEqual(replayCandidate(bytes(previous), env), previous);
  assert.throws(() => replayCandidate(bytes(previous), { ...env, REVIEWED_REVISION: "b".repeat(40) }));
  assert.throws(() => approveSnapshot(previous, { ...env, DECISIONS_SHA: hash(acceptanceDecision(previous)) }));
  const changed = structuredClone(previous.report.preview);
  changed.grammar = changed.grammar.filter(r => r.when !== "json-successful-write");
  assert.throws(() => assertPreserved(previous.report.preview, changed), /Lost verified grammar/);
  const tampered = structuredClone(previous);
  tampered.plan.repair.responses[0].estimatedMicroUsd++;
  assert.throws(() => replayCandidate(bytes(tampered), { ...env, APPROVE_DIGEST: hash(tampered) }));
});

const archive = process.env.FDO_KNOWLEDGE_ARCHIVE;
test("real recovery is review-only and survives a simulated cross-revision repair with omitted and invalid replies",
  { skip: !archive }, async t => {
    const files = recoveryFiles(archive);
    const candidate = files["candidate.json"], draft = files["follow-up.json"];
    const read = run => JSON.parse(fs.readFileSync(path.join(archive, run, "candidate.json")));
    const original = read("52688218070"), repair = read("52689934551");
    assertPreserved(original.report.preview, candidate.report.preview);
    assertPreserved(repair.report.preview, candidate.report.preview);
    assert.equal(candidate.report.counts.pending, 240);
    assert.equal(candidate.report.receipts.length, 68);
    assert.equal(candidate.report.coverage.indexedDomains, 56);
    assert.equal(candidate.accounting.requests, 0);
    assert.deepEqual(candidate.cumulativeAccounting, repair.cumulativeAccounting);
    assert.deepEqual(candidate.report.quality, original.report.quality);
    assert.equal(files["census.json"].conditions.length, 16);
    assert.equal(files["census.json"].domains.flatMap(d => d.symbols).length, 515);
    const { data, env } = next(candidate, "1001");
    assert.notEqual(env.REVIEWED_REVISION, candidate.plan.revision);
    assert.throws(() => validateCandidate(bytes(candidate), { ...env, REVIEWED_REVISION: candidate.plan.revision }));
    assert.throws(() => approveSnapshot(candidate, { ...env, REVIEWED_REVISION: candidate.plan.revision }));
    assert.throws(() => makePlan(data, { ...env, MIGRATION: "false" }, now));
    const changed = structuredClone(data);
    changed.repair.plan.migration.responses[0].textSha256 = hash("changed");
    assert.throws(() => makePlan(changed, env, now), /Unrecognized historical receipts/);
    const config = approved(data, { ...env, RATE: draft.inputs.rate });
    const follow = fixture(t, { mutate(raw) {
      raw.reasoning = { effort: "medium" };
      raw.output[0].content[0].text = "{}";
    } });
    const { plan, responses } = await follow.run(config, data);
    assert.deepEqual(follow.calls, files["requests.json"].map(r => r.body));
    assert.deepEqual(plan.packets, draft.packets);
    assert.deepEqual(plan.totals, draft.totals);
    const simulated = candidateFor(inputs, plan, responses);
    assert.deepEqual(simulated.report.preview, candidate.report.preview);
    assert.deepEqual(simulated.retainedAccounting, candidate.cumulativeAccounting);
    assert.equal(simulated.cumulativeAccounting.requests, 72);
    assert.equal(simulated.report.receipts.filter(r => r.origin.model === sol.MODEL).length, 4);
    assert.throws(() => approveSnapshot(simulated, { ...env, SOURCE_RUN: plan.runId,
      APPROVE_DIGEST: hash(simulated), DECISIONS_SHA: hash(acceptanceDecision(simulated, true)) }), /Inadequate essential/);

    // Feasibility control only. Return synthetic answers for the four
    // sealed requests, with no repetition of earlier behavioral rules.
    // Never write or approve the mixed result.
    const control = fixture(t, { mutate(raw, i) {
      const { target } = draft.packets[i - 1];
      raw.reasoning = { effort: "medium" };
      const part = raw.output[0].content[0], c = JSON.parse(part.text);
      c.rules = c.rules.filter(r => target.rules.some(q => q.when === r.when));
      c.recipes = c.recipes.filter(r => target.workflows.some(w =>
        hash(w.conditions) === hash(r.steps.map(s => s.when).sort())));
      part.text = JSON.stringify(c);
    } });
    const trial = await control.run(approved(data, { ...env, GITHUB_RUN_ID: "1002", RATE: draft.inputs.rate }), data);
    const synthetic = candidateFor(inputs, trial.plan, trial.responses);
    assertPreserved(candidate.report.preview, synthetic.report.preview);
    assert.deepEqual(synthetic.report.quality.gaps, []);
    assert.equal(synthetic.report.counts.accepted, 0);
    assert.equal(synthetic.report.releaseReady, false);
    assert.throws(() => approveSnapshot(synthetic, { ...env, SOURCE_RUN: trial.plan.runId,
      APPROVE_DIGEST: hash(synthetic), DECISIONS_SHA: hash(acceptanceDecision(synthetic)) }), /Missing exact claim/);
  });
