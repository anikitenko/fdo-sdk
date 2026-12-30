// Keyless, offline, full-v4 migration. The trace is never a plan or a source.
// Recompute all dispositions and executable witnesses before comparing bytes.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sha256Buffer } from "../lib/authoring-api-lib.mjs";
import { evaluateClaims } from "../lib/knowledge-claims.mjs";
import { optionsFor } from "../lib/knowledge-behaviors.mjs";
import { binding, compileKnowledge, readSource, serialize } from "../lib/knowledge.mjs";
import { verifyBehavior } from "../lib/verify-knowledge-behavior.mjs";
import { verifySdkIdentity } from "../lib/verify-sdk-identity.mjs";
import { candidateBytes } from "./factory-validate.mjs";
import { acceptanceDecision, reportFor, reviewedSource } from "./review.mjs";
import { authenticate, luna52604458478 } from "./trace-auth.mjs";
import { hash } from "./proposal-contract.mjs";

const root = fs.realpathSync(fileURLToPath(new URL("../../", import.meta.url)));
const kind = "offline-requalification-v1";
const bytes = data => Buffer.from(JSON.stringify(data));
const digest = /^[a-f0-9]{64}$/;
const compiler = [
  "lib/knowledge-claims", "lib/knowledge-projection", "lib/knowledge-inventory", "lib/knowledge-snapshot",
  "lib/knowledge-behaviors", "lib/knowledge-domain", "lib/knowledge-labels", "lib/knowledge-quality",
  "lib/knowledge-witnesses", "lib/verify-knowledge-behavior", "lib/knowledge", "lib/verify-sdk-identity",
  "manual/factory-debug", "manual/factory-plan", "manual/factory-validate", "manual/factory-receipts",
  "manual/factory-repair", "manual/proposal-contract", "manual/proposal-transport",
  "manual/review", "manual/requalify", "manual/trace-auth",
];
const compilerHash = () => hash(compiler.map(name =>
  [name, sha256Buffer(fs.readFileSync(new URL("../" + name + ".mjs", import.meta.url)))]));

function residual({ quality, units }, packets) {
  const missing = new Set(quality.behaviors.flatMap(b => b.missing));
  const workflows = quality.workflows.filter(w => !w.recipeIds.length);
  return packets.flatMap(packet => {
    const { domain, digest } = packet;
    const local = units.filter(u => u.domain === domain);
    const questions = optionsFor(packet);
    const rules = questions.filter(q => missing.has(q.when) && packet.symbols.some(s => s.id === q.subject))
      .map(({ subject, when, evidence }) => ({ subject, when, evidence,
        attempts: local.filter(u => u.kind === "rule" && u.when === when).map(u => u.id) }));
    const recipes = workflows.filter(w => w.required.every(k => questions.some(q => q.when === k)))
      .map(w => ({ workflow: w.workflow, required: w.required,
        attempts: local.filter(u => u.kind === "recipe").map(u => u.id) }));
    return rules.length || recipes.length ? [{ domain, digest, rules, recipes }] : [];
  });
}

function census(units) {
  const counts = {};
  for (const { kind, disposition, reason } of units) {
    const row = counts[kind] ??= { verified: 0, "review-only": 0, rejected: 0, reasons: {} };
    row[disposition]++;
    if (reason) row.reasons[reason.code] = (row.reasons[reason.code] ?? 0) + 1;
  }
  return counts;
}

export function requalify(directory, pins = luna52604458478) {
  const capture = authenticate(directory, pins);
  const { origin, identities, inputs, discoveries, accounting, blockers, manifest } = capture;
  const { sourceSha256, contractSha256, packets } = inputs;
  const api = JSON.parse(fs.readFileSync(path.join(root, "dist/authoring-api.json")));
  binding(root, api);
  verifySdkIdentity(root, api);
  const { name, version, sdkApiVersion } = api.package;
  assert(version === pins.sdkVersion && sdkApiVersion === pins.sdkApiVersion, "Wrong SDK version");
  const evidence = { revision: origin.revision, name, version, sdkApiVersion, sourceSha256, contractSha256,
    inventorySha256: manifest.inventorySha256, previousSha256: manifest.previousSha256 };
  const { domains, units } = evaluateClaims(inputs, identities.map((r, i) => ({ ...r, candidate: discoveries[i] })));
  const excluded = [];
  for (const [i, row] of domains.entries()) {
    if (row.quarantine) excluded.push({ domain: row.domain, digest: row.digest, receiptSha256: identities[i].receiptSha256, origin });
    else row.origin = origin;
  }
  const requested = new Set(packets.map(p => p.domain));
  const report = reportFor(inputs, readSource(), domains, excluded, requested, identities.length, true, units);
  assert(report.executionComplete && report.mechanicallyValid);
  const tests = report.preview.sources.filter(e => e.kind === "test");
  if (tests.length) verifyBehavior(report.preview, sourceSha256);
  const derivation = { kind, compilerSha256: compilerHash(), ledgerSha256: capture.ledgerSha256,
    captureSha256: capture.captureSha256, historicalCandidateSha256: capture.candidateSha256 };
  const citations = new Map(packets.flatMap(p => p.evidence).map(({ excerpt, ...e }) => [e.id, e]));
  const referenced = [...new Set(units.flatMap(u => u.cited ?? u.evidence))].sort().map(id => citations.get(id));
  assert(referenced.every(Boolean));
  const grouped = discoveries.flatMap(c => c.concepts);
  const summary = { groups: grouped.length, proposedTargets: grouped.reduce((n, c) => n + c.relatedSymbolIds.length, 0),
    units: census(units), passingTestCitations: tests.map(e => e.id), residual: residual(report, packets),
    domains: report.coverage.domains.map(d => ({ ...d, units: census(units.filter(u => u.domain === d.domain)) })) };
  const artifact = { kind, derivation, origin, evidence, historical: { accounting, identities },
    blockers, reviewOnly: true, summary, referenced, report };
  assert(bytes(artifact).length <= candidateBytes);
  return artifact;
}

export function verifyDerived(directory, raw, expected, pins = luna52604458478) {
  assert(Buffer.isBuffer(raw) && raw.length <= candidateBytes && digest.test(expected) && sha256Buffer(raw) === expected);
  const artifact = requalify(directory, pins);
  assert(bytes(artifact).equals(raw), "Stale or altered derived candidate");
  return artifact;
}

// This creates reviewable source bytes only after explicit external decision
// and original successful-run attestations. It cannot write the checkout.
export function prepareDerived(directory, raw, decision, approval, pins = luna52604458478) {
  const artifact = verifyDerived(directory, raw, approval.candidateSha256, pins);
  assert(!artifact.blockers.length && artifact.derivation.historicalCandidateSha256 === pins.candidateSha256);
  // Offline verification cannot query Actions. A separate maintainer must
  // audit the runner record and explicitly attest to these exact facts.
  assert.deepEqual(approval, {
    candidateSha256: hash(artifact), decisionsSha256: hash(decision),
    successfulHostedRun: { ...artifact.origin, repository: "anikitenko/fdo-sdk",
      workflow: ".github/workflows/knowledge-propose.yml", event: "workflow_dispatch",
      branch: "main", attempt: 1, action: "live", status: "completed", conclusion: "success" },
  }, "Missing independent successful-run attestation");
  assert.deepEqual(decision, acceptanceDecision(artifact, true), "Incomplete or stale review");
  const source = reviewedSource(artifact, { APPROVE_DIGEST: approval.candidateSha256, DECISIONS_SHA: approval.decisionsSha256 },
    artifact.origin, artifact.evidence);
  assert.equal(JSON.parse(compileKnowledge(root, source)["knowledge.json"]).status, "generated");
  assert(Buffer.byteLength(serialize(source)) <= 8 * 1024 * 1024);
  return source;
}

function load(file) {
  const stat = fs.lstatSync(file);
  assert(stat.isFile() && stat.size <= candidateBytes);
  return fs.readFileSync(file);
}
function reviewed(file) {
  const raw = load(file), data = JSON.parse(raw);
  // Decision fields have no spaces inside strings other than controlled values.
  assert(raw.equals(bytes(data)) || raw.equals(Buffer.from(serialize(data))), "Noncanonical review file");
  return data;
}
function save(dir, file, data) {
  fs.writeFileSync(path.join(dir, file), data, { mode: 0o600, flag: "wx", flush: true });
}

function main([command, directory, target, expected, decisionFile, approvalFile, ...extra]) {
  assert(!extra.length && ["derive", "verify", "prepare"].includes(command));
  const pins = { ...luna52604458478, debugRecipientSha256: process.env.DEBUG_RECIPIENT_SHA256 };
  const out = path.join(fs.realpathSync(path.dirname(target)), path.basename(path.resolve(target)));
  assert(out !== root && !out.startsWith(root + path.sep));
  const input = fs.realpathSync(directory);
  assert(out !== input && !out.startsWith(input + path.sep));
  const raw = command === "derive" ? null : load(path.join(out, "candidate.json"));
  let artifact;
  if (command === "derive") {
    assert(!expected && !decisionFile && !approvalFile);
    artifact = requalify(directory, pins);
    fs.mkdirSync(out, { mode: 0o700 });
    save(out, "candidate.json", bytes(artifact));
    save(out, "pending.json", serialize(acceptanceDecision(artifact)));
    save(out, "census.json", serialize(artifact.summary));
  } else {
    const stat = fs.lstatSync(out);
    assert(stat.isDirectory() && fs.realpathSync(out) === out && stat.uid === process.getuid() && !(stat.mode & 0o077));
    if (command === "prepare") {
      const approval = reviewed(approvalFile);
      assert.equal(approval.candidateSha256, expected);
      const source = prepareDerived(directory, raw, reviewed(decisionFile), approval, pins);
      save(out, "reviewed-source.json", serialize(source));
      return console.log(JSON.stringify({ sourceSha256: sha256Buffer(serialize(source)) }));
    }
    assert(!decisionFile && !approvalFile);
    artifact = verifyDerived(directory, raw, expected, pins);
    assert(load(path.join(out, "pending.json")).equals(Buffer.from(serialize(acceptanceDecision(artifact)))));
    assert(load(path.join(out, "census.json")).equals(Buffer.from(serialize(artifact.summary))));
  }
  const { report, blockers, derivation } = artifact;
  console.log(JSON.stringify({ candidateSha256: hash(artifact), derivation, blockers, gaps: report.quality.gaps,
    units: artifact.summary.units, indexed: report.coverage.indexedDomains, actionable: report.coverage.actionableDomains,
    approved: 0, releaseReady: false, inferenceRequests: 0 }));
}

if (import.meta.main) {
  try { main(process.argv.slice(2)); }
  catch {
    console.error("Requalification blocked. Check capture, pins, current SDK, witness results, digest and explicit review.");
    process.exitCode = 1;
  }
}
