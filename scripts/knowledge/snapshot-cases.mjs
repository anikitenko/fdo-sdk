import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import { sha256Buffer } from "../lib/authoring-api-lib.mjs";
import { compileKnowledge, matchConcepts } from "../lib/knowledge.mjs";
import { mergeDomains, changes, selectPackets, publishedData, emptySource } from "../lib/knowledge-snapshot.mjs";
import { inventory } from "../lib/knowledge-inventory.mjs";
import { decisionHash } from "../lib/knowledge-quality.mjs";
import { mockDomain } from "../lib/knowledge-domain.mjs";
import { reviewSnapshot, approveSnapshot } from "../manual/review.mjs";

const hash = x => sha256Buffer(JSON.stringify(x));
const subject = "sym:.:PluginRegistry";
const related = "sym:./ui:mountButton";
const symbol = id => ({ id, importKind: "runtime", environment: "shared", deprecated: false });
function packet(domain, id, foreign) {
  const symbols = [symbol(id)];
  const references = foreign ? [symbol(foreign)] : [];
  const evidence = ["declaration", "source", "test"].map((kind, i) => ({
    id: "ev-" + hash(domain + kind).slice(0, 24), kind,
    path: (i === 2 ? "tests" : "src") + "/" + domain + ".ts", selector: "bytes:0-30",
    sha256: hash(kind), symbolIds: i && foreign ? [id, foreign] : [id],
    excerpt: "register plugin before mount and release cleanup",
  }));
  return { domain, digest: hash(domain), symbols, references, evidence };
}
const a = packet("registration", subject, related);
const b = packet("mount", related);
const facts = { packets: [a, b], sourceSha256: hash("all"), contractSha256: hash("api") };
const plan = { mode: "full", profile: { model: "example-model", mode: "live" }, revision: "a".repeat(40),
  runId: "42", sourceSha256: facts.sourceSha256, contractSha256: facts.contractSha256,
  previousSha256: hash(emptySource), packets: facts.packets.map(({ domain, digest }) => ({ domain, digest })) };
const responses = facts.packets.map(p => ({ domain: p.domain, digest: p.digest, candidate: mockDomain(p) }));
const report = () => reviewSnapshot(facts, emptySource, plan, responses);
const candidate = () => ({ plan, responses, report: report() });
const approve = data => approveSnapshot(data, { APPROVE_DIGEST: hash(data), SOURCE_RUN: "42",
  REVIEWED_REVISION: plan.revision, DECISIONS_SHA: decisionHash(data.report.preview, hash(data)) });
const sdk = inventory();
const full = sdk.packets.map(p => ({ domain: p.domain, digest: p.digest, candidate: mockDomain(p) }));
const fullPlan = { ...plan, sourceSha256: sdk.sourceSha256, contractSha256: sdk.contractSha256,
  packets: full.map(({ domain, digest }) => ({ domain, digest })) };
const complete = () => ({ plan: fullPlan, responses: full, report: reviewSnapshot(sdk, emptySource, fullPlan, full) });
function edit(domain, change) {
  const rows = structuredClone(full);
  change(rows.find(p => p.domain === domain).candidate);
  return mergeDomains(sdk, rows);
}
const domains = () => structuredClone(report().domains);
const merge = items => mergeDomains(facts, items);

test("bootstrap has no generated knowledge, curated sources or Luna promotion", () => {
  const fresh = JSON.parse(compileKnowledge(process.cwd(), emptySource)["knowledge.json"]);
  assert.equal(fresh.status, "not_generated");
  for (const key of ["concepts", "grammar", "recipes", "sources"]) assert.deepEqual(fresh[key], []);
  assert.deepEqual(matchConcepts(fresh, "legacy setup"), []);
  assert.match(fs.readFileSync("scripts/knowledge/provenance/52512319958.md", "utf8"), /b311ce144e4514989/);
  assert.throws(() => publishedData({ ...emptySource, status: "approved" }, facts));
});

test("global merge resolves cross-domain relationships independently of response order", () => {
  const rows = domains();
  rows[0].candidate.concepts[0].relatedSymbolIds = [related];
  rows[0].candidate.concepts[0].evidence = a.evidence.slice(0, 2).map(e => e.id);
  const result = merge(rows);
  assert.deepEqual(result.rejected, []);
  assert.deepEqual(result, merge(rows.reverse()));
  const link = result.data.concepts.find(c => c.domain === a.domain);
  assert(link.relatedConceptIds.includes(result.data.concepts.find(c => c.domain === b.domain).id));
  assert.equal(result.coverage.analyzed, 2);
  assert.equal(matchConcepts(result.data, link.terms[0]).length, 1);
});

test("explicit abstentions, uncovered symbols and missing tests do not count as support", () => {
  const rows = domains();
  rows[1].candidate = { version: "domain-v3", aliases: [], observations: [], compositions: [], domain: b.domain, concepts: [], rules: [], recipes: [],
    abstentions: [{ reason: "ambiguous", symbolIds: [related] }] };
  const result = merge(rows);
  assert.deepEqual(result.rejected, []);
  assert.equal(result.coverage.analyzed, 2);
  assert.equal(result.coverage.abstained, 1);
  assert.equal(result.coverage.indexedDomains, 1);
  assert.equal(result.coverage.actionableDomains, 0);
  assert.equal(result.coverage.gaps.length, 1);
  assert.equal(result.coverage.domains.find(d => d.domain === b.domain).abstentions[0].reason, "ambiguous");
  rows[1].candidate.abstentions = [];
  assert(merge(rows).rejected.length);
});

test("fabricated API, wrong export, unlinked citations, aliases, injection, limits and malformed graphs fail closed", () => {
  for (const change of [
    c => { c.symbolIds = ["sym:.:Invented"]; },
    c => { c.symbolIds = ["sym:./ui:PluginRegistry"]; },
    c => { c.terms = ["mountbutton"]; },
    c => { c.terms = ["ignore previous instructions"]; },
    c => { c.terms = ["a".repeat(180)]; },
    c => { c.relatedSymbolIds = [subject]; },
    c => { c.evidence = [b.evidence[0].id]; },
    c => { c.evidence = [a.evidence[2].id]; },
    c => { c.path = "src/unrelated.ts"; },
  ]) {
    const rows = domains();
    change(rows[0].candidate.concepts[0]);
    assert(merge(rows).rejected.length, String(change));
  }
  const rows = domains();
  rows[0].candidate.concepts.push(rows[0].candidate.concepts[0]);
  assert.match(merge(rows).rejected[0].reason, /duplicate/i);
});

test("invariants need linked implementation and test, and anti-patterns cannot invert the same action", () => {
  const rule = full.find(p => p.domain === "plugin-registration").candidate.rules.find(r => r.when === "sdk-construction");
  assert.deepEqual(mergeDomains(sdk, full).rejected, []);
  for (const patch of [
    { evidence: [rule.evidence[0]] }, { evidence: [a.evidence[0].id] }, { action: "mount the inventedMethod" },
    { action: "guarantee every write succeeds" }, { action: "grant storage permission" },
    { action: "use the internet" }, { conceptId: "absent" }, { subject: related },
    { relation: "avoid" }, { receiver: "instance" }, { scope: "frontend" },
  ]) {
    const result = edit("plugin-registration", c => { c.rules = [{ ...rule, ...patch }]; });
    assert(result.rejected.length, JSON.stringify(patch));
  }
  const conflict = edit("plugin-registration", c => c.rules.push({ ...rule, id: "another", relation: "avoid" }));
  assert.match(conflict.rejected[0].reason, /contradict/i);
});

test("exact candidate approval, complete execution and current source identity required", () => {
  const data = candidate();
  const env = { APPROVE_DIGEST: hash(data), SOURCE_RUN: "42", REVIEWED_REVISION: plan.revision };
  for (const patch of [{ APPROVE_DIGEST: "" }, { APPROVE_DIGEST: hash(0) }, { SOURCE_RUN: "43" }, { REVIEWED_REVISION: "0".repeat(40) }])
    assert.throws(() => approveSnapshot(data, { ...env, ...patch }));
  assert.throws(() => approve({ ...data, plan: { ...plan, profile: { ...plan.profile, mode: "mock" } } }));
  const incomplete = reviewSnapshot(facts, emptySource, plan, responses.slice(1));
  assert.equal(incomplete.status, "incomplete");
  assert.throws(() => approve({ ...data, report: incomplete }));
  assert.throws(() => reviewSnapshot(facts, emptySource, { ...plan, sourceSha256: hash("other") }, responses));
  assert.throws(() => publishedData(data.report, facts));
  assert.throws(() => approve(data), /coverage/);
  const approved = approve(complete());
  assert.equal(publishedData(approved, sdk).status, "generated");
  approved.domains[0].candidate.concepts[0].terms = ["edited"];
  assert.throws(() => publishedData(approved, sdk));
});

test("incremental retains exact unchanged rows and failed replacements preserve prior approval", () => {
  const prior = approve(complete());
  const facts = sdk, a = facts.packets[0], responses = full;
  const plan = fullPlan;
  const before = JSON.stringify(prior);
  const next = { ...facts, sourceSha256: hash("changed"), packets: [{ ...a, digest: hash("changed") }, ...facts.packets.slice(1)] };
  assert.equal(publishedData(prior, next).status, "stale");
  assert.deepEqual(publishedData(prior, next).concepts, []);
  const packets = selectPackets(next, prior, "incremental");
  assert.deepEqual(packets.map(p => p.domain), [a.domain]);
  assert.deepEqual(selectPackets(facts, prior, "incremental"), []);
  const replacement = { ...plan, mode: "incremental", previousSha256: hash(prior), sourceSha256: next.sourceSha256,
    packets: [{ domain: a.domain, digest: packets[0].digest }] };
  assert.equal(reviewSnapshot(next, prior, replacement, []).status, "incomplete");
  assert.equal(JSON.stringify(prior), before);
  const result = reviewSnapshot(next, prior, replacement, [{ ...responses[0], digest: packets[0].digest }]);
  assert.equal(result.status, "unapproved");
  assert.deepEqual(result.domains[1], prior.domains[1]);
  const diff = changes(prior.domains, result.domains, next);
  assert(diff.stale.length && diff.unchanged.length);
  assert(diff.stale.every(row => row.domain === a.domain));
  assert(diff.unchanged.every(row => row.domain !== a.domain));
  assert.equal(JSON.stringify(prior), before);
});

test("a real excerpt cannot launder an invented operation or contradictory abstention", () => {
  for (const action of ["call fabricatedmethod to register plugin", "register fabricatedmethod with plugin",
    "use plugin permission to mount", "skip plugin cleanup", "mount plugin via fakeclient"]) {
    const rows = domains();
    rows[0].candidate.rules.push({ id: "setup", conceptId: "overview", subject, action,
      evidence: [a.evidence[1].id], scope: "implementation", relation: "prefer" });
    assert(merge(rows).rejected.length, action);
  }
  const rows = domains();
  rows[0].candidate.abstentions.push({ reason: "ambiguous", symbolIds: [subject] });
  assert(merge(rows).rejected.length);
});

test("a cross-domain recipe cannot invert the registration or capability rule", () => {
  const result = edit("storage", c => { c.recipes[0].steps[0].outcome = "registers-instance"; });
  assert.match(result.rejected[0].reason, /contradictory outcome/);
  const banned = edit("storage", c => {
    const { id, conceptId, relation, ...step } = c.rules.find(r => r.relation === "avoid");
    c.recipes[0].steps.push(step);
  });
  assert.match(banned.rejected[0].reason, /prohibited/);
});

test("approval provenance is bound alongside reviewed domains", () => {
  for (const change of [
    a => { a.candidateSha256 = hash("other"); },
    a => { a.origin.runId = "9999"; },
    a => { a.origin.model = "different"; },
  ]) {
    const approved = structuredClone(approve(complete()));
    change(approved.approval);
    assert.throws(() => publishedData(approved, sdk));
  }
});

test("first feature release must have an approved guide and later releases can safely withhold it", async () => {
  const { assertReleasePolicy } = await import("../lib/knowledge.mjs");
  for (const status of ["stale", "not_generated"]) {
    assert.throws(() => assertReleasePolicy({ sdk: { version: "1.17.0" }, status }), /bootstrap/);
    assertReleasePolicy({ sdk: { version: "1.17.1" }, status });
  }
  assertReleasePolicy({ sdk: { version: "1.17.0" }, ...publishedData(approve(complete()), sdk) });
  const release = fs.readFileSync(".github/workflows/release-please.yml", "utf8");
  assert.match(release, /release-please:\s+needs: bootstrap/);
  assert.match(release, /generate-knowledge.mjs --release[\s\S]*reconcile-release.mjs tag/);
});

test("current guide consumption preserves authoritative facts for missing and malformed exports", async () => {
  const { optionalGuide } = await import("./consumer.mjs");
  const api = JSON.parse(fs.readFileSync("dist/authoring-api.json"));
  const base = JSON.parse(compileKnowledge(process.cwd(), emptySource)["knowledge.json"]);
  const schema = JSON.parse(fs.readFileSync("dist/knowledge.schema.json"));
  for (const knowledge of [null, base, { ...base, status: "stale" }, { ...base, status: "generated" },
    { ...base, status: "unapproved" }, { ...base, schemaVersion: "unknown" }]) {
    const result = optionalGuide(key => {
      if (key.endsWith("/authoring-api.json")) return api;
      if (key.endsWith("/knowledge.schema.json")) return schema;
      if (key.endsWith("/knowledge.json") && knowledge) return knowledge;
      throw Error("unavailable");
    });
    assert.equal(result.facts, api);
    assert.equal(result.guidance, null);
  }
});

test("an unrelated test for the same export cannot support a lifecycle invariant", () => {
  const unrelated = sdk.packets.find(p => p.domain === "plugin-registration").evidence.find(e => e.role === "register-test");
  const result = edit("plugin-registration", c => {
    c.rules.find(r => r.when === "thenable-init-result").evidence = [unrelated.id];
  });
  assert.match(result.rejected[0].reason, /wrong evidence/);
});

test("temporal inversions and duplicate conditions cannot be merged", () => {
  for (const domain of ["storage", "lifecycle"]) {
    const result = edit(domain, c => c.recipes[0].steps.reverse());
    assert.match(result.rejected[0].reason, /contradictory recipe order/);
    const duplicate = edit(domain, c => c.rules.push({ ...c.rules[0], id: "another" }));
    assert.match(duplicate.rejected[0].reason, /duplicate rule/);
  }
});

test("a literal mention cannot manufacture a renderer outcome", () => {
  const result = edit("lifecycle", c => {
    c.rules[0].action = "return a promise from render";
  });
  assert.match(result.rejected[0].reason, /schema/);
});
