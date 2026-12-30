// Offline only. Never creates an approval, dispatch, or publishable source.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { optionsFor } from "../lib/knowledge-behaviors.mjs";
import { requirements } from "../lib/knowledge-quality.mjs";
import { makePlan } from "./factory-plan.mjs";
import { repairDecision } from "./factory-repair.mjs";
import { candidateBytes } from "./factory-validate.mjs";
import { recoverHosted } from "./migration.mjs";
import { hash } from "./proposal-contract.mjs";
import { acceptanceDecision, generationInputs } from "./review.mjs";

function census(inputs, candidate) {
  const { report: { preview, quality, units, coverage, receipts, counts, rejected }, historical, changes } = candidate;
  const groups = {};
  for (const u of units) {
    const group = groups[u.kind] ??= { verified: 0, "review-only": 0, rejected: 0, reasons: {} };
    group[u.disposition]++;
    if (u.reason) group.reasons[u.reason.code] = (group.reasons[u.reason.code] ?? 0) + 1;
  }
  const domains = inputs.packets.map(p => {
    const { domain } = p;
    const local = units.filter(u => u.domain === domain);
    return { ...coverage.domains.find(d => d.domain === domain),
      receipts: receipts.filter(r => r.domain === domain),
      symbols: p.symbols.map(({ id }) => ({
        id, concepts: preview.concepts.filter(c => c.symbolIds.includes(id)).map(c => c.id),
        relatedFrom: preview.concepts.filter(c => c.relatedSymbolIds.includes(id)).map(c => c.id),
        assertions: local.filter(u => u.subject === id || u.target === id).map(u => u.id),
      })),
      rules: preview.grammar.filter(r => r.domain === domain).map(r => r.id),
      recipes: preview.recipes.filter(r => r.domain === domain).map(r => r.id),
      units: local.map(({ id, kind, disposition, reason, dependencies, corroborates }) =>
        ({ id, kind, disposition, reason, dependencies, corroborates })),
    };
  });
  const conditions = [...new Set(Object.values(requirements).flat())].sort().map(when => ({
    when, rules: preview.grammar.filter(r => r.when === when).map(r => r.id),
    questions: inputs.packets.flatMap(p => optionsFor(p)
      .filter(q => q.when === when && p.symbols.some(s => s.id === q.subject))
      .map(({ subject, evidence }) => ({ domain: p.domain, subject, evidence,
        declarations: p.evidence.filter(e => e.kind === "declaration" && e.symbolIds.includes(subject)).map(e => e.id) }))),
    attempts: units.filter(u => u.when === when).map(u => u.id),
  }));
  return { candidateSha256: hash(candidate), historical, changes, counts, quality, conditions, rejected, groups,
    coverage, passingTestCitations: preview.sources.filter(e => e.kind === "test").map(e => e.id), domains };
}

// Build the exact wire inputs through the production planner. The temporary
// clock and run slots never leave this function. Neither enters a request.
// A real dispatch must supply its own main SHA, expiry and run-bound approval.
export function followUp(inputs, candidate) {
  assert(candidate.kind === "hosted-recovery-v1");
  const { plan, responses } = candidate;
  const parent = { plan, responses, candidateSha256: hash(candidate) };
  const pending = repairDecision(inputs, parent);
  assert(pending.domains.length && !pending.blocked.length, "Unresolved SDK proof obligation");
  const decisionsSha256 = hash(repairDecision(inputs, parent, "repair"));
  const data = { ...inputs, repair: { ...parent, decisionsSha256 } };
  const env = { MODE: "live", GENERATION: "full", CLAIM_CONTRACT: "claim-v2", MIGRATION: "true",
    SOURCE_RUN: plan.runId, APPROVE_DIGEST: parent.candidateSha256, DECISIONS_SHA: decisionsSha256,
    MODEL: "gpt-6.2-sol", REASONING: "medium", RATE: "5000,10000,2000000",
    REVIEWED_REVISION: plan.revision, GITHUB_RUN_ID: "1", EXPIRES: "1000000001" };
  const preview = makePlan(data, env, 1000000000000);
  env.RATE = "5000,10000," + preview.plan.totals.boundMicroUsd;
  const { plan: bounded, requests } = makePlan(data, env, 1000000000000);
  const { profile: { expires, ...profile }, packets, totals, endpoint, inventorySha256 } = bounded;
  const draft = { version: "unapproved-residual-plan-v1", endpoint, inventorySha256,
    inputs: { mode: env.GENERATION, source_run: env.SOURCE_RUN, migration: true, debug: true,
      digest: env.APPROVE_DIGEST, model: env.MODEL, reasoning: env.REASONING, rate: env.RATE },
    requiredDecisionsSha256: decisionsSha256, profile, totals, packets, retainedAccounting: candidate.cumulativeAccounting };
  return { pending, draft, requests };
}

export function recoveryFiles(directory) {
  const inputs = generationInputs("full");
  const candidate = recoverHosted(directory, inputs);
  const { pending, draft, requests } = followUp(inputs, candidate);
  return {
    "candidate.json": candidate, "census.json": census(inputs, candidate),
    "pending.json": acceptanceDecision(candidate), "repair-pending.json": pending,
    "follow-up.json": draft, "requests.json": requests,
  };
}

if (import.meta.main) {
  try {
    const [action, directory, out, digest, ...extra] = process.argv.slice(2);
    assert(directory && out && !extra.length);
    const verify = action === "verify";
    assert(verify ? /^[a-f0-9]{64}$/.test(digest) : action === "derive" && digest === undefined);
    const files = recoveryFiles(directory);
    if (verify) {
      assert.equal(hash(files["candidate.json"]), digest, "Changed recovery seal");
      assert(fs.lstatSync(out).isDirectory());
    } else fs.mkdirSync(out, { mode: 0o700 });
    for (const [name, value] of Object.entries(files)) {
      const raw = Buffer.from(JSON.stringify(value));
      const file = path.join(out, name);
      assert(raw.length <= candidateBytes);
      if (verify) {
        const stat = fs.lstatSync(file);
        assert(stat.isFile() && stat.size === raw.length && fs.readFileSync(file).equals(raw), "Changed " + name);
      } else fs.writeFileSync(file, raw, { flag: "wx", mode: 0o600, flush: true });
    }
    const { counts, quality, coverage, passingTestCitations } = files["census.json"];
    console.log(JSON.stringify({ action, sha256: Object.fromEntries(Object.entries(files).map(([k, v]) => [k, hash(v)])),
      counts, gaps: quality.gaps, indexed: coverage.indexedDomains, passingTestCitations: passingTestCitations.length,
      planned: files["follow-up.json"].totals, authorized: false }));
  } catch (error) {
    // Avoid dumping untrusted payloads or a stack into logs.
    const safe = error.code === "ERR_ASSERTION" && /^[a-zA-Z0-9 .:/_-]{1,150}$/.test(error.message);
    console.error("Recovery rejected.", safe ? error.message : "Check archive, checkout, SDK build and output directory.");
    process.exitCode = 1;
  }
}
