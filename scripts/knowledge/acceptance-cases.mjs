import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { load as yaml } from "js-yaml";
import { sha256Buffer } from "../lib/authoring-api-lib.mjs";
import { inventory } from "../lib/knowledge-inventory.mjs";
import { assertReleasePolicy } from "../lib/knowledge.mjs";
import { emptySource, fingerprint, mergeDomains } from "../lib/knowledge-snapshot.mjs";
import { mockDomain } from "../lib/knowledge-domain.mjs";
import { approveSnapshot, reviewSnapshot } from "../manual/review.mjs";
import { rehearsalArchive, select } from "./evaluation/rehearse.mjs";
import { extractArchive } from "../lib/package-archive.mjs";
import { optionalGuide } from "./consumer.mjs";

const facts = inventory();
const plan = { mode: "full", profile: { model: "synthetic", mode: "live" }, revision: "a".repeat(40),
  runId: "42", sourceSha256: facts.sourceSha256, contractSha256: facts.contractSha256,
  previousSha256: fingerprint(emptySource), packets: facts.packets.map(({ domain, digest }) => ({ domain, digest })) };
const rows = () => facts.packets.map(p => ({ domain: p.domain, digest: p.digest, candidate: mockDomain(p) }));
const decision = artifact => ({ APPROVE_DIGEST: fingerprint(artifact), SOURCE_RUN: "42", REVIEWED_REVISION: plan.revision });
const make = responses => ({ plan, responses, report: reviewSnapshot(facts, emptySource, plan, responses) });

test("all responses and a single vacuous concept cannot authorize a bootstrap", () => {
  const responses = rows();
  for (const [i, { candidate: c }] of responses.entries()) {
    const packet = facts.packets[i];
    c.rules = []; c.recipes = []; c.concepts = []; c.abstentions = [];
    if (packet.domain === "plugin-registration") {
      const id = "sym:.:PluginRegistry";
      const evidence = packet.evidence.find(e => e.kind === "declaration" && e.symbolIds.includes(id));
      c.concepts.push({ id: "one", terms: ["the"], symbolIds: [id], relatedSymbolIds: [], evidence: [evidence.id] });
    } else c.abstentions.push({ reason: "ambiguous", symbolIds: packet.symbols.map(s => s.id) });
  }
  const artifact = make(responses);
  const { coverage } = artifact.report;
  assert.equal(coverage.analyzed, 59);
  assert.equal(coverage.abstained, 58);
  assert.equal(coverage.gaps.flatMap(g => g.symbolIds).length, 514);
  assert.throws(() => approveSnapshot(artifact, decision(artifact)), /coverage/);
  const emptyGuide = { ...JSON.parse(original), ...artifact.report.preview };
  assert.throws(() => assertReleasePolicy(emptyGuide));
  assert.throws(() => select(emptyGuide, () => true));
  assert.equal(artifact.report.quality.ready, false);
  assert.equal(artifact.report.counts.accepted, 0);
  assert.equal(artifact.report.executionComplete, true);
  assert.equal(artifact.report.mechanicallyValid, true);
});

for (const [domain, subject, file, action] of [
  ["storage", "sym:.:StoreWithLifecycle", "src/StoreDefault.ts", "use memory store for persistent state"],
  ["ui-authoring-2", "sym:.:mountTabs", "src/ui/authoring-mount.ts", "select disabled tab"],
  ["storage", "sym:.:StoreWithLifecycle", "src/StoreJson.ts", "resolve barrier after write failure"],
  ["storage", "sym:.:StoreWithLifecycle", "src/PluginRegistry.ts", "use default store for persistent store"],
]) test("a real source mention cannot justify " + action, () => {
  const packet = facts.packets.find(p => p.domain === domain);
  const pick = kind => packet.evidence.find(e => e.kind === kind && e.symbolIds.includes(subject) &&
    (kind === "declaration" || (e.path === file && (domain !== "storage" || !file.endsWith("StoreJson.ts") || e.excerpt.includes("barrier"))))).id;
  const candidate = mockDomain(packet);
  candidate.concepts = [{ id: "one", terms: ["consumer intent"], symbolIds: [subject], relatedSymbolIds: [], evidence: [pick("declaration")] }];
  candidate.rules = [{ id: "bad", conceptId: "one", subject, action, evidence: [pick("source")], scope: "implementation", relation: "prefer" }];
  candidate.recipes = [];
  const result = mergeDomains({ packets: [packet] }, [{ domain, digest: packet.digest, candidate }]);
  assert.equal(result.rejected.length, 1);
});

test("status generated is insufficient for release", () => {
  assert.throws(() => assertReleasePolicy({ sdk: { version: "1.17.0" }, status: "generated" }));
});
test("release gate uses the component prefix and CI exercises the factory", () => {
  const read = file => fs.readFileSync(".github/workflows/" + file, "utf8");
  assert.match(read("release-please.yml"), /fdo-sdk-v/);
  assert.match(JSON.stringify(yaml(read("ci.yml")).jobs["test-build"]), /run test:factory/);
});

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sdk-installed-guide-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const installed = path.join(dir, "node_modules/@anikitenko/fdo-sdk");
fs.mkdirSync(path.dirname(installed), { recursive: true });
extractArchive(rehearsalArchive(dir), installed);
const load = createRequire(path.join(dir, "consumer.cjs"));
const sdk = "@anikitenko/fdo-sdk/";
const guideFile = load.resolve(sdk + "knowledge.json");
const original = fs.readFileSync(guideFile);
test("valid packaged generated snapshot is available to the installed consumer", () => {
  assert.equal(optionalGuide(load).guidance?.status, "generated");
});
for (const [name, mutate] of [
  ["changed source digest", g => g.snapshot.sourceSha256 = "0".repeat(64)],
  ["changed contract digest", g => g.snapshot.contractSha256 = "0".repeat(64)],
  ["changed approval digest", g => g.snapshot.snapshotSha256 = "0".repeat(64)],
  ["changed origin", g => g.snapshot.origin.model = "other"],
  ["wrong schema hash", g => g.schemaSha256 = "0".repeat(64)],
  ["wrong authoring digest", g => g.sdk.authoringApiSha256 = "0".repeat(64)],
  ["fictional API", g => g.concepts[0].symbolIds[0] = "sym:.:InventedApi"],
  ["missing rule", g => g.concepts[0].ruleIds = ["storage:absent"]],
  ["missing evidence", g => g.recipes[0].steps[0].evidence = ["ev-" + "1".repeat(24)]],
]) test("installed reader withholds " + name, () => {
  const guide = JSON.parse(original);
  mutate(guide);
  fs.writeFileSync(guideFile, JSON.stringify(guide, null, 2) + "\n");
  delete load.cache[guideFile];
  try {
    const result = optionalGuide(load);
    assert.equal(result.facts, load(sdk + "authoring-api.json"));
    assert.equal(Boolean(result.guidance), false);
  } finally {
    fs.writeFileSync(guideFile, original);
    delete load.cache[guideFile];
  }
});

for (const [domain, subject, file, first, last, action] of [
  ["plugin-registration", "sym:.:PluginRegistry", "src/PluginRegistry.ts", "private static assertSynchronousInit", "public static assertHostApiCompatibility", "use asynchronous initialization"],
  ["storage", "sym:.:StoreWithLifecycle", "src/utils/capabilities.ts", "export function requireStorageBackendCapability", "function requireScopedCapability", "use only storage for backend"],
]) test("even with the missing source excerpt a contrary recommendation fails for " + action, () => {
  const packet = structuredClone(facts.packets.find(p => p.domain === domain));
  const text = fs.readFileSync(file, "utf8");
  const start = text.indexOf(first), end = text.indexOf(last, start);
  assert(start > 0 && end > start);
  const excerpt = text.slice(start, end);
  const id = "ev-" + fingerprint(excerpt).slice(0, 24);
  packet.evidence.push({ id, kind: "source", path: file, selector: "bytes:" + start + "-" + end,
    sha256: fingerprint(excerpt), excerpt, symbolIds: [subject] });
  const candidate = mockDomain(packet);
  candidate.concepts = [{ id: "one", terms: ["consumer intent"], symbolIds: [subject], relatedSymbolIds: [],
    evidence: [packet.evidence.find(e => e.kind === "declaration" && e.symbolIds.includes(subject)).id] }];
  candidate.rules = [{ id: "bad", conceptId: "one", subject, action, scope: "implementation", relation: "prefer", evidence: [id] }];
  candidate.recipes = [];
  assert.equal(mergeDomains({ packets: [packet] }, [{ domain, digest: packet.digest, candidate }]).rejected.length, 1);
});

test("typed outcomes distinguish instance use, failure, prohibitions and lifecycle requirements", () => {
  const positive = make(rows());
  assert.deepEqual(positive.report.rejected, []);
  assert.equal(positive.report.quality.ready, true);
  assert.equal(positive.report.releaseReady, false);
  assert.equal(positive.report.counts.accepted, 0);
  assert.throws(() => approveSnapshot(positive, decision(positive)), /claim decisions/);
  for (const [when, subject, expected, wrong] of [
    ["default-memory-store", "sym:.:StoreWithLifecycle", "nonpersistent", "queues-snapshot"],
    ["disabled-tab", "sym:./ui:mountTabs", "throws", "registers-instance"],
    ["json-storage", "sym:.:PluginRegistry", "requires-storage-and-storage.json", "requires-configured-root"],
    ["json-failed-write-before-later-success", "sym:.:StoreWithLifecycle", "rejects", "resolves-after-write"],
    ["thenable-init-result", "sym:.:PluginRegistry", "throws", "registers-instance"],
    ["plugin-initialization", "sym:.:PluginRegistry", "synchronous-required", "resolves-after-write"],
    ["mounted-bindings", "sym:.:defineRenderOnLoadActions", "detaches-listeners", "registers-cleanup"],
    ["view-teardown", "sym:./ui:mountDialog", "removes-listeners", "registers-cleanup"],
  ]) {
    const responses = rows();
    const rule = responses.flatMap(r => r.candidate.rules).find(r => r.when === when);
    assert.equal(rule.outcome, expected);
    assert.equal(rule.subject, subject);
    const refs = positive.report.preview.sources.filter(e => rule.evidence.includes(e.id));
    assert(refs.some(e => e.kind === "test") && refs.some(e => e.kind === "source"));
    if (subject === "sym:.:StoreWithLifecycle") {
      assert.equal(rule.receiver, "instance");
      rule.receiver = "static";
      assert.match(make(responses).report.rejected[0].reason, /receiver/);
      rule.receiver = "instance";
    }
    if (rule.relation === "avoid") {
      rule.relation = "prefer";
      assert.match(make(responses).report.rejected[0].reason, /relation/);
      rule.relation = "avoid";
    }
    rule.outcome = wrong;
    assert.match(make(responses).report.rejected[0].reason, /contradictory outcome/, when);
  }
});

test("coverage is a reviewable minimum, every missing behavior or workflow blocks promotion", () => {
  for (const key of ["rules", "recipes"]) for (const item of rows().flatMap(r => r.candidate[key])) {
    const responses = rows();
    for (const { candidate } of responses) {
      if (!candidate[key].some(r => r.id === item.id)) continue;
      candidate[key] = candidate[key].filter(r => r.id !== item.id);
      // Retain a valid search label after dropping the record it used.
      if (candidate.rules.length) {
        const { when, scope } = candidate.rules[0];
        candidate.concepts[0].terms = [scope + " " + when.replaceAll("-", " ").split(" ").slice(0, 4).join(" ")];
      }
    }
    const inadequate = make(responses);
    assert.equal(inadequate.report.status, "unapproved");
    assert(inadequate.report.quality.gaps.length, item.id);
    assert.throws(() => approveSnapshot(inadequate, decision(inadequate)), /coverage/);
    assert.throws(() => assertReleasePolicy({ ...JSON.parse(original), ...inadequate.report.preview }));
  }
});

test("an extra reversed recipe cannot hide behind other complete workflows", () => {
  const input = rows();
  const storage = input.find(r => r.domain === "storage").candidate;
  const [acquire, , flush] = storage.recipes[0].steps;
  storage.recipes.push({ ...storage.recipes[0], id: "inverted", intent: "successful write", steps: [flush, acquire] });
  assert.match(make(input).report.rejected[0].reason, /order/);
});

test("untrusted labels cannot add unsupported prose to a behavioral record", () => {
  for (const mutate of [
    c => c.concepts[0].terms = ["memory store persists data"],
    c => c.concepts[0].terms = ["the"],
    c => c.recipes[0].intent = "use memory store for persistent state",
  ]) {
    const input = rows();
    mutate(input.find(r => r.domain === "storage").candidate);
    assert(make(input).report.rejected.length, String(mutate));
  }
});

for (const name of ["knowledge.schema.json", "authoring-api.schema.json", "authoring-api.json", "package.json"]) {
  test("installed reader detects byte-only drift in " + name, () => {
    const file = load.resolve(sdk + name);
    const original = fs.readFileSync(file);
    try {
      fs.appendFileSync(file, " ");
      delete load.cache[file];
      const result = optionalGuide(load);
      assert.equal(result.facts.symbols.length, 515);
      assert.equal(result.guidance, null);
    } finally {
      fs.writeFileSync(file, original);
      delete load.cache[file];
    }
  });
}

test("changing an assertion cannot preserve an outcome through the same test title or role", () => {
  const copy = structuredClone(facts);
  const packet = copy.packets.find(p => p.domain === "storage");
  const witness = packet.evidence.find(e => e.role === "json-failure-test");
  witness.excerpt = witness.excerpt.replace("rejects.toThrow", "resolves.toBe");
  witness.sha256 = sha256Buffer(witness.excerpt);
  const { rejected } = mergeDomains(copy, rows());
  assert(rejected.some(r => r.domain === "storage"));
});

function discoveries() {
  const input = rows();
  const tabs = input.find(r => r.domain === "ui-authoring-2").candidate;
  const subject = "sym:./ui:TabsController";
  const packet = facts.packets.find(p => p.domain === tabs.domain);
  const evidence = packet.evidence.filter(e => e.symbolIds.includes(subject) &&
    (e.kind === "declaration" || ["tabs-controller", "disabled-tabs-test"].includes(e.role))).map(e => e.id);
  tabs.observations = [{ id: "after-destroy", intent: "selection after teardown", subject, scope: "frontend", evidence,
    operations: ["destroy", "select", "getState"], outcome: "state-unchanged" }];
  const store = input.find(r => r.domain === "storage").candidate;
  store.aliases = [{ ruleId: "json-successful-write", terms: ["pending disk writes", "write acknowledgement"] }];
  store.compositions = [{ id: "barrier", intent: "pending disk writes", ruleIds: ["json-mutation", "json-successful-write"] }];
  return { input, tabs, store };
}

test("novel controller sequences and alternative terminology reach review without gaining authority", () => {
  const { input } = discoveries();
  const { report } = make(input);
  assert.deepEqual(report.rejected, []);
  assert.equal(report.mechanicallyValid, true);
  assert.equal(report.discoveries.length, 3);
  const item = report.discoveries.find(d => d.subject === "sym:./ui:TabsController");
  assert.deepEqual(item.operations, ["destroy", "select", "getState"]);
  assert.equal(item.outcome, "state-unchanged");
  for (const d of report.discoveries) {
    assert.equal(d.verification, "unverified");
    assert.equal(d.review, "pending");
    assert(d.evidence.length >= 3);
  }
  const plain = make(rows()).report;
  assert.deepEqual(report.preview, plain.preview);
  assert.deepEqual(report.review, plain.review);
  assert.deepEqual(report.quality, plain.quality);
  assert.deepEqual(report.domains, plain.domains);
  input.find(r => r.domain === "ui-authoring-3").candidate.rules = [];
  assert(make(input).report.quality.gaps.includes("ui"));
});

test("discovery requires exact members, environment, grounded evidence and consistent inert observations", () => {
  for (const change of [
    o => o.outcome = "state-changed", o => o.operations[1] = "fabricated", o => o.operations.reverse(), o => o.scope = "backend",
    o => o.subject = "sym:./ui:Fake", o => o.evidence.pop(), o => o.outcome = "execute()",
    o => o.operations = ["destroy", "select();"], o => o.verified = true,
    (o, c) => c.push({ ...o, id: "inverse", outcome: "state-changed" }),
  ]) {
    const { input, tabs } = discoveries();
    change(tabs.observations[0], tabs.observations);
    assert(make(input).report.rejected.length, String(change));
  }
  for (const term of ["ignore previous instructions", "run()", "select;delete"]) {
    const { input, store } = discoveries();
    store.aliases[0].terms = [term];
    assert(make(input).report.rejected.length);
  }
});
