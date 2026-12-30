// Synthetic claim regressions use the built SDK. Optional historical cases
// read the maintainer's private, independently pinned hosted artifacts.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { accumulateClaims } from "../lib/knowledge-claims.mjs";
import { mockDomain } from "../lib/knowledge-domain.mjs";
import { inventory } from "../lib/knowledge-inventory.mjs";
import { fingerprint, verifyDependencies } from "../lib/knowledge-snapshot.mjs";
import { assertPreserved } from "../manual/factory-preservation.mjs";
import { receiptSet } from "../manual/factory-repair.mjs";

const facts = inventory();
const registration = "plugin-registration";
function proof(domain, generation = 0, edit = () => {}) {
  const p = facts.packets.find(packet => packet.domain === domain);
  const candidate = JSON.parse(JSON.stringify(mockDomain(p)));
  edit(candidate, p);
  return { domain, digest: p.digest, generation, candidate, receiptSha256: fingerprint([candidate, generation]) };
}
const compile = (...rows) => accumulateClaims(facts, rows);

test("omission, rejection and a later abstention cannot retract a paid proof", () => {
  const a = proof("storage"), b = proof(registration);
  const reference = compile(a, b).data;
  const omitted = proof("storage", 1, c => {
    c.rules.length = c.recipes.length = 0;
    c.abstentions = [{ reason: "ambiguous", symbolIds: c.concepts[0].symbolIds }];
    c.concepts = [];
  });
  const { candidate, ...bad } = proof("storage", 2);
  bad.quarantine = { phase: "schema", code: "invalid-candidate-json", path: "" };
  const conflict = proof("storage", 3, c => {
    c.rules[0].relation = "invariant";
    c.rules[1].evidence.pop();
    c.rules[2].outcome = "throws";
  });
  const result = compile(omitted, b, bad, a, conflict);
  assert.deepEqual(result.data, reference);
  assert(result.units.some(u => u.reason?.code === "superseded-abstention"));
  assert(result.units.some(u => u.receiptSha256 === bad.receiptSha256 && u.reason.code === bad.quarantine.code));
  for (const field of ["relation", "outcome", "evidence"])
    assert(result.units.some(u => u.receiptSha256 === conflict.receiptSha256 && u.reason?.field === field));
  assert.deepEqual(compile(bad).domains[0].quarantine, bad.quarantine);
  const empty = proof("storage", 4, c => {
    for (const v of Object.values(c)) if (Array.isArray(v)) v.length = 0;
  });
  const after = compile(a, b, empty);
  assert.deepEqual(after.data, reference);
  assert(after.units.some(u => u.receiptSha256 === empty.receiptSha256 &&
    u.disposition === "rejected" && u.reason.code === "silent-empty-response"));
});

test("receipt identity is idempotent, independent duplicates corroborate one rule and one workflow", () => {
  const a = proof("lifecycle");
  const b = proof("lifecycle", 1, c => {
    c.rules.push({ ...c.rules[0], id: "other" });
    c.recipes[0].steps[0].evidence.reverse();
  });
  const result = compile(a, b);
  assert.deepEqual(result, compile(b, a, b, a));
  assert.deepEqual(result.data, compile(a).data);
  const verified = kind => result.units.filter(u => u.kind === kind && u.disposition === "verified");
  assert.equal(verified("recipe").length, 2);
  assert.equal(verified("rule").length, 5);
  assert.equal(verified("rule").filter(u => u.corroborates).length, 3);
  assert.equal(new Set(verified("rule").map(u => u.projectedId)).size, 2);
  assert.throws(() => compile(a, { ...b, receiptSha256: a.receiptSha256 }), /Conflicting receipt/);
  assert.throws(() => compile({ ...a, digest: fingerprint("stale") }));
  const altered = structuredClone(facts.packets.find(p => p.domain === a.domain));
  altered.evidence[0].sha256 = fingerprint("changed");
  assert.throws(() => accumulateClaims({ packets: [altered] }, [a]), /Changed SDK packet/);
  assert.throws(() => accumulateClaims(facts, Array(1025).fill(a)), /receipt count/);
});

test("complete ordered steps may depend on other receipts but handles and missing citations cannot", () => {
  const pending = proof("storage", 0, c => { c.rules = []; });
  const rules = proof("storage", 1, c => { c.recipes = []; });
  const parent = proof(registration);
  assert.equal(compile(pending, rules).data.recipes.length, 1);
  const result = compile(pending, rules, parent);
  assert.equal(result.data.recipes.length, 2);
  assert.deepEqual(result, compile(parent, rules, pending));
  const broken = structuredClone(result.data);
  broken.grammar = broken.grammar.filter(r => r.when !== "json-mutation");
  assert.throws(() => verifyDependencies(result.domains, broken), /Unverified recipe dependency/);
  for (const edit of [
    c => c.recipes[0].steps.reverse(),
    c => c.recipes[0].steps.splice(1, 1),
    c => c.concepts[0].evidence.pop(),
    c => { c.concepts = []; },
  ]) {
    const partial = proof("storage", 2, edit);
    assert(compile(partial, rules, parent).quality.gaps.includes("persistentWrite"));
    assert.deepEqual(compile(pending, rules, parent, partial).data, result.data);
  }
  assert(result.data.concepts.find(c => c.symbolIds.includes("sym:.:StoreWithLifecycle"))
    .terms.includes("json successful write"));
});

test("a later edge cannot evict an older verified edge from a bounded SDK concept", () => {
  const domain = "ai-browser-sessions", subject = "sym:.:launchAIBrowserSession";
  const edges = generation => proof(domain, generation, (c, packet) => {
    const witness = packet.evidence.find(e => e.kind === "test" && e.symbolIds.length >= 7 && e.symbolIds.includes(subject));
    const declaration = packet.evidence.find(e => e.kind === "declaration" && e.symbolIds.includes(subject));
    const choices = witness.symbolIds.filter(id => id !== subject).sort();
    const targets = generation === 0 ? choices.slice(-4) : choices.slice(0, 1);
    c.concepts = [{ id: "local", terms: ["browser"], symbolIds: [subject],
      relatedSymbolIds: targets, evidence: [declaration.id, witness.id] }];
  });
  const prior = edges(0);
  const result = compile(edges(1), prior);
  assert.deepEqual(result.data, compile(prior).data);
  assert.equal(result.units.filter(u => u.reason?.code === "public-edge-limit").length, 1);
});

test("two eligible anchors for the same workflow publish once, including retained dependencies", () => {
  // Repacketize real SDK spans to exercise a future inventory in which both
  // the registry and storage packets can prove the same complete workflow.
  const packets = structuredClone(facts.packets);
  const registry = packets.find(p => p.domain === registration);
  const store = packets.find(p => p.domain === "storage");
  registry.evidence = [...new Map([...registry.evidence, ...store.evidence].map(e => [e.id, e])).values()];
  const { digest, ...body } = registry;
  registry.digest = fingerprint(body);
  const storage = proof("storage");
  const proposal = proof(registration, 1, c => {
    const anchor = c.concepts[0];
    anchor.relatedSymbolIds = storage.candidate.concepts[0].symbolIds;
    anchor.evidence.push(storage.candidate.concepts[0].evidence.at(-1));
    c.recipes.push({ ...storage.candidate.recipes[0], conceptId: anchor.id });
  });
  proposal.digest = registry.digest;
  proposal.receiptSha256 = fingerprint(proposal);
  const result = accumulateClaims({ packets }, [storage, proposal]);
  assert.equal(result.data.recipes.length, 2);
  const corroboration = result.units.find(u => u.kind === "recipe" && u.domain === registration);
  assert(corroboration.corroborates && !corroboration.projectedId);
  const retained = result.domains.filter(r => r.domain === "storage");
  const next = accumulateClaims({ packets }, [proposal], retained);
  assert(next.units.some(u => u.kind === "recipe" && u.retainedRecipe && !u.projectedId));
  assert.deepEqual(next.data, result.data);
});

const archive = process.env.FDO_KNOWLEDGE_ARCHIVE;
test("private hosted evidence preserves every prior record and exact storage witnesses", {
  skip: !archive && "set FDO_KNOWLEDGE_ARCHIVE to the private two-run archive",
}, () => {
  const candidates = [
    ["52688218070", "8f7b1ec3676ca81a36f703da471661e4627791b9fd4bb7762884c5a4f42b7893"],
    ["52689934551", "f8a08b35e42fdd74575d6798612c7d6fb6f4e69cd071902c1dc412caa590fef0"],
  ].map(([runId, digest]) => {
    const bytes = readFileSync(join(archive, runId, "candidate.json"));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), digest);
    return JSON.parse(bytes);
  });
  const [original, repair] = candidates;
  assert.deepEqual(repair.plan.repair.responses, original.responses);
  const { rows } = receiptSet(repair.plan, repair.responses);
  assert.equal(rows.length, 68);
  const recovered = compile(...rows);
  assert.deepEqual(recovered, compile(...rows.toReversed(), ...rows));
  for (const candidate of candidates) assertPreserved(candidate.report.preview, recovered.data);
  const storage = recovered.data.grammar.filter(r => r.domain === "storage");
  assert.equal(storage.length, 4);
  assert.equal(recovered.quality.workflows.find(w => w.workflow === "retry").recipeIds.length, 1);
  assert.equal(recovered.coverage.candidateRecords, 240);
  assert.equal(recovered.coverage.indexedDomains, 56);
  assert.equal(recovered.data.sources.length, 257);
  assert.deepEqual(recovered.quality.gaps, original.report.quality.gaps);
});
