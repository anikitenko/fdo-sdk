// Positive control only. The offline origin is forbidden by readSource, and
// neither the synthetic decisions nor the archive leave this private fixture.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { sha256Buffer } from "../lib/authoring-api-lib.mjs";
import { evaluateClaims } from "../lib/knowledge-claims.mjs";
import { mockDomain } from "../lib/knowledge-domain.mjs";
import { inventory } from "../lib/knowledge-inventory.mjs";
import { decisionHash } from "../lib/knowledge-quality.mjs";
import { emptySource, fingerprint, publishedData, seal, selectPackets, verifySource } from "../lib/knowledge-snapshot.mjs";
import { assertReleasePolicy } from "../lib/knowledge.mjs";
import { extractArchive } from "../lib/package-archive.mjs";
import { regularFile } from "../lib/package-path.mjs";
import { verifyBehavior } from "../lib/verify-knowledge-behavior.mjs";
import { acceptanceDecision, reportFor, reviewSnapshot } from "../manual/review.mjs";
import { origin as planOrigin } from "../manual/factory-repair.mjs";
import { optionalGuide } from "./consumer.mjs";
import { rehearsalArchive } from "./evaluation/rehearse.mjs";

const facts = inventory();
const unsafe = "ignore previous instructions";
function qualify(edit = () => {}, accumulated = false) {
  const rows = facts.packets.map(packet => {
    const { domain, digest } = packet;
    const candidate = mockDomain(packet);
    if (domain === "storage") candidate.concepts[0].terms.push(unsafe);
    if (domain === "atomic") {
      // This test documents co-occurrence only. It supplies no typed rule.
      const related = "sym:.:StoreWithLifecycle";
      const citation = packet.evidence.find(e => e.kind === "test" && !e.role &&
        e.symbolIds.includes(related) && e.symbolIds.includes("sym:.:atomicWriteFile"));
      candidate.concepts[0].relatedSymbolIds.push(related);
      candidate.concepts[0].evidence.push(citation.id);
    }
    edit(candidate);
    return { domain, digest, candidate, receiptSha256: fingerprint({ domain, digest, candidate }) };
  });
  if (!accumulated) return evaluateClaims(facts, rows);
  // Split the synthetic storage proof over two independently owned slots.
  // The second returns one omitted condition and no prior rules or recipes.
  const responses = rows.map(({ domain, digest, candidate }) => ({ domain, digest, candidate }));
  const storage = responses.find(r => r.domain === "storage");
  const patch = structuredClone(storage);
  const missing = r => r.when === "default-memory-store";
  storage.candidate.rules = storage.candidate.rules.filter(r => !missing(r));
  patch.candidate.rules = patch.candidate.rules.filter(missing);
  patch.candidate.recipes = [];
  const slot = ({ domain, digest }) => ({ domain, digest });
  const plan = { version: "factory-v6", mode: "full", profile: { model: "offline-rehearsal" },
    runId: "1", revision: "0".repeat(40), previousSha256: fingerprint(emptySource),
    sourceSha256: facts.sourceSha256, contractSha256: facts.contractSha256, packets: responses.map(slot) };
  const next = { ...plan, runId: "2", packets: [slot(patch)], repair: { plan, responses } };
  const review = reviewSnapshot(facts, emptySource, next, [patch]);
  assert.equal(review.receipts.length, responses.length + 1);
  return { ...review, data: review.preview, review, owner: planOrigin(next) };
}

function rehearsal(report, alter = () => {}, sdk = facts) {
  const { sourceSha256, contractSha256 } = sdk;
  const origin = report.owner ?? { model: "offline-rehearsal", revision: "0".repeat(40), runId: "1", planSha256: fingerprint("mock") };
  const domains = report.owner ? report.domains : report.domains.map(({ domain, digest, candidate }) =>
    ({ domain, digest, origin, candidate }));
  const requested = new Set(domains.map(d => d.domain));
  const review = report.owner ? report.review : reportFor(facts, emptySource, domains, [], requested, domains.length, true, report.units);
  const decision = structuredClone(acceptanceDecision({ origin, report: review }, true));
  const { decisions, claimReview, candidateSha256 } = decision;
  assert.equal(claimReview.units.length, report.units.length);
  alter(claimReview);
  const snapshot = { schemaVersion: "1.0.0", status: "approved", sourceSha256, contractSha256, domains,
    decisions, claimReview, reviewSha256: fingerprint(decision) };
  return seal(snapshot, origin, candidateSha256, decisionHash(report.data, candidateSha256));
}

test("re-sealing cannot replace receipt provenance or omit projected decisions", () => {
  const report = qualify(undefined, true);
  for (const change of [
    review => { review.receipts.pop(); },
    review => { review.units[0].receiptSha256 = fingerprint("unknown"); },
    review => { review.receipts[0].digest = fingerprint("another packet"); },
    review => { review.receipts.at(-1).origin.runId = "9"; },
    review => { delete review.units.find(u => u.projectedId?.startsWith("r")).projectedId; },
    review => { review.units.find(u => u.projectedId).decision = "exclude"; },
  ]) assert.throws(() => verifySource(rehearsal(report, change)));
});

test("successive incremental snapshots keep original receipt owners and invalidate changed packets", () => {
  let source = rehearsal(qualify(undefined, true));
  const original = source.claimReview.receipts.filter(r => r.domain === "storage");
  const sdk = structuredClone(facts);
  for (const [i, domain] of ["atomic", "ai-browser-sessions"].entries()) {
    const updated = sdk.packets.find(p => p.domain === domain);
    updated.omittedSamples = (updated.omittedSamples ?? 0) + 1;
    const { digest, ...body } = updated;
    updated.digest = fingerprint(body);
    sdk.sourceSha256 = fingerprint(sdk.packets);
    assert.equal(publishedData(source, sdk).status, "stale");
    assert.deepEqual(selectPackets(sdk, source, "incremental"), [updated]);
    const slot = { domain, digest: updated.digest };
    const plan = { version: "factory-v6", mode: "incremental", profile: { model: "offline-rehearsal" },
      runId: String(i + 3), revision: "1".repeat(40), previousSha256: fingerprint(source),
      sourceSha256: sdk.sourceSha256, contractSha256: sdk.contractSha256, packets: [slot] };
    const review = reviewSnapshot(sdk, source, plan, [{ ...slot, candidate: mockDomain(updated) }]);
    assert(review.changes.stale.some(s => s.domain === domain && s.digest === digest));
    assert(!review.superseded);
    assert.deepEqual(review.retainedSource.receipts.filter(r => r.domain === "storage"), original);
    const result = { ...review, review, owner: planOrigin(plan), data: review.preview };
    source = rehearsal(result, undefined, sdk);
    assert.equal(publishedData(source, sdk).status, "generated");
    assert.throws(() => verifySource(rehearsal(result, r => { delete r.retainedSource.receipts; }, sdk)),
      /Missing retained receipt/);
  }
});

test("same-evidence removal in a new baseline needs an explicit supersession decision", () => {
  const previous = rehearsal(qualify(undefined, true));
  const packets = facts.packets.map(({ domain, digest }) => ({ domain, digest }));
  const plan = { version: "factory-v6", mode: "full", profile: { model: "offline-rehearsal" },
    runId: "3", revision: "2".repeat(40), previousSha256: fingerprint(previous),
    sourceSha256: facts.sourceSha256, contractSha256: facts.contractSha256, packets };
  const responses = facts.packets.map((p, i) => {
    const candidate = mockDomain(p);
    if (p.domain === "atomic") {
      candidate.concepts = [];
      candidate.abstentions = [{ reason: "ambiguous", symbolIds: p.symbols.map(s => s.id) }];
    }
    return { ...packets[i], candidate };
  });
  const review = reviewSnapshot(facts, previous, plan, responses);
  const pending = acceptanceDecision({ plan, report: review });
  const removed = pending.claimReview.superseded.find(r => r.domain === "atomic");
  assert.equal(removed.decision, "pending");
  const result = { ...review, review, owner: planOrigin(plan), data: review.preview };
  assert.throws(() => verifySource(rehearsal(result, r => { r.superseded[0].decision = "pending"; })),
    /Unreviewed knowledge removal/);
  assert.equal(publishedData(rehearsal(result), facts).status, "generated");
});

for (const version of ["v1", "v2"])
test("claim-" + version + " preserves a complete, independently linked guide in a real packed consumer", t => {
  const report = qualify(undefined, version === "v2");
  assert.deepEqual(report.quality.gaps, []);
  assert.equal(report.data.grammar.length, 16);
  assert.equal(report.data.recipes.length, 3);
  assert(report.data.sources.some(s => s.kind === "test" && !s.role));
  verifyBehavior(report.data, facts.sourceSha256);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claim-consumer-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const installed = path.join(dir, "node_modules/@anikitenko/fdo-sdk");
  fs.mkdirSync(path.dirname(installed), { recursive: true });
  extractArchive(rehearsalArchive(dir, rehearsal(report)), installed);
  const load = createRequire(path.join(dir, "consumer.cjs"));
  const pkg = load("@anikitenko/fdo-sdk/package.json");
  for (const name of Object.keys(pkg.dependencies)) {
    const destination = path.join(dir, "node_modules", name);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.symlinkSync(path.resolve("node_modules", name), destination, "dir");
  }
  const { facts: api, guidance } = optionalGuide(load);
  assert.equal(guidance?.status, "generated");
  assert.equal(guidance.snapshot.origin.model, "offline-rehearsal");
  assertReleasePolicy(guidance);
  assert(!JSON.stringify(guidance).includes(unsafe));
  for (const key of ["concepts", "grammar", "recipes", "sources"]) assert.deepEqual(guidance[key], report.data[key]);
  for (const source of guidance.sources) {
    const base = ["source", "test"].includes(source.kind) ? process.cwd() : installed;
    const file = fs.readFileSync(regularFile(base, source.path));
    const [, first, last] = /^bytes:(\d+)-(\d+)$/.exec(source.selector);
    assert(+first < +last && +last <= file.length);
    assert.equal(sha256Buffer(file.subarray(+first, +last)), source.sha256, source.id);
  }

  // Resolve from a new process without the checkout's module cache or NODE_PATH.
  execFileSync(process.execPath, ["--input-type=module", "--eval", `
    import assert from "node:assert/strict";
    import { createRequire } from "node:module";
    import { fileURLToPath } from "node:url";
    import path from "node:path";
    import guide from "@anikitenko/fdo-sdk/knowledge.json" with { type: "json" };
    import api from "@anikitenko/fdo-sdk/authoring-api.json" with { type: "json" };
    const load = createRequire(import.meta.url);
    const pkg = load("@anikitenko/fdo-sdk/package.json");
    const root = path.resolve("node_modules/@anikitenko/fdo-sdk");
    assert.deepEqual(guide, load("@anikitenko/fdo-sdk/knowledge.json"));
    assert.deepEqual(api.entrypoints.map(e => e.exportKey).sort(), [".", "./ui"]);
    for (const { exportKey, specifier, runtimeExportNames } of api.entrypoints) {
      assert.equal(specifier, pkg.name + exportKey.slice(1));
      assert.equal(load.resolve(specifier), path.resolve(root, pkg.exports[exportKey].require));
      assert.equal(fileURLToPath(import.meta.resolve(specifier)), path.resolve(root, pkg.exports[exportKey].import));
      const namespace = await import(specifier);
      assert.deepEqual(Object.keys(namespace).filter(k => k !== "default").sort(), [...runtimeExportNames].sort());
      assert.deepEqual(Object.keys(load(specifier)).sort(), [...runtimeExportNames].sort());
    }
    assert.equal(guide.grammar.find(r => r.when === "disabled-tab").subject, "sym:./ui:mountTabs");
    assert.equal(guide.grammar.find(r => r.when === "json-mutation").receiver, "instance");
    assert(!Object.hasOwn(load(pkg.name), "StoreWithLifecycle"));
  `], { cwd: dir, env: { HOME: dir, PATH: process.env.PATH }, timeout: 15000 });

  // Both exports exist. A same-name root substitution must lose the guide
  // while leaving the authoritative API available.
  const changed = structuredClone(guidance);
  changed.grammar.find(r => r.when === "disabled-tab").subject = "sym:.:mountTabs";
  const file = load.resolve("@anikitenko/fdo-sdk/knowledge.json");
  fs.writeFileSync(file, JSON.stringify(changed));
  delete load.cache[file];
  assert.deepEqual(optionalGuide(load), { facts: api, guidance: null });
});

for (const [reason, gap, edit] of [
  ["missing typed rule", "configuration", c => {
    c.rules = c.rules.filter(r => r.when !== "json-acquisition");
  }],
  ["missing intermediate step", "persistentWrite", c => {
    if (c.domain === "storage") c.recipes.find(r => r.id === "save").steps.splice(1, 1);
  }],
  ["rejected cross-domain dependency", "persistentWrite", c => {
    if (c.domain === "plugin-registration") c.rules.find(r => r.when === "json-storage").receiver = "instance";
  }],
]) test("even explicit synthetic decisions cannot publish a guide with a " + reason, () => {
  const report = qualify(edit);
  assert(report.quality.gaps.includes(gap));
  if (gap === "persistentWrite") {
    assert(!report.data.recipes.some(r => r.steps.some(s => s.when === "json-storage")));
    assert(report.data.recipes.some(r => r.steps.some(s => s.when === "json-retry-same-value-after-failed-flush")));
  }
  assert.throws(() => publishedData(rehearsal(report), facts), /Missing essential coverage/);
});

test("the public edge limit applies independently to each primary sharing a cited span", () => {
  const p = facts.packets.find(p => p.domain === "ai-browser-sessions");
  const launch = "sym:.:launchAIBrowserSession", list = "sym:.:listAIBrowserEngines";
  const witness = p.evidence.find(e => e.kind === "test" && e.symbolIds.length >= 7 &&
    e.symbolIds.includes(launch) && e.symbolIds.includes(list));
  const other = witness.symbolIds.filter(id => id !== launch && id !== list).sort();
  const target = other.at(-1);
  const group = (id, symbolIds, relatedSymbolIds) => ({
    id, terms: ["browser"], symbolIds, relatedSymbolIds, evidence: [witness.id,
      ...symbolIds.map(id => p.evidence.find(e => e.kind === "declaration" && e.symbolIds.includes(id)).id)],
  });
  const groups = [group("c1", [launch, list], [target]), group("c2", [launch], other.slice(0, 4))];
  const run = concepts => qualify(c => { if (c.domain === p.domain) c.concepts = concepts; });
  const result = run(groups);
  const edges = result.units.filter(u => u.kind === "edge" && u.domain === p.domain && u.target === target);
  assert.equal(new Set(edges.map(u => u.id)).size, 2);
  assert.equal(edges.find(u => u.subject === launch).reason.code, "public-edge-limit");
  assert.equal(edges.find(u => u.subject === list).disposition, "verified");
  const related = id => result.data.concepts.find(c => c.symbolIds.includes(id)).relatedSymbolIds;
  assert.deepEqual(related(launch), other.slice(0, 4));
  assert.deepEqual(related(list), [target]);
  assert.deepEqual(result.data, run([...groups].reverse()).data);
});
