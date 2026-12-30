// Synthetic provider, actual checkout inventory and normal protected-job boundary.
import assert from "node:assert/strict";
import { test } from "node:test";
import { optionsFor } from "../lib/knowledge-behaviors.mjs";
import { approved, fixture, inputs, live, now } from "./factory-fixture.mjs";
import { ledgerFor, makePlan, replayPlan, requestProfile } from "./factory-plan.mjs";
import { receiptEntry } from "./factory-receipts.mjs";
import { repairDecision } from "./factory-repair.mjs";
import { residualDecision } from "./factory-residual.mjs";
import { candidateFor } from "./factory-validate.mjs";
import { hash } from "./proposal-contract.mjs";
import { collectApproved, parseProvider } from "./proposal-transport.mjs";

const luna = { ...live, CLAIM_CONTRACT: "claim-v2", REASONING: "none", RATE: "250,500,1000000" };
const sol = { ...luna, MODEL: "gpt-6.2-sol", REASONING: "medium", RATE: "5000,10000,2000000" };
const subset = { ...inputs, packets: inputs.packets.slice(0, 1) };
const missing = ["default-memory-store", "disabled-tab", "mounted-bindings"];
const workflows = ["save", "ownership"];

test("current Standard bounds, explicit effort, model identity and sealed request are mandatory", () => {
  const { plan, requests } = makePlan(subset, sol, now);
  const packet = plan.packets[0], body = requests[0].body;
  assert.equal(body.model, sol.MODEL);
  assert.deepEqual(body.reasoning, { effort: "medium" });
  assert.equal(body.max_output_tokens, 8192);
  assert.equal(packet.model, body.model);
  assert.equal(packet.reasoning, body.reasoning.effort);
  assert.equal(packet.requestSha256, hash(body));
  assert.equal(packet.inputNanoUsd, plan.profile.standardNanoUsd.write12h);
  assert.equal(packet.boundMicroUsd, packet.inputTokens * 5 + 81920);
  assert.equal(plan.profile.limits.attempts, 1);
  assert.equal(plan.profile.limits.timeoutMs, 120000);
  assert.equal(plan.profile.limits.runMs, 3600000);
  assert.deepEqual(replayPlan(subset, plan, []), { plan, requests });
  for (const invalid of [
    { MODEL: "gpt-6.2-sol-latest" }, { MODEL: "unreviewed" }, { MODEL: "gpt-6-luna" }, { MIGRATION: "true" },
    { REASONING: "" }, { REASONING: "none" }, { REASONING: "unexpected" }, { EXPIRES: "1900000000" },
    { RATE: "2000,10000,2000000" }, { RATE: "5000,9999,2000000" }, { RATE: "5000,10000,1" },
  ]) assert.throws(() => makePlan(subset, { ...sol, ...invalid }, now));
  for (const mutate of [
    p => p.profile.reasoning = "high", p => p.packets[0].reasoning = "low",
    p => p.packets[0].model = luna.MODEL, p => p.profile.standardNanoUsd.cached++,
  ]) {
    const altered = structuredClone(plan);
    mutate(altered);
    assert.throws(() => replayPlan(subset, altered, []));
  }
});

test("the transport binds approved bytes and scoped limits before opening a socket", async () => {
  const { plan, requests } = makePlan(subset, sol, now);
  const env = approved(subset, sol);
  const request = { plan, revision: plan.revision, digest: hash(plan), index: 0,
    profile: requestProfile(plan, 0), body: requests[0].body };
  let calls = 0;
  for (const mutate of [
    r => delete r.plan, r => r.plan.runId = "456", r => r.index++, r => r.profile.boundMicroUsd++,
    r => r.profile.limits.timeoutMs++, r => r.profile.limits.inputTokens++, r => r.body.instructions += " ",
    r => r.body.reasoning.effort = "high", r => r.body.max_output_tokens++, r => r.body.store = true,
    r => r.body.model = luna.MODEL, r => r.body.input += " ", r => r.body.tools.push({ type: "web_search" }),
    (r, e) => e.REASONING = "high", (r, e) => e.RATE = luna.RATE, (r, e) => e.MODEL = luna.MODEL,
  ]) {
    const copy = structuredClone(request), config = { ...env };
    mutate(copy, config);
    await assert.rejects(collectApproved(copy, config, () => { calls++; }));
  }
  assert.equal(calls, 0);
});

test("a reasoning item cannot introduce messages, actions, a model switch or a higher budget", () => {
  const profile = requestProfile(makePlan(subset, sol, now).plan, 0);
  const response = {
    object: "response", model: sol.MODEL, service_tier: "default", reasoning: { effort: "medium" },
    status: "completed", error: null, incomplete_details: null,
    usage: { input_tokens: 1000, output_tokens: 8000, total_tokens: 9000,
      output_tokens_details: { reasoning_tokens: 7400 } },
    output: [{ type: "reasoning", summary: [] }, { type: "message", role: "assistant", status: "completed",
      content: [{ type: "output_text", text: "{}" }] }],
  };
  const parse = raw => parseProvider(Buffer.from(JSON.stringify(raw)), profile);
  assert.equal(parse(response).estimatedMicroUsd, 85000);
  assert.equal(parse({ ...response, output: response.output.slice(1) }).text, "{}");
  for (const mutate of [
    r => r.output[0].type = "function_call", r => r.output.reverse(), r => r.output.push(r.output[1]),
    r => r.output[0].content = [{}], r => r.output[0].summary.push({ text: "unrequested" }),
    r => r.reasoning.mode = "pro", r => r.reasoning.effort = "high", r => delete r.reasoning,
    r => r.model = luna.MODEL, r => r.service_tier = "fast",
    r => Object.assign(r.usage, { output_tokens: 8193, total_tokens: 9193 }),
  ]) {
    const bad = structuredClone(response);
    mutate(bad);
    assert.throws(() => parse(bad), /rejected-response/);
  }
});

test("missing witnesses, stale packets and missing declarations cannot trigger unsupported requests", () => {
  const data = { concepts: [], grammar: [], recipes: [], sources: [] };
  const filtered = structuredClone(inputs);
  const storage = filtered.packets.find(p => p.domain === "storage");
  const options = optionsFor(storage);
  storage.evidence = storage.evidence.filter(e => e.role !== "memory-test");
  assert.throws(() => residualDecision(filtered, {}, data), /Stale SDK packet/);
  function reseal({ digest, ...packet }) { return hash(packet); }
  storage.digest = reseal(storage);
  const tabs = filtered.packets.find(p => p.domain === "ui-authoring-3");
  tabs.evidence = tabs.evidence.filter(e => e.kind !== "declaration");
  tabs.digest = reseal(tabs);
  const registration = filtered.packets.find(p => p.domain === "plugin-registration");
  registration.evidence = registration.evidence.filter(e => e.role !== "storage-grants");
  registration.digest = reseal(registration);
  const report = residualDecision(filtered, {}, data);
  assert(options.some(q => q.when === "default-memory-store"));
  assert(report.blocked.some(b => b.when === "default-memory-store"));
  assert(report.blocked.some(b => b.when === "disabled-tab"));
  assert(report.blocked.some(b => b.workflow === "persistentWrite" && b.unavailable.includes("json-storage")));
  assert(!report.domains.some(d => d.domain === "ui-authoring-3"));
  const target = report.domains.find(d => d.domain === "storage");
  assert(!target.rules.some(r => r.when === "default-memory-store"));
  assert.deepEqual(target.workflows.map(w => w.workflow), ["retry"]);
});

test("one mixed-model repair pays for exactly the residual owners and composes with earlier proofs", async t => {
  const original = fixture(t, { mutate(raw, i, packet) {
    const part = raw.output[0].content[0];
    const c = JSON.parse(part.text);
    c.rules = c.rules.filter(q => !missing.includes(q.when));
    c.recipes = c.recipes.filter(r => !workflows.includes(r.id));
    if (packet.domain === "storage") c.concepts[0].relatedSymbolIds = [];
    part.text = packet.domain === "capabilities" ? "{}" : JSON.stringify(c);
  } });
  const collected = await original.run(approved(inputs, luna), inputs);
  const before = candidateFor(inputs, collected.plan, collected.responses);
  assert.equal(before.report.quality.gaps.length, 6);
  const repair = { ...collected, candidateSha256: hash(before) };
  const selection = repairDecision(inputs, repair, "repair");
  assert.deepEqual(selection.blocked, []);
  assert.deepEqual(selection.domains.map(d => d.domain), ["lifecycle", "render-on-load", "storage", "ui-authoring-3"]);
  assert.deepEqual(selection.domains.flatMap(d => d.rules.map(r => r.when)).sort(), missing);
  const storage = selection.domains.find(d => d.domain === "storage");
  assert.equal(storage.workflows[0].links[0].target, "sym:.:PluginRegistry");
  assert(storage.workflows[0].links[0].choices.length);
  assert(!selection.domains.some(d => d.decision !== "repair"));
  repair.decisionsSha256 = hash(selection);
  const current = { ...inputs, repair };
  const config = { ...sol, GITHUB_RUN_ID: "124", SOURCE_RUN: collected.plan.runId,
    APPROVE_DIGEST: repair.candidateSha256, DECISIONS_SHA: repair.decisionsSha256 };
  assert.throws(() => makePlan(current, { ...config, DECISIONS_SHA: hash(repairDecision(inputs, repair)) }, now));
  assert.throws(() => makePlan(current, { ...config, REVIEWED_REVISION: "b".repeat(40) }, now));
  const forged = structuredClone(current);
  forged.repair.plan.migration = { plan: collected.plan, responses: collected.responses };
  assert.throws(() => makePlan(forged, config, now), /migration authorization/);
  assert.throws(() => makePlan(forged, { ...config, MIGRATION: "true" }, now));
  const { plan, requests } = makePlan(current, config, now);
  assert.equal(plan.profile.limits.runMs, 720000);
  assert.equal(plan.totals.requests, 4);
  for (const [i, { body, domain }] of requests.entries()) {
    const packet = inputs.packets.find(p => p.domain === domain);
    assert.deepEqual(JSON.parse(body.input), packet);
    assert.equal(plan.packets[i].requestSha256, hash(body));
    assert.equal(plan.packets[i].model, sol.MODEL);
    assert.doesNotMatch(body.instructions, /"outcome"|"relation"|receiptSha256|candidateSha256/);
    for (const q of optionsFor(packet)) assert(!body.instructions.includes('"' + q.outcome + '"'));
  }
  const follow = fixture(t, { mutate(raw) {
    raw.reasoning = { effort: "medium" };
    const part = raw.output[0].content[0];
    const c = JSON.parse(part.text);
    c.rules = c.rules.filter(q => missing.includes(q.when));
    c.recipes = c.recipes.filter(r => workflows.includes(r.id));
    part.text = JSON.stringify(c);
    raw.output.unshift({ type: "reasoning", summary: [] });
  } });
  const completed = await follow.run(approved(current, config), current);
  assert.equal(follow.calls.length, 4);
  const after = candidateFor(inputs, plan, completed.responses);
  assert(after.report.quality.ready, after.report.quality.gaps.join(", "));
  assert.equal(after.accounting.estimatedMicroUsd, 4 * 11000);
  assert.equal(after.cumulativeAccounting.estimatedMicroUsd, 4 * 11000 + original.calls.length * 550);
  assert.deepEqual(repairDecision(inputs, { ...completed, candidateSha256: hash(after) }).domains, []);

  // Resume a safely completed prefix without resending its target or changing model settings.
  const [first] = completed.responses;
  const entry = { domain: first.domain, requestSha256: plan.packets[0].requestSha256, usage: first.usage,
    estimatedMicroUsd: first.estimatedMicroUsd, ...receiptEntry(first) };
  const checkpoint = { version: "checkpoint-v1", plan, ledger: ledgerFor(plan, [entry], "incomplete"), responses: [first] };
  const resume = { ...sol, GITHUB_RUN_ID: "125", SOURCE_RUN: plan.runId, APPROVE_DIGEST: hash(checkpoint) };
  const resuming = { ...inputs, checkpoint };
  const continued = makePlan(resuming, resume, now);
  assert.equal(continued.plan.totals.requests, 3);
  assert.equal(continued.plan.profile.limits.runMs, plan.profile.limits.runMs);
  assert.deepEqual(continued.requests, requests);
  assert.deepEqual(replayPlan(inputs, continued.plan, completed.responses), continued);
  const resumed = candidateFor(inputs, continued.plan, completed.responses);
  assert.deepEqual(resumed.report.preview, after.report.preview);
  assert.deepEqual(resumed.cumulativeAccounting, after.cumulativeAccounting);
  assert.equal(resumed.accounting.estimatedMicroUsd, 3 * 11000);
  assert.equal(resumed.retainedAccounting.estimatedMicroUsd, before.accounting.estimatedMicroUsd + 11000);
  assert.throws(() => makePlan(resuming, { ...resume, REASONING: "low" }, now));
  assert.throws(() => makePlan(resuming, { ...resume, MODEL: luna.MODEL, RATE: luna.RATE }, now));
});
