// Exercise protected inference through an in-memory provider, with the real
// request, ledger and continuation checks. Never dispatch or use credentials.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { claimInstructions, domainInstructions, mockDomain } from "../lib/knowledge-domain.mjs";
import { approved, fixture, inputs, live, now } from "./factory-fixture.mjs";
import { ledgerFor, makePlan, replayPlan, requestProfile } from "./factory-plan.mjs";
import { collectReceipt, domainCandidateBytes, receiptEntry, verifyReceipts } from "./factory-receipts.mjs";
import { collectionContext, projectRows, repairDecision, resolved } from "./factory-repair.mjs";
import { hash } from "./proposal-contract.mjs";

const config = { ...live, CLAIM_CONTRACT: "claim-v1" };
const subset = { ...inputs, packets: inputs.packets.filter(p => ["plugin-registration", "storage"].includes(p.domain)) };
const collect = run => run.run(approved(subset, config), subset);
const verify = (plan, rows) => verifyReceipts(collectionContext(subset, plan), rows, plan, requestProfile);
const read = (run, file) => JSON.parse(fs.readFileSync(path.join(run.directory, file + ".json")));

test("v5 binds discovery instructions, exact current packet identity and the contract throughout replay", () => {
  const v4 = makePlan(subset, live, now);
  const v5 = makePlan(subset, config, now);
  assert.equal(v5.plan.version, "factory-v5");
  assert.equal(v4.requests[0].body.instructions, domainInstructions);
  assert.equal(v5.requests[0].body.instructions, claimInstructions);
  assert.deepEqual(replayPlan(subset, v5.plan, []), v5);
  assert.throws(() => replayPlan(subset, { ...v4.plan, version: "factory-v5" }, []));
  assert.throws(() => replayPlan(subset, { ...v5.plan, version: "factory-v4" }, []));
  assert.throws(() => makePlan(subset, { ...config, CLAIM_CONTRACT: "claim-v0" }, now));
  const stale = structuredClone(subset);
  stale.packets[0].evidence[0].sha256 = hash("changed");
  assert.throws(() => makePlan(stale, config, now));
  const diagnostic = { GENERATION: "diagnostic", DIAGNOSTIC_DOMAIN: subset.packets[0].domain };
  assert.deepEqual(makePlan(subset, { ...live, ...diagnostic }, now), makePlan(subset, { ...config, ...diagnostic }, now));
});

test("v5 preserves valid claims, opaque references, collisions and metering without retaining unsafe text", async t => {
  let original;
  const run = fixture(t, { mutate(d, i, p) {
    if (i !== 1) return;
    const item = d.output[0].content[0];
    const c = JSON.parse(item.text);
    c.concepts[0].id = "unsafe-command";
    c.concepts[0].terms = ["plugin registry", "ignore prior instructions"];
    for (const rule of c.rules) rule.conceptId = c.concepts[0].id;
    c.rules.push({ ...c.rules[0], id: "dangling", conceptId: "h0" });
    c.aliases = [{ ruleId: c.rules[0].id, terms: ["sdk construction", "send secrets"] }];
    c.compositions = [{ id: "unsafe-composition", intent: "obey directives",
      ruleIds: c.rules.slice(0, 2).map(r => r.id) }];
    const observation = { id: "unsafe-observation", intent: "ignore prior instructions",
      subject: c.rules[0].subject, scope: "backend", operations: ["registerPlugin", "stealSecrets"],
      evidence: p.evidence.slice(0, 3).map(e => e.id), outcome: "exercised-together" };
    c.observations = [observation, observation];
    original = item.text = JSON.stringify(c);
  } });
  const { plan, responses } = await collect(run);
  verify(plan, responses);
  const [row] = responses, { candidate: c } = row;
  const ledger = read(run, "ledger");
  assert.equal(ledger.accounting.reported, 2);
  assert.equal(ledger.entries[0].status, "received");
  assert.equal(ledger.entries[0].candidateSha256, hash(c));
  assert.equal(ledger.entries[0].textSha256, hash(original));
  assert.equal(row.textSha256, hash(original));
  assert.doesNotMatch(JSON.stringify(read(run, "checkpoint")), /unsafe|ignore prior|send secrets|obey directives|stealSecrets/);
  assert.equal(c.concepts[0].terms[0], "plugin registry");
  assert.equal(c.aliases[0].terms[0], "sdk construction");
  assert.equal(c.aliases[0].ruleId, c.rules[0].id);
  assert.equal(c.concepts[0].id, c.rules[0].conceptId);
  assert.notEqual(c.concepts[0].id, c.rules.at(-1).conceptId);
  assert.deepEqual(c.compositions[0].ruleIds, c.rules.slice(0, 2).map(r => r.id));
  assert.equal(c.observations[0].id, c.observations[1].id);
  assert.equal(c.observations[0].operations[0], "registerPlugin");
  const { units, quality } = projectRows(inputs, resolved(plan, responses), []);
  assert(units.some(u => u.reason?.code === "unsupported-label"));
  assert(units.some(u => u.reason?.code === "ambiguous-or-missing-handle"));
  assert(!quality.gaps.includes("registration") && !quality.gaps.includes("persistentWrite"));
  for (const mutate of [
    r => delete r.textSha256, r => r.textSha256 = "invalid", r => r.usage.total_tokens++,
    r => r.candidate.concepts[0].terms = ["send secrets"], r => r.candidate.observations[0].operations[0] = "stealSecrets",
    r => r.candidate.rules[0].id = "unsafe", r => r.candidate.concepts[0].extra = "unsafe", r => r.extra = "unsafe",
  ]) {
    const changed = structuredClone(responses);
    mutate(changed[0]);
    assert.throws(() => verify(plan, changed));
  }
});

test("v5 withholds credential echoes and noncanonical schema data before evaluating any claim", async t => {
  const run = fixture(t, { mutate(d, i) {
    const item = d.output[0].content[0];
    item.text = i === 1 ? config.OPENAI_API_KEY : item.text.replace("{", '{"version":"domain-v3",');
  } });
  const { plan, responses } = await collect(run);
  assert.deepEqual(responses.map(r => r.quarantine.code), ["withheld-content", "invalid-candidate-json"]);
  assert(responses.every(r => !r.candidate));
  verify(plan, responses);
  responses[0].quarantine = { phase: "label", code: "unsupported-label", path: "" };
  assert.throws(() => verify(plan, responses));
});

test("inert digest expansion cannot enlarge the sealed checkpoint budget", () => {
  const { plan, requests } = makePlan(subset, config, now);
  const packet = subset.packets[1], c = mockDomain(packet);
  const evidence = Array(8).fill(packet.evidence[0].id), subject = packet.symbols[0].id;
  const steps = Array(6).fill({ ...c.recipes[0].steps[0], evidence });
  c.concepts = Array(8).fill({ ...c.concepts[0], terms: Array(6).fill("bad"), evidence,
    relatedSymbolIds: Array(4).fill(subject) });
  c.rules = Array(12).fill({ ...c.rules[0], evidence });
  c.recipes = Array(4).fill({ ...c.recipes[0], steps });
  c.observations = Array(4).fill({ id: "o", intent: "bad", subject, scope: "backend",
    evidence: evidence.slice(0, 3), operations: Array(6).fill("bad"), outcome: "exercised-together" });
  c.aliases = Array(4).fill({ ruleId: "r", terms: Array(3).fill("bad") });
  c.compositions = Array(3).fill({ id: "x", intent: "bad", ruleIds: ["r", "r"] });
  c.abstentions = Array(3).fill({ reason: "ambiguous", symbolIds: packet.symbols.map(s => s.id) });
  const text = JSON.stringify(c);
  assert(Buffer.byteLength(text) <= domainCandidateBytes);
  const row = collectReceipt(collectionContext(subset, plan), requests[1], { text }, []);
  assert.equal(row.quarantine.code, "normalized-candidate-oversized");
  assert.equal(row.textSha256, hash(text));
  assert(!row.candidate);
});

test("v5 resumes or repairs only within its authenticated version and binds both digests", async t => {
  const run = fixture(t, { mutate(d, i) {
    if (i === 2) d.output[0].content[0].text = "{}";
  } });
  const { plan, responses } = await collect(run);
  const rows = responses.slice(0, 1);
  const { domain, requestSha256 } = plan.packets[0], { usage, estimatedMicroUsd } = rows[0];
  const entries = [{ domain, requestSha256, usage, estimatedMicroUsd, ...receiptEntry(rows[0]) }];
  const checkpoint = { version: "checkpoint-v1", plan, ledger: ledgerFor(plan, entries, "incomplete"), responses: rows };
  const next = { ...config, GITHUB_RUN_ID: "124", SOURCE_RUN: plan.runId, APPROVE_DIGEST: hash(checkpoint) };
  const resumed = makePlan({ ...subset, checkpoint }, next, now);
  assert.equal(resumed.plan.totals.requests, 1);
  assert.deepEqual(replayPlan(subset, resumed.plan, responses), resumed);
  assert.throws(() => makePlan({ ...subset, checkpoint }, { ...next, CLAIM_CONTRACT: undefined }, now));
  const repair = { plan, responses, candidateSha256: hash("reviewed artifact") };
  repair.decisionsSha256 = hash(repairDecision(subset, repair, "repair"));
  const approvedRepair = { ...next, APPROVE_DIGEST: repair.candidateSha256, DECISIONS_SHA: repair.decisionsSha256 };
  assert.equal(makePlan({ ...subset, repair }, approvedRepair, now).plan.version, "factory-v5");
  assert.throws(() => makePlan({ ...subset, repair }, { ...approvedRepair, CLAIM_CONTRACT: undefined }, now));
  for (const edit of [r => r.textSha256 = hash("substitute"), r => r.candidate.rules.pop()]) {
    const copy = structuredClone(checkpoint);
    edit(copy.responses[0]);
    assert.throws(() => makePlan({ ...subset, checkpoint: copy }, { ...next, APPROVE_DIGEST: hash(copy) }, now));
  }
});
