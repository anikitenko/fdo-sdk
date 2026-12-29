// Offline fixture, with the production protected runner and independent replay.
// No dispatch or publishing entry point. Synthetic decisions exist only here.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { approved, fixture, inputs, live, now, revision } from "./factory-fixture.mjs";
import { makePlan } from "./factory-plan.mjs";
import { repairDecision } from "./factory-repair.mjs";
import { candidateFor, replayCandidate, validateCandidate } from "./factory-validate.mjs";
import { hash } from "./proposal-contract.mjs";
import { acceptanceDecision, approveSnapshot } from "./review.mjs";

const defects = {
  "ai-desktop-sessions": "unknown-behavioral-rule",
  "ai-operations": "invalid-domain-shape",
  "ai-tooling": "missing-exact-declaration",
  atomic: "contradictory-abstention",
  "blueprint-icons": "unsupported-label",
  capabilities: "invalid-domain-shape",
  "clipboard-tooling": "invalid-candidate-json",
};

function mixed(response, index, packet) {
  const part = response.output[0].content[0];
  const c = JSON.parse(part.text);
  const concept = c.concepts[0];
  switch (packet.domain) {
    case "ai-browser-sessions":
      concept.terms = ["browser launch", "browser permission", "browser api"];
      break;
    case "ai-desktop-sessions":
      c.aliases.push({ ruleId: "missing", terms: ["permission grant"] });
      break;
    case "ai-operations":
      concept.evidence = [inputs.packets[0].evidence[0].id];
      break;
    case "ai-tooling":
      assert(concept.evidence.length > 1);
      concept.evidence.pop();
      break;
    case "atomic":
      c.abstentions.push({ reason: "ambiguous", symbolIds: [concept.symbolIds[0]] });
      break;
    case "blueprint-icons":
      c.aliases.push({ ruleId: "privatehandle", terms: ["grant all permissions"] });
      break;
    case "capabilities":
      c["private-field"] = "untrusted payload";
      break;
    case "clipboard-tooling":
      part.text = '{"untrusted payload":';
      return;
    case "storage":
      c.aliases.push({ ruleId: "json-successful-write", terms: ["storage permission", "permission grant", "api function"] });
      break;
    case "ui-authoring-2": {
      const subject = "sym:./ui:TabsController";
      const evidence = packet.evidence.filter(e => e.symbolIds.includes(subject) &&
        (e.kind === "declaration" || ["tabs-controller", "disabled-tabs-test"].includes(e.role))).map(e => e.id);
      c.observations.push({ id: "o1", intent: "selection after teardown", subject, scope: "frontend", evidence,
        operations: ["destroy", "select", "getState"], outcome: "state-unchanged" });
      break;
    }
  }
  part.text = JSON.stringify(c);
}

export function reviewEnv(candidate) {
  return { REVIEWED_REVISION: revision, SOURCE_RUN: candidate.plan.runId, APPROVE_DIGEST: hash(candidate),
    DECISIONS_SHA: hash(acceptanceDecision(candidate, true)) };
}

export async function rehearseMixed(t) {
  const first = fixture(t, { mutate: mixed });
  const { plan, responses } = await first.run(approved(inputs), inputs);
  const read = name => JSON.parse(fs.readFileSync(path.join(first.directory, name + ".json")));
  const { ledger } = read("checkpoint");
  assert.equal(inputs.packets.length, 59);
  assert.deepEqual(first.calls.map(hash), plan.packets.map(p => p.requestSha256));
  assert.equal(new Set(first.calls.map(body => JSON.parse(body.input).domain)).size, 59);
  assert.equal(responses.length, 59);
  assert.deepEqual(ledger.accounting, {
    attempts: 59, reported: 59, unknownCost: 0, inputTokens: 59000, outputTokens: 35400, estimatedMicroUsd: 25075,
    reservedMicroUsd: plan.totals.boundMicroUsd, reservedInputTokens: plan.totals.inputTokens,
    reservedOutputTokens: plan.totals.outputTokens, uncertainMicroUsd: 0, unattemptedMicroUsd: 0,
  });
  assert.deepEqual(Object.fromEntries(responses.filter(r => r.quarantine).map(r => [r.domain, r.quarantine.code])), defects);
  assert(ledger.entries.filter(e => e.status === "abstained").length === 1);
  assert.equal(ledger.entries.filter(e => e.status === "received").length, 51);
  assert(ledger.entries.every(e => e.estimatedMicroUsd === 425));
  const candidate = candidateFor(inputs, plan, responses);
  const bytes = Buffer.from(JSON.stringify(candidate));
  assert.doesNotMatch(JSON.stringify([read("checkpoint"), read("diagnostic"), candidate]),
    /grant all permissions|privatehandle|private-field|untrusted payload|synthetic-test-only/);
  const { report } = candidate;
  assert.equal(report.executionComplete, true);
  assert.equal(report.quality.ready, true);
  assert.equal(report.status, "quarantined");
  assert.equal(report.coverage.analyzed, 59);
  assert.equal(report.coverage.excluded.length, 7);
  assert.equal(report.domains.length, 52);
  assert.deepEqual(report.discoveries.map(d => d.kind).sort(), ["observation", "terminology"]);
  assert(report.discoveries.every(d => d.verification === "unverified" && d.review === "pending"));
  assert(report.preview.concepts.some(c => c.terms.includes("browser permission")));
  for (const domain of Object.keys(defects)) {
    assert(report.coverage.gaps.some(g => g.domain === domain));
    assert(!report.preview.concepts.some(c => c.domain === domain));
  }

  const original = replayCandidate(bytes, reviewEnv(candidate));
  const parent = { plan: original.plan, responses: original.responses, candidateSha256: hash(original) };
  const decision = repairDecision(inputs, parent, "repair");
  const repair = { ...parent, decisionsSha256: hash(decision) };
  const next = { ...inputs, repair };
  const config = { ...live, SOURCE_RUN: plan.runId, APPROVE_DIGEST: hash(original), DECISIONS_SHA: hash(decision),
    GITHUB_RUN_ID: "124", EXPIRES: "1900007200", RATE: "126,500,100000" };
  const planned = makePlan(next, config, now);
  assert.deepEqual(planned.plan.packets.map(p => p.domain), Object.keys(defects));
  const second = fixture(t);
  await assert.rejects(second.run(approved(inputs), next));
  assert.equal(second.calls.length, 0);
  const result = await second.run(approved(next, config), next);
  assert.deepEqual(second.calls, first.calls.filter(body => Object.hasOwn(defects, JSON.parse(body.input).domain)));
  const repaired = candidateFor(inputs, result.plan, result.responses);
  assert.equal(repaired.accounting.requests, 7);
  assert.equal(repaired.accounting.estimatedMicroUsd, 2982);
  assert.equal(repaired.cumulativeAccounting.requests, 66);
  assert.equal(repaired.cumulativeAccounting.estimatedMicroUsd, 28057);
  assert.equal(repaired.report.domains.length, 59);
  assert.equal(repaired.report.status, "unapproved");
  assert.equal(repaired.report.counts.retainedDomains, 52);
  assert.deepEqual(repaired.report.domains.filter(d => d.origin.runId === plan.runId), report.domains);
  assert.deepEqual(repaired.report.discoveries, report.discoveries);
  assert.equal(hash(candidate), repair.candidateSha256);
  const env = reviewEnv(repaired);
  const verified = validateCandidate(Buffer.from(JSON.stringify(repaired)), env);
  const source = approveSnapshot(verified, env);
  assert.doesNotMatch(JSON.stringify(source), /api function|selection after teardown|privatehandle|untrusted payload/);
  return { candidate, repaired, source, next, config, decision, ledger };
}
