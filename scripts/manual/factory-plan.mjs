// This path is also loaded on a fresh runner without dependencies or SDK code.
import assert from "node:assert/strict";
import { debugBinding } from "./factory-debug.mjs";
import { claimInstructions, domainInstructions, domainSchema } from "../lib/knowledge-domain.mjs";
import { accumulationContract, contract } from "../lib/knowledge-claims.mjs";
import { domainCandidateBytes, receiptEntry, verifyReceipts } from "./factory-receipts.mjs";
import { collectionContext, repairDecision, verifyMigrationPlan } from "./factory-repair.mjs";
import { residualInstructions } from "./factory-residual.mjs";
import { cost, endpoint, hash, limits, meter, responseBody } from "./proposal-contract.mjs";

const bounds = Object.freeze({
  ...limits, requestBytes: 57344, candidateBytes: domainCandidateBytes,
  inputTokens: 65536, outputTokens: 4096, ceilingMicroUsd: 1000000,
  maxRequests: 128, runMs: 3600000, runCeilingMicroUsd: 25000000,
});
const framingTokens = 8192;

// Standard, global endpoint, short context. Recheck before approval at
// https://developers.openai.com/api/docs/pricing. Units are nanoUSD/token.
// Charge every input token at the maximum write rate, even on a cache hit.
const standard = {
  "gpt-6-luna":    { input: 100, cached: 10, write30m: 125, write12h: 250, output: 500 },
  "gpt-6.1-terra": { input: 1000, cached: 50, write30m: 1250, write12h: 2500, output: 5000 },
  "gpt-6.2-sol":   { input: 2000, cached: 100, write30m: 2500, write12h: 5000, output: 10000 },
};

function configureReasoning(profile, effort, targeted) {
  assert(Object.hasOwn(standard, profile.model), "Unreviewed model");
  const rates = standard[profile.model];
  assert(profile.inputNanoUsd === rates.write12h && profile.outputNanoUsd === rates.output, "Unreviewed rates");
  assert(["low", "medium", "high"].includes(effort) ||
    (effort === "none" && profile.model === "gpt-6-luna"), "Missing or unsupported reasoning effort");
  profile.reasoning = effort;
  profile.standardNanoUsd = { ...rates };
  profile.limits = { ...bounds, ...(effort !== "none" && { timeoutMs: 120000, outputTokens: 8192 }),
    ...(targeted && { runMs: 720000 }) };
}

function pricing({ MODE, MODEL, RATE, EXPIRES }, now) {
  if (MODE === "mock") {
    assert(!MODEL && !RATE && !EXPIRES);
    return { mode: MODE, model: "offline", limits: bounds, inputNanoUsd: 0, outputNanoUsd: 0,
      maxMicroUsd: 0, expires: null };
  }
  assert.equal(MODE, "live");
  assert.match(MODEL, /^[a-z0-9][a-z0-9._-]{1,95}$/);
  assert(!MODEL.startsWith("offline") && !/(^|[-_.])(auto|default|latest)([-_.]|$)/.test(MODEL));
  assert.match(RATE, /^[1-9]\d{0,5},[1-9]\d{0,5},[1-9]\d{0,7}$/);
  const [inputNanoUsd, outputNanoUsd, maxMicroUsd] = RATE.split(",").map(Number);
  assert(maxMicroUsd <= bounds.runCeilingMicroUsd);
  assert.match(EXPIRES, /^\d{10}$/);
  const expires = Number(EXPIRES);
  assert(expires * 1000 > now && expires * 1000 <= now + 86400000);
  return { mode: MODE, model: MODEL, limits: bounds, inputNanoUsd, outputNanoUsd, maxMicroUsd, expires };
}

export function makePlan(inputs, env, now = Date.now(), depth = 0) {
  return buildPlan(inputs, env, now, depth, debugBinding(env));
}

function buildPlan(inputs, env, now, depth, debug) {
  if (debug !== undefined) assert(debug === "private-local" || /^[a-f0-9]{64}$/.test(debug));
  assert(depth <= 4, "Checkpoint chain too deep");
  const { REVIEWED_REVISION: revision, GITHUB_RUN_ID: runId, GENERATION: mode } = env;
  assert.match(revision, /^[a-f0-9]{40}$/);
  assert.match(runId, /^[1-9]\d{0,19}$/);
  const diagnostic = mode === "diagnostic";
  assert([undefined, contract, accumulationContract].includes(env.CLAIM_CONTRACT), "Unknown claim contract");
  const claims = !diagnostic && !!env.CLAIM_CONTRACT;
  const accumulating = claims && env.CLAIM_CONTRACT === accumulationContract;
  const version = accumulating ? "factory-v6" : claims ? "factory-v5" : "factory-v4";
  const { repair } = inputs;
  assert([undefined, "", "false", "true"].includes(env.MIGRATION));
  assert.equal(env.MIGRATION === "true", !!repair?.plan.migration, "Missing or unexpected migration authorization");
  assert(!repair || (!inputs.checkpoint && !diagnostic));
  for (const parent of [inputs.checkpoint, repair])
    if (parent) assert(parent.plan.version === version, "Cannot change collection contract within a run");
  assert(repair || !env.DECISIONS_SHA, "Unexpected repair decision");
  assert(diagnostic || mode === "full" || mode === "incremental");
  const { sourceSha256, contractSha256, previousSha256 } = inputs;
  const profile = pricing(env, now);
  if (accumulating && profile.mode === "live")
    configureReasoning(profile, env.REASONING, !!(repair || inputs.checkpoint?.plan.packets.some(p => p.target)));
  else assert(!env.REASONING || env.REASONING === "none");
  let packets = inputs.packets;
  if (diagnostic) {
    assert(profile.mode === "live" && !inputs.checkpoint && !env.SOURCE_RUN && !env.APPROVE_DIGEST && !env.DECISIONS_SHA);
    assert(!env.FACTORY_ACTION || ["preflight", "live"].includes(env.FACTORY_ACTION));
    packets = packets.filter(p => p.domain === env.DIAGNOSTIC_DOMAIN);
    assert(packets.length === 1, "Expected one canonical diagnostic domain");
    profile.limits = { ...bounds, maxRequests: 1, runMs: 60000 };
  } else assert(!env.DIAGNOSTIC_DOMAIN);
  for (const id of [sourceSha256, contractSha256, previousSha256]) assert.match(id, /^[a-f0-9]{64}$/);
  assert(packets.length > 0, "No affected domains. Skip generation or select full for removals.");
  assert(packets.length <= profile.limits.maxRequests);
  assert.equal(new Set(packets.map(p => p.domain)).size, packets.length);
  const resume = inputs.checkpoint ? auditCheckpoint(inputs, env, profile, depth) : null;
  let targets;
  if (repair) {
    const { candidateSha256, plan, responses, decisionsSha256 } = repair;
    assert.deepEqual(repair, { candidateSha256, plan, responses, decisionsSha256 });
    assert.match(candidateSha256, /^[a-f0-9]{64}$/);
    assert(profile.mode === "live" && plan.profile.mode === "live" && (accumulating || profile.model === plan.profile.model));
    assert(plan.mode === mode && (plan.migration || plan.revision === revision) && plan.runId === env.SOURCE_RUN);
    assert(candidateSha256 === env.APPROVE_DIGEST && decisionsSha256 === env.DECISIONS_SHA);
    if (plan.migration) {
      assert(accumulating && Array.isArray(responses) && !responses.length);
      verifyMigrationPlan(inputs, plan);
    } else {
      assert(responses.length === plan.packets.length && plan.totals.requests > 0);
      replayPlan(inputs, plan, responses, depth + 1);
      verifyReceipts(collectionContext(inputs, plan), responses, plan, requestProfile);
    }
    assertNewRun(plan, runId);
    const selection = repairDecision(inputs, repair, "repair");
    assert(selection.domains.length && hash(selection) === decisionsSha256, "Missing exact repair decision");
    packets = packets.filter(p => selection.domains.some(d => d.domain === p.domain));
    assert.equal(packets.length, selection.domains.length);
    if (accumulating) targets = selection.domains;
  } else if (resume) {
    packets = packets.filter(p => resume.plan.packets.some(d => d.domain === p.domain));
    if (accumulating && resume.plan.packets.some(p => p.target)) targets = resume.plan.packets.map(p => p.target);
  } else assert(!env.SOURCE_RUN && !env.APPROVE_DIGEST, "Missing approved checkpoint");
  const offset = resume ? resume.reused + resume.blocked.length : 0;
  const totals = { requests: packets.length - offset, inputTokens: 0, outputTokens: 0, boundMicroUsd: 0 };
  const requests = [];
  const manifest = packets.map((packet, index) => {
    const { domain, digest } = packet;
    assert.match(digest, /^[a-f0-9]{64}$/);
    if (claims) {
      const { digest: expected, ...content } = packet;
      assert(hash(content) === expected, "Stale SDK packet");
    }
    const target = targets?.find(t => t.domain === domain);
    assert(!targets || target);
    const instructions = target ? residualInstructions(packet, target) : claims ? claimInstructions : domainInstructions;
    const body = responseBody(profile, packet, instructions, "sdk_domain_v3", domainSchema(packet));
    if (profile.reasoning) body.reasoning.effort = profile.reasoning;
    const bytes = Buffer.byteLength(JSON.stringify(body));
    assert(bytes <= bounds.requestBytes, "Domain request exceeds byte limit");
    const inputTokens = bytes + framingTokens;
    const outputTokens = profile.limits.outputTokens;
    const requestSha256 = hash(body);
    const previous = index < offset ? resume.plan.packets[index] : null;
    if (previous) assert(previous.requestSha256 === requestSha256, "Stale checkpoint request");
    const boundMicroUsd = previous?.boundMicroUsd ?? cost(profile, { input_tokens: inputTokens, output_tokens: outputTokens });
    assert(boundMicroUsd <= bounds.ceilingMicroUsd, "Domain exceeds cost limit");
    if (index >= offset) {
      totals.inputTokens += inputTokens;
      totals.outputTokens += outputTokens;
      totals.boundMicroUsd += boundMicroUsd;
    }
    requests.push({ domain, digest, body });
    const disposition = index >= offset ? "request" : index < resume.reused ? (inputs.checkpoint.responses[index].quarantine ? "quarantined" : "reused") : "blocked";
    if (resume && accumulating) assert.equal(resume.plan.packets[index].requestSha256, requestSha256);
    return { domain, digest, disposition, requestSha256, bytes, inputTokens, outputTokens, boundMicroUsd,
      ...(target && { target }), ...(accumulating && { model: profile.model, reasoning: body.reasoning.effort,
        inputNanoUsd: profile.inputNanoUsd, outputNanoUsd: profile.outputNanoUsd }) };
  });
  assert(totals.boundMicroUsd <= profile.maxMicroUsd, "Run exceeds approved ceiling");
  const plan = { version, revision, runId, mode, profile, endpoint, ...(debug && { debug }),
    sourceSha256, contractSha256, previousSha256, packets: manifest, totals, resume,
    inventorySha256: hash([inputs.packets, inputs.retained]), ...(repair && { repair }) };
  assert(Buffer.byteLength(JSON.stringify(plan)) <= maxCheckpointBytes - packets.length * (bounds.candidateBytes + 1024),
    "Insufficient checkpoint capacity");
  return { plan, requests };
}

// Use the tighter domain estimate for both online metering and offline replay.
export function requestProfile(plan, index) {
  if (plan.resume && index < plan.resume.reused) return requestProfile(plan.resume.plan, index);
  const { profile } = plan;
  const { boundMicroUsd, inputTokens } = plan.packets[index];
  return { ...profile, boundMicroUsd, limits: { ...profile.limits, inputTokens } };
}

export const maxCheckpointBytes = 5 * 1024 * 1024;

function assertNewRun(plan, runId) {
  for (let p = plan; p; p = p.resume?.plan ?? p.repair?.plan ?? p.migration?.plan) assert(p.runId !== runId);
}

export function account(plan, entries) {
  const live = plan.profile.mode === "live";
  const start = plan.resume?.reused ?? 0;
  const attempted = live ? plan.packets.slice(start, start + entries.length) : [];
  const sum = (rows, key) => rows.reduce((n, row) => n + (row[key] ?? 0), 0);
  const usage = entries.flatMap(e => e.usage ? [e.usage] : []);
  const uncertain = attempted.filter((_, i) => entries[i].estimatedMicroUsd === null);
  const reservedMicroUsd = sum(attempted, "boundMicroUsd");
  return {
    attempts: attempted.length, reported: usage.length, unknownCost: uncertain.length,
    inputTokens: sum(usage, "input_tokens"), outputTokens: sum(usage, "output_tokens"),
    estimatedMicroUsd: sum(entries, "estimatedMicroUsd"),
    reservedMicroUsd, reservedInputTokens: sum(attempted, "inputTokens"),
    reservedOutputTokens: sum(attempted, "outputTokens"),
    uncertainMicroUsd: sum(uncertain, "boundMicroUsd"),
    unattemptedMicroUsd: plan.totals.boundMicroUsd - reservedMicroUsd,
  };
}

export function ledgerFor(plan, entries, status, failure) {
  const { runId, revision, sourceSha256, contractSha256, mode, profile, totals, packets } = plan;
  const offset = (plan.resume?.reused ?? 0) + entries.length;
  return { runId, revision, digest: hash(plan), sourceSha256, contractSha256, mode, model: profile.model,
    status, planned: totals, entries, pending: packets.slice(offset).map(p => p.domain),
    accounting: account(plan, entries), ...(failure ? { failure } : {}) };
}

// No response payloads are duplicated in a continuation plan. Reconstruct its
// exact checkpoint from the immutable report and the shared response prefix.
export function replayPlan(inputs, plan, responses, depth = 0) {
  const { profile, revision, runId, mode, resume, repair } = plan;
  const live = profile.mode === "live";
  const env = { REVIEWED_REVISION: revision, GITHUB_RUN_ID: runId, GENERATION: mode, MODE: profile.mode };
  if (plan.version === "factory-v6") Object.assign(env, { CLAIM_CONTRACT: accumulationContract, REASONING: profile.reasoning });
  else if (plan.version === "factory-v5") env.CLAIM_CONTRACT = contract;
  else assert.equal(plan.version, "factory-v4");
  if (live) Object.assign(env, { MODEL: profile.model, EXPIRES: String(profile.expires),
    RATE: [profile.inputNanoUsd, profile.outputNanoUsd, profile.maxMicroUsd].join(",") });
  if (repair) Object.assign(env, { SOURCE_RUN: repair.plan.runId, APPROVE_DIGEST: repair.candidateSha256,
    DECISIONS_SHA: repair.decisionsSha256, ...(repair.plan.migration && { MIGRATION: "true" }) });
  let checkpoint;
  if (resume) {
    assert(!resume.blocked.length);
    env.SOURCE_RUN = resume.plan.runId;
    env.APPROVE_DIGEST = resume.checkpointSha256;
    checkpoint = { version: "checkpoint-v1", plan: resume.plan, ledger: resume.ledger,
      responses: responses.slice(0, resume.reused) };
  }
  // Spending deadlines do not expire offline replay.
  const rebuilt = buildPlan({ ...inputs, checkpoint, repair }, env, live ? profile.expires * 1000 - 1 : 0, depth, plan.debug);
  assert.deepEqual(rebuilt.plan, plan);
  return rebuilt;
}

function auditCheckpoint(inputs, env, profile, depth) {
  const { checkpoint } = inputs;
  const { plan, responses, ledger } = checkpoint;
  assert(Buffer.byteLength(JSON.stringify(checkpoint)) <= maxCheckpointBytes);
  assert(hash(checkpoint) === env.APPROVE_DIGEST && plan.runId === env.SOURCE_RUN);
  assert.deepEqual(checkpoint, { version: "checkpoint-v1", plan, ledger, responses });
  assert(plan.profile.mode === "live" && profile.mode === "live" && profile.model === plan.profile.model);
  assert(plan.revision === env.REVIEWED_REVISION && plan.mode === env.GENERATION);
  if (plan.version === "factory-v6") assert.equal(plan.profile.reasoning, profile.reasoning, "Changed checkpoint effort");
  const rebuilt = replayPlan(inputs, plan, responses, depth + 1);
  assertNewRun(plan, env.GITHUB_RUN_ID);
  const start = plan.resume?.reused ?? 0;
  const { entries, failure } = ledger;
  assert(Array.isArray(entries) && entries.length <= plan.totals.requests);
  assert(Array.isArray(responses) && responses.length >= start && responses.length <= plan.packets.length);
  const completed = responses.length - start;
  assert(completed === entries.length || completed + 1 === entries.length);
  if (failure) {
    assert.deepEqual(Object.keys(failure).sort(), ["domain", "reason"]);
    assert(plan.packets.some(p => p.domain === failure.domain));
    assert.match(failure.reason, /^[a-zA-Z -]{1,64}$/);
  }
  const blocked = [];
  verifyReceipts(collectionContext(inputs, plan), responses, plan, requestProfile);
  for (const [i, entry] of entries.entries()) {
    const index = start + i;
    const { domain, requestSha256 } = plan.packets[index];
    if (i === completed) {
      // No receipt means no replay, even on a 429 or a connection error.
      assert(["attempted", "transport-error", "rejected-response", "timeout", "stopped"].includes(entry.status));
      assert.deepEqual(entry, { domain, requestSha256, status: entry.status,
        usage: entry.usage, estimatedMicroUsd: entry.estimatedMicroUsd });
      if (entry.usage !== null) {
        const { input_tokens, output_tokens, total_tokens } = entry.usage;
        assert.deepEqual(entry.usage, { input_tokens, output_tokens, total_tokens });
        assert([input_tokens, output_tokens, total_tokens].every(n => Number.isSafeInteger(n) && n >= 0));
        assert(input_tokens + output_tokens === total_tokens);
      }
      if (entry.estimatedMicroUsd !== null) assert.deepEqual(meter(requestProfile(plan, index), entry.usage),
        { usage: entry.usage, estimatedMicroUsd: entry.estimatedMicroUsd });
      blocked.push(domain);
      continue;
    }
    const row = responses[index];
    const billed = meter(requestProfile(plan, index), row.usage);
    assert.deepEqual(entry, { domain, requestSha256, ...receiptEntry(row), ...billed });
    assert(hash(rebuilt.requests[index].body) === requestSha256);
  }
  assert.deepEqual(ledger, ledgerFor(plan, entries, "incomplete", failure));
  return { checkpointSha256: env.APPROVE_DIGEST, plan, ledger, reused: responses.length, blocked };
}
