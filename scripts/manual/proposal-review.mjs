// Provider-free. Only trusted checkout files, the installed compiler and SDK
// runtime execute here. Candidate fields never supply paths or program text.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { regularFile } from "../lib/package-path.mjs";
import { sha256Buffer } from "../lib/authoring-api-lib.mjs";
import { matchConcepts, serialize, verifyKnowledge } from "../lib/knowledge.mjs";
import { draftPacket } from "./draft-evidence.mjs";
import { isDraft } from "./draft-schema.mjs";
import { choices, envelope, hash, prepare } from "./proposal-contract.mjs";

const read = file => fs.readFileSync(regularFile(".", file), "utf8");
const git = (...args) => execFileSync("git", args, { encoding: "utf8", timeout: 30000 }).trimEnd();
const grammarPath = "scripts/knowledge/grammar.json";
const recipePath = id => "scripts/knowledge/recipes/" + id + ".ts";
const receiptDir = "scripts/knowledge/provenance";

function cleanRevision() {
  assert.equal(git("rev-parse", "--show-prefix"), "");
  assert.equal(git("status", "--porcelain", "--untracked-files=all"), "", "Clean checkout required");
  return git("rev-parse", "HEAD");
}

function tracked(file) {
  const bytes = read(file);
  assert(git("rev-parse", "HEAD:" + file) === git("hash-object", "--no-filters", file));
  return bytes;
}

export function publicContext(env = {}) {
  const revision = cleanRevision();
  verifyKnowledge(process.cwd());
  const bundle = JSON.parse(read("dist/knowledge.json"));
  const api = JSON.parse(read("dist/authoring-api.json"));
  tracked(grammarPath);
  for (const { id, source } of bundle.recipes) assert(tracked(recipePath(id)) === source);
  if (isDraft(env)) return draftPacket(env.TOPIC, revision, bundle, api, tracked, read);
  const examples = [
    ["ex:minimal-plugin", "examples/fixtures/minimal-plugin.fixture.ts"],
    ["ex:overlay-patterns", "examples/13-overlay-patterns.ts"],
  ].map(([id, file]) => {
    const ex = api.examples.find(item => item.id === id);
    const source = tracked(file);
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
    const line = tracked(ref.path).split(/\r?\n/).find(l => l.trim().startsWith(ref.selector.slice(5)));
    assert(line && line.length < 200);
    return { id, line: line.trim() };
  });
  return { revision, bundle, symbols, examples, excerpts, options: choices(bundle, matchConcepts) };
}

// Keep patch bytes independent of user diff drivers, colors and short hash lengths.
const diffArgs = ["diff", "--binary", "--full-index", "--no-color", "--no-ext-diff", "--no-textconv",
  "--no-renames", "--src-prefix=a/", "--dst-prefix=b/", "--unified=3", "--diff-algorithm=myers"];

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

export function review(env, proposal) {
  assert(!isDraft(env));
  const request = prepare(publicContext(env), env);
  assert(request.revision === env.REVIEWED_REVISION && request.digest === env.INPUT_DIGEST);
  const { changes, provenance } = validateProposal(request, proposal);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "sdk-proposal-"));
  try {
    // The accepted compiler resolves source relative to itself. Give it a
    // private checkout so the reviewed repository and dist remain untouched.
    git("checkout-index", "--all", "--prefix=" + temp + path.sep);
    fs.cpSync("dist", path.join(temp, "dist"), { recursive: true });
    fs.symlinkSync(fs.realpathSync("node_modules"), path.join(temp, "node_modules"), "dir");
    const scratch = (...args) => git("-C", temp, ...args);
    scratch("init", "--quiet");
    scratch("add", "--", "scripts/knowledge");
    fs.mkdirSync(path.join(temp, receiptDir), { recursive: true });
    for (const [file, bytes] of changes) fs.writeFileSync(path.join(temp, file), bytes);
    scratch("add", "--intent-to-add", "--", ...changes.keys());
    const patch = execFileSync("git", [...diffArgs, "--", ...changes.keys()], { cwd: temp, timeout: 30000 });
    assert(Buffer.byteLength(patch) <= 8192);
    const run = (...args) => execFileSync(process.execPath, args, { cwd: temp, timeout: 60000 });
    run("node_modules/typescript/bin/tsc", "--project", "scripts/knowledge/tsconfig.json");
    run("scripts/generate-knowledge.mjs");
    run("scripts/generate-knowledge.mjs", "--check");
    const actual = JSON.parse(fs.readFileSync(path.join(temp, "dist/knowledge.json")));
    assert.deepEqual(matchConcepts(actual, proposal.candidate.term).map(c => c.id), [proposal.candidate.conceptId]);
    return { patch, changes, report: { ...provenance, patchSha256: sha256Buffer(patch), status: "needs-review" } };
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

// Second approval is local and explicit. Never apply the downloaded patch.
export function promote(env, proposal, artifact, reportBytes) {
  assert(!isDraft(env) && proposal.status === "needs-review" && !proposal.profile?.kind, "Curated proposals only");
  assert.equal(env.MODE, "live");
  assert.equal(env.APPROVE_PROPOSAL, hash(proposal));
  assert.equal(env.REVIEWED_REVISION, cleanRevision());
  assert.equal(env.APPROVE_PATCH, sha256Buffer(artifact));
  const branch = "knowledge-update/" + env.REVIEWED_REVISION;
  assert.equal(git("rev-parse", "--abbrev-ref", "HEAD"), "HEAD", "Detach at origin/main first");
  assert.equal(git("rev-parse", "refs/remotes/origin/main"), env.REVIEWED_REVISION);
  assert.equal(git("branch", "--list", branch, "remotes/origin/" + branch, "--all"), "");
  const { patch, changes, report } = review(env, proposal);
  assert(artifact.equals(patch) && report.patchSha256 === env.APPROVE_PATCH);
  assert(reportBytes.equals(Buffer.from(JSON.stringify(report))));
  assert.equal(git("ls-remote", "--heads", "origin", "refs/heads/main", "refs/heads/" + branch),
    report.revision + "\trefs/heads/main", "Stale main or existing update");
  assert.equal(cleanRevision(), report.revision);
  const apply = (...args) => execFileSync("git", ["apply", "--index", ...args, "-"], { input: patch });
  apply("--check");
  git("switch", "--no-track", "-c", branch, report.revision);
  apply();
  assert(execFileSync("git", [...diffArgs, "--cached"], { timeout: 30000 }).equals(patch));
  assert.equal(git("diff", "--name-only"), "");
  assert.equal(git("ls-files", "--others", "--exclude-standard"), "");
  for (const [file, bytes] of changes) assert(read(file) === bytes);
  return branch;
}
