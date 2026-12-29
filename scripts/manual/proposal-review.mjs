// Provider-free. Only trusted checkout files, the installed compiler and SDK
// runtime execute here. Candidate fields never supply paths or program text.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { curatedFixture } from "../knowledge/curated.mjs";
import { regularFile } from "../lib/package-path.mjs";
import { sha256Buffer } from "../lib/authoring-api-lib.mjs";
import { matchConcepts, serialize, verifyKnowledge } from "../lib/knowledge.mjs";
import { draftPacket } from "./draft-evidence.mjs";
import { isDraft } from "./draft-schema.mjs";
import { choices, envelope, hash } from "./proposal-contract.mjs";

const read = file => fs.readFileSync(regularFile(".", file), "utf8");
const git = (...args) => execFileSync("git", args, { encoding: "utf8", timeout: 30000 }).trimEnd();
const grammarPath = "scripts/knowledge/grammar.json";
const recipePath = id => "scripts/knowledge/recipes/" + id + ".ts";
const receiptDir = "scripts/knowledge/provenance";

// Offline legacy fixtures only. Compare against the current compiler and
// public SDK, without mutating or promoting historical guidance.
export function publicContext(env = {}) {
  const revision = git("rev-parse", "HEAD");
  verifyKnowledge(process.cwd());
  const bundle = curatedFixture(process.cwd());
  const api = JSON.parse(read("dist/authoring-api.json"));
  assert.equal(read(grammarPath), serialize(JSON.parse(read(grammarPath))));
  for (const { id, source } of bundle.recipes) assert(read(recipePath(id)) === source);
  if (isDraft(env)) return draftPacket(env.TOPIC, revision, bundle, api, read, read);
  const examples = [
    ["ex:minimal-plugin", "examples/fixtures/minimal-plugin.fixture.ts"],
    ["ex:overlay-patterns", "examples/13-overlay-patterns.ts"],
  ].map(([id, file]) => {
    const ex = api.examples.find(item => item.id === id);
    const source = read(file);
    assert(ex.path === file && ex.verification.passed && ex.verification.method === "typescript-typecheck");
    assert.equal(sha256Buffer(source), ex.sha256);
    return { id, sha256: ex.sha256, usedSymbolIds: ex.usedSymbolIds, source };
  });
  const ids = new Set(bundle.concepts.flatMap(c => c.symbolIds));
  const symbols = api.symbols.filter(s => ids.has(s.id)).map(({ id, kind, importKind }) => ({ id, kind, importKind }));
  const excerpts = ["entry", "memory", "barrier", "snapshot"].map(id => {
    const ref = bundle.sources.find(s => s.id === id);
    assert(["src/index.ts", "src/StoreDefault.ts", "src/StoreJson.ts"].includes(ref.path));
    assert(ref.selector.startsWith("line:"));
    const line = read(ref.path).split(/\r?\n/).find(l => l.trim().startsWith(ref.selector.slice(5)));
    assert(line && line.length < 200);
    return { id, line: line.trim() };
  });
  return { revision, bundle, symbols, examples, excerpts, options: choices(bundle, matchConcepts) };
}

export function validateProposal(request, proposal) {
  assert(!request.profile.kind && !proposal.profile?.kind, "Curated proposals only");
  assert.deepEqual(envelope(request, proposal.candidate, proposal.runId, proposal.usage), proposal);
  const { conceptId, term, ruleId, evidenceId, recipeId } = proposal.candidate;
  const { bundle } = JSON.parse(request.body.input);
  const rule = bundle.grammar.find(r => r.id === ruleId);
  assert(rule.evidence.includes(evidenceId) && bundle.sources.some(s => s.id === evidenceId));
  assert.equal(matchConcepts(bundle, term).length, 0, "Already matched");
  const grammar = JSON.parse(read(grammarPath));
  assert.equal(serialize(grammar), read(grammarPath));
  const concept = grammar.concepts.find(c => c.id === conceptId);
  assert(concept.ruleIds.includes(ruleId));
  concept[term.includes(" ") ? "phrases" : "aliases"].push(term);
  const changes = new Map([[grammarPath, serialize(grammar)]]);
  if (recipeId !== "unchanged") {
    assert(concept.recipeIds.includes(recipeId));
    const recipe = bundle.recipes.find(r => r.id === recipeId);
    assert(!/[\r\n\u2028\u2029]/.test(rule.text) && !recipe.source.includes(rule.text));
    changes.set(recipePath(recipe.id), "// " + rule.text + "\n" + recipe.source);
  }
  const proposalDigest = hash(proposal);
  const receipt = receiptDir + "/" + request.digest + ".json";
  assert(!fs.existsSync(receipt), "Already promoted");
  const provenance = {
    revision: request.revision, inputDigest: request.digest, proposalDigest,
    model: request.profile.model, runId: proposal.runId, ruleId, evidenceId,
  };
  changes.set(receipt, serialize(provenance));
  return { changes, provenance };
}
