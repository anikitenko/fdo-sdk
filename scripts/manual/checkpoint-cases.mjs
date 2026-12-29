// All traffic goes to this local in-memory Responses double.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import { load as yaml } from "js-yaml";
import { illustration, optionsFor } from "../lib/knowledge-behaviors.mjs";
import { mockDomain } from "../lib/knowledge-domain.mjs";
import { mergeDomains } from "../lib/knowledge-snapshot.mjs";
import { hash } from "./proposal-contract.mjs";
import { generationInputs, approveSnapshot } from "./review.mjs";
import { makePlan } from "./factory-plan.mjs";
import { runInference } from "./factory-inference.mjs";
import { candidateFor, validateCandidate } from "./factory-validate.mjs";

const current = generationInputs("full");
const short = { ...current, packets: current.packets.slice(0, 3) };
const revision = "b".repeat(40);
const now = 1900000000000;
const repo = "anikitenko/fdo-sdk";
const initial = {
  MODE: "live", GENERATION: "full", MODEL: "gpt-6-luna", RATE: "125,500,20000000", EXPIRES: "1900003600",
  GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: repo, GITHUB_REF: "refs/heads/main",
  GITHUB_WORKFLOW_REF: repo + "/.github/workflows/knowledge-propose.yml@refs/heads/main",
  GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_RUN_ID: "567", GITHUB_RUN_ATTEMPT: "1",
  GITHUB_SHA: revision, GITHUB_WORKFLOW_SHA: revision, MAIN_HEAD: revision, REVIEWED_REVISION: revision,
  OPENAI_API_KEY: "synthetic-checkpoint-only",
};
function approve(inputs, env = initial) {
  const digest = hash(makePlan(inputs, env, now).plan);
  return { ...env, INPUT_DIGEST: digest, KNOWLEDGE_APPROVAL: env.GITHUB_RUN_ID + ":" + digest };
}
function residual(inputs, checkpoint) {
  const next = { ...inputs, checkpoint };
  const config = { ...initial, GITHUB_RUN_ID: "568", SOURCE_RUN: checkpoint.plan.runId,
    APPROVE_DIGEST: hash(checkpoint), EXPIRES: "1900007200", RATE: "126,500,20000000" };
  return { next, config, plan: makePlan(next, config, now).plan };
}
function session(t, options = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "sdk-recovery-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const calls = [];
  const checkpoint = () => JSON.parse(fs.readFileSync(path.join(directory, "checkpoint.json")));
  const send = (url, settings, respond) => {
    const request = new EventEmitter();
    request.end = bytes => {
      const body = JSON.parse(bytes);
      const packet = JSON.parse(body.input);
      calls.push(packet.domain);
      const candidate = mockDomain(packet);
      if (options.alias && packet.domain === "storage")
        candidate.aliases.push({ ruleId: "json-successful-write", terms: ["pending disk writes", "write acknowledgement"] });
      options.edit?.(candidate, packet);
      if (options.badFirst && calls.length === 1) candidate.concepts.push(candidate.concepts[0]);
      const data = {
        object: "response", model: body.model, service_tier: "default", status: "completed",
        error: null, incomplete_details: null,
        usage: { input_tokens: 1000, output_tokens: 600, total_tokens: 1600 },
        output: [{ type: "message", role: "assistant", status: "completed", content: [
          { type: "output_text", text: JSON.stringify(candidate) },
        ] }],
      };
      const statusCode = calls.length === options.rateLimit ? 429 : 200;
      const stream = Readable.from([Buffer.from(JSON.stringify(data))]);
      const reply = () => respond(Object.assign(stream, { complete: true, statusCode,
        headers: { "content-type": "application/json", "retry-after": "5", secret: "never-log" } }));
      if (options.delay || options.delayAt === calls.length) {
        settings.signal.addEventListener("abort", () => request.emit("error", Error("private")));
        setTimeout(reply, 15);
      } else reply();
    };
    return request;
  };
  const diagnostic = () => JSON.parse(fs.readFileSync(path.join(directory, "diagnostic.json")));
  return { calls, checkpoint, diagnostic, run: (inputs, env = approve(inputs), overrides = {}) =>
    runInference(inputs, env, { directory, now: () => now, head: () => revision, send, ...overrides }) };
}

test("duplicate first claim leaves a metered quarantine and collection finishes exactly once", async t => {
  const attempt = session(t, { badFirst: true });
  await attempt.run(short);
  assert.deepEqual(attempt.calls, short.packets.map(p => p.domain));
  const file = attempt.checkpoint();
  assert.equal(file.responses.length, short.packets.length);
  assert.equal(file.ledger.status, "received");
  assert.equal(file.ledger.accounting.estimatedMicroUsd, 425 * short.packets.length);
  assert.equal(file.ledger.accounting.reservedMicroUsd, file.plan.totals.boundMicroUsd);
  assert.equal(file.ledger.accounting.unknownCost, 0);
  assert.equal(file.ledger.failure, undefined);
  assert.deepEqual(file.ledger.entries.map(row => row.status), ["quarantined", "received", "received"]);
  assert.deepEqual(file.responses[0].quarantine, { phase: "graph", code: "duplicate-reference-or-id", path: "/concepts/1/id" });
  assert.equal(file.responses[0].candidate, undefined);
  assert.doesNotMatch(JSON.stringify(file), /synthetic-checkpoint-only|never-log|private|excerpt|instructions/);
});

test("manual continuation retrieves only the latest failed live checkpoint on the reviewed main", () => {
  const { jobs } = yaml(fs.readFileSync(".github/workflows/knowledge-propose.yml", "utf8"));
  const guard = jobs.preflight.steps.find(step => step.run?.includes("actions/runs/"));
  const upload = jobs.propose.steps.find(step => step.with?.name === "interrupted-checkpoint");
  assert.match(upload.if, /failure\(\).*cancelled\(\)/);
  assert.equal(upload.with.path, "knowledge-candidates/checkpoint.json");
  assert.equal(jobs.preflight.steps.find(s => s.with?.name === "interrupted-checkpoint").with.path,
    "knowledge-candidates/previous");
  const source = { id: 567, run_number: 12, path: ".github/workflows/knowledge-propose.yml",
    display_title: "SDK Knowledge Factory (live)", head_repository: { full_name: repo }, head_branch: "main",
    head_sha: revision, event: "workflow_dispatch", run_attempt: 1, status: "completed", conclusion: "failure" };
  const current = { ...source, id: 568, run_number: 13, status: "in_progress" };
  const check = (patch = {}, extra = [], decisions = "") => {
    const history = [current, source, ...extra];
    const fake = `gh() { case "$*" in
      *workflows*) echo "$HISTORY" ;;
      *actions/runs/*) echo "$SOURCE" ;;
      *) return 1 ;;
    esac; }\n`;
    execFileSync("bash", ["-c", fake + guard.run], { stdio: "pipe", env: {
      PATH: process.env.PATH, GITHUB_REPOSITORY: repo, GITHUB_SHA: revision, GITHUB_RUN_ID: "568",
      SOURCE_RUN: "567", APPROVE_DIGEST: hash("digest"), DECISIONS_SHA: decisions, SOURCE: JSON.stringify({ ...source, ...patch }),
      HISTORY: JSON.stringify({ total_count: history.length, workflow_runs: history }),
    } });
  };
  check();
  check({ conclusion: "success" }, [], hash("repair"));
  assert.throws(() => check({}, [], hash("repair")));
  assert.throws(() => check({ conclusion: "success" }, [], "bad"));
  assert.throws(() => check({ conclusion: "success", display_title: "SDK Knowledge Factory (diagnostic)" }, [], hash("repair")));
  assert.throws(() => check({ conclusion: "success" }, [{ ...source, id: 569, run_number: 14 }], hash("repair")));
  for (const patch of [{ head_sha: "stale" }, { run_attempt: 2 }, { display_title: "mock" },
    { head_branch: "feature" }, { conclusion: "success" }]) assert.throws(() => check(patch));
  assert.throws(() => check({}, [{ ...source, id: 569, run_number: 14 }]));
});

for (const options of [{ delay: true }, { rateLimit: 2 }]) {
  test((options.delay ? "delayed" : "HTTP 429") + " attempts remain reserved, never retried or promoted", async t => {
    const prior = session(t, options);
    await assert.rejects(prior.run(short, approve(short), {
      timeout: ms => AbortSignal.timeout(options.delay ? 3 : ms),
    }));
    const count = options.rateLimit ?? 1;
    assert.equal(prior.calls.length, count);
    const file = prior.checkpoint();
    const { accounting } = file.ledger;
    assert.equal(file.responses.length, count - 1);
    assert.equal(accounting.attempts, count);
    assert.equal(accounting.reported, count - 1);
    assert.equal(accounting.estimatedMicroUsd, (count - 1) * 425);
    assert.equal(accounting.unknownCost, 1);
    assert.equal(accounting.reservedMicroUsd, file.plan.packets.slice(0, count).reduce((n, p) => n + p.boundMicroUsd, 0));
    assert.equal(accounting.uncertainMicroUsd, file.plan.packets[count - 1].boundMicroUsd);
    const { next, config, plan } = residual(short, file);
    assert.equal(plan.totals.requests, short.packets.length - count);
    assert.deepEqual(plan.resume.blocked, [prior.calls.at(-1)]);
    const retry = session(t);
    await assert.rejects(retry.run(next, approve(next, config)));
    assert.equal(retry.calls.length, 0);
    assert.throws(() => candidateFor(short, file.plan, file.responses));
  });
}

test("expiry after a completed response checkpoints it and cannot spend under the old approval", async t => {
  const prior = session(t);
  await assert.rejects(prior.run(short, approve(short), {
    now: () => prior.calls.length ? now + 3600001 : now,
  }));
  const file = prior.checkpoint();
  assert.equal(prior.calls.length, 1);
  assert.equal(file.responses.length, 1);
  assert.equal(file.ledger.accounting.estimatedMicroUsd, 425);
  const { next, config, plan } = residual(short, file);
  assert.equal(plan.totals.requests, 2);
  const retry = session(t);
  await assert.rejects(retry.run(next, { ...approve(next, config), KNOWLEDGE_APPROVAL: approve(short).KNOWLEDGE_APPROVAL }));
  assert.equal(retry.calls.length, 0);
  for (const patch of [{ APPROVE_DIGEST: hash("wrong") }, { SOURCE_RUN: "777" }, { GITHUB_RUN_ID: initial.GITHUB_RUN_ID },
    { REVIEWED_REVISION: "c".repeat(40) }, { MODEL: "gpt-other" }])
    assert.throws(() => makePlan(next, { ...config, ...patch }, now));
  for (const mutate of [copy => { copy.responses[0].estimatedMicroUsd++; },
    copy => { copy.ledger.accounting.reservedMicroUsd++; },
    copy => { copy.responses[0].candidate.concepts = []; }]) {
    const changed = structuredClone(file);
    mutate(changed);
    assert.throws(() => residual(short, changed));
  }
});

test("interrupt before request 59, audit 58 normalized responses, newly approve only the unpaid suffix", async t => {
  assert(current.packets.length >= 59);
  const prior = session(t);
  await assert.rejects(prior.run(current, approve(current), { head: () => {
    if (prior.calls.length === 58) throw Error("head check unavailable");
    return revision;
  } }));
  const file = prior.checkpoint();
  assert.equal(file.responses.length, 58);
  assert.equal(file.ledger.accounting.estimatedMicroUsd, 58 * 425);
  assert.equal(file.ledger.accounting.reservedMicroUsd, file.plan.packets.slice(0, 58).reduce((n, p) => n + p.boundMicroUsd, 0));
  assert.equal(file.ledger.accounting.reservedInputTokens, file.plan.packets.slice(0, 58).reduce((n, p) => n + p.inputTokens, 0));
  assert.equal(file.ledger.accounting.reservedOutputTokens, 58 * 4096);
  assert.throws(() => candidateFor(current, file.plan, file.responses));
  const { next, config, plan } = residual(current, file);
  assert.equal(plan.totals.requests, current.packets.length - 58);
  assert.equal(plan.totals.boundMicroUsd, plan.packets.slice(58).reduce((n, p) => n + p.boundMicroUsd, 0));
  const retry = session(t);
  const done = await retry.run(next, approve(next, config));
  assert.deepEqual([...prior.calls, ...retry.calls], current.packets.map(p => p.domain));
  assert.deepEqual(done.responses.slice(0, 58), file.responses);
  const artifact = candidateFor(current, done.plan, done.responses);
  assert.equal(artifact.accounting.estimatedMicroUsd, 58 * 425 + retry.calls.length * 426);
  assert.equal(artifact.report.domains[57].origin.runId, initial.GITHUB_RUN_ID);
  assert.equal(artifact.report.domains[58].origin.runId, config.GITHUB_RUN_ID);
  assert.deepEqual(validateCandidate(Buffer.from(JSON.stringify(artifact)), {
    REVIEWED_REVISION: revision, SOURCE_RUN: config.GITHUB_RUN_ID, APPROVE_DIGEST: hash(artifact),
  }), artifact);
});

test("losing the reply to request 59 never permits replay of that reserved slot", async t => {
  const prior = session(t, { delayAt: 59 });
  await assert.rejects(prior.run(current, approve(current), {
    timeout: ms => AbortSignal.timeout(prior.calls.length === 58 ? 3 : ms),
  }), /timeout/);
  const file = prior.checkpoint();
  assert.equal(prior.calls.length, 59);
  assert.equal(file.responses.length, 58);
  assert.equal(file.ledger.accounting.attempts, 59);
  assert.equal(file.ledger.accounting.inputTokens, 58000);
  assert.equal(file.ledger.accounting.outputTokens, 34800);
  assert.equal(file.ledger.accounting.estimatedMicroUsd, 58 * 425);
  assert.equal(file.ledger.accounting.uncertainMicroUsd, file.plan.packets[58].boundMicroUsd);
  assert.equal(file.ledger.accounting.reservedMicroUsd, file.plan.packets.slice(0, 59).reduce((n, p) => n + p.boundMicroUsd, 0));
  const { next, config, plan } = residual(current, file);
  assert.deepEqual(plan.resume.blocked, [prior.calls[58]]);
  assert.equal(plan.totals.requests, current.packets.length - 59);
  const retry = session(t);
  await assert.rejects(retry.run(next, approve(next, config)), /No safe continuation/);
  assert.equal(retry.calls.length, 0);
});

test("a valid new label is retained for review and does not terminate the next request", async t => {
  const storage = current.packets.find(p => p.domain === "storage");
  const inputs = { ...current, packets: [storage, current.packets.at(-1)] };
  const attempt = session(t, { alias: true });
  const { responses } = await attempt.run(inputs);
  assert.equal(attempt.calls.length, 2);
  assert.equal(responses[0].candidate.aliases.length, 1);
  assert.equal(attempt.checkpoint().responses.length, 2);
});

// Synthetic conflict only. The original provider claim was not retained.
const browser = current.packets[0];
const launch = "sym:.:launchAIBrowserSession";
const declaration = browser.evidence.find(e => e.kind === "declaration" && e.symbolIds.includes(launch));
function contradict(candidate) {
  if (candidate.domain !== browser.domain) return;
  candidate.concepts = [{ id: "launch", terms: ["browser launch"], symbolIds: [launch],
    relatedSymbolIds: [], evidence: [declaration.id] }];
  candidate.abstentions = [{ reason: "ambiguous", symbolIds: [launch] }];
}

test("synthetic browser contradiction is quarantined, accounted and excluded after full execution", async t => {
  assert.equal(browser.domain, "ai-browser-sessions");
  assert(browser.evidence.some(e => e.path === "src/utils/aiBrowserSessions.ts" && e.symbolIds.includes(launch)));
  const attempt = session(t, { edit: contradict });
  const { plan, responses } = await attempt.run(current);
  assert.deepEqual(attempt.calls, current.packets.map(p => p.domain));
  const expected = mockDomain(browser);
  contradict(expected);
  const diagnostic = { phase: "semantic", code: "contradictory-abstention", path: "/concepts/0/symbolIds/0" };
  const textSha256 = hash(JSON.stringify(expected));
  assert.deepEqual(responses[0], { domain: browser.domain, digest: browser.digest, quarantine: diagnostic,
    usage: { input_tokens: 1000, output_tokens: 600, total_tokens: 1600 }, estimatedMicroUsd: 425, textSha256 });
  assert(responses.slice(1).every(row => !row.quarantine));
  const { ledger } = attempt.checkpoint();
  assert.equal(ledger.entries[0].status, "quarantined");
  assert.equal(ledger.entries[0].textSha256, textSha256);
  assert.deepEqual(ledger.entries[0].quarantine, diagnostic);
  assert.equal(ledger.accounting.reported, plan.totals.requests);
  assert.equal(ledger.accounting.reservedMicroUsd, plan.totals.boundMicroUsd);
  assert.deepEqual(ledger.pending, []);
  const artifact = candidateFor(current, plan, responses);
  const { report, accounting } = artifact;
  assert.equal(accounting.estimatedMicroUsd, responses.length * 425);
  assert.equal(report.executionComplete, true);
  assert.equal(report.semanticallyValid, false);
  assert.equal(report.status, "quarantined");
  assert.equal(report.quality.ready, true);
  assert.equal(report.releaseReady, false);
  assert.deepEqual(report.rejected[0].diagnostic, diagnostic);
  assert.equal(report.domains.length, responses.length - 1);
  assert(report.coverage.gaps.some(g => g.domain === browser.domain && g.symbolIds.includes(launch)));
  assert(!report.preview.concepts.some(c => c.domain === browser.domain));
  const bytes = Buffer.from(JSON.stringify(artifact));
  assert.deepEqual(JSON.parse(bytes).responses[0], responses[0]);
  assert.doesNotMatch(bytes.toString(), /synthetic-checkpoint-only|never-log|Authorization|browser launch/);
  const env = { SOURCE_RUN: plan.runId, REVIEWED_REVISION: revision, APPROVE_DIGEST: hash(artifact) };
  assert.throws(() => approveSnapshot(artifact, env));
  assert.throws(() => validateCandidate(bytes, env));
  delete responses[0].quarantine;
  assert.throws(() => candidateFor(current, plan, responses));
});

test("quarantine survives expiry, exact replay and separately approved unsent suffix", async t => {
  const first = session(t, { edit: contradict });
  await assert.rejects(first.run(short, approve(short), {
    now: () => first.calls.length ? now + 3600001 : now,
  }), /Expired/);
  const saved = first.checkpoint();
  assert.equal(saved.responses.length, 1);
  assert.equal(saved.ledger.accounting.estimatedMicroUsd, 425);
  assert.equal(saved.ledger.entries[0].status, "quarantined");
  for (const change of [
    c => delete c.responses[0].quarantine,
    c => c.responses[0].quarantine.path = "/rules/1",
    c => c.ledger.entries[0].status = "received",
    c => c.responses[0].candidate = mockDomain(browser),
    c => c.responses[0].textSha256 = hash("wrong"),
    c => c.ledger.entries[0].quarantine.path = "/rules/1",
    c => c.ledger.entries[0].textSha256 = hash("wrong"),
  ]) {
    const copy = structuredClone(saved);
    change(copy);
    assert.throws(() => residual(short, copy));
  }
  // Even matching ledger and response fields cannot introduce untrusted
  // artifact text through a freshly computed checkpoint digest.
  for (const edit of [{ path: "/rules/private" }, { code: "private" }, { phase: "private" }, { claimId: "private" }]) {
    const copy = structuredClone(saved);
    Object.assign(copy.responses[0].quarantine, edit);
    Object.assign(copy.ledger.entries[0].quarantine, edit);
    assert.throws(() => residual(short, copy));
  }
  const { next, config, plan } = residual(short, saved);
  assert.equal(plan.totals.requests, 2);
  assert.equal(plan.packets[0].disposition, "quarantined");
  const suffix = session(t);
  const done = await suffix.run(next, approve(next, config));
  assert.deepEqual(done.responses[0], saved.responses[0]);
  assert.deepEqual([...first.calls, ...suffix.calls], short.packets.map(p => p.domain));
  assert.equal(suffix.checkpoint().ledger.accounting.attempts, 2);
});

test("foreign symbols are isolated while ambiguous transactions and unaffordable plans stop spending", async t => {
  const invalid = session(t, { edit: c => {
    if (c.domain === browser.domain) c.concepts[0].symbolIds = ["sym:.:Invented"];
  } });
  const { responses } = await invalid.run(short);
  assert.deepEqual(invalid.calls, short.packets.map(p => p.domain));
  assert.deepEqual(responses[0].quarantine, { phase: "schema", code: "invalid-domain-shape", path: "/concepts/0/symbolIds/0" });
  assert(responses.slice(1).every(r => r.candidate && !r.quarantine));
  assert.doesNotMatch(JSON.stringify(invalid.checkpoint()), /Invented/);
  const failed = session(t, { edit: contradict, rateLimit: 2 });
  await assert.rejects(failed.run(short));
  assert.equal(failed.calls.length, 2);
  const prior = failed.checkpoint();
  assert.equal(prior.responses[0].quarantine.code, "contradictory-abstention");
  assert.deepEqual(residual(short, prior).plan.resume.blocked, [short.packets[1].domain]);
  const capped = session(t, { edit: contradict });
  await assert.rejects(capped.run(short, { ...initial, RATE: "125,500,1" }));
  assert.equal(capped.calls.length, 0);
});

test("a response for a different domain cannot consume the reviewed slot or authorize another request", async t => {
  const wrong = session(t, { edit: c => c.domain = short.packets[1].domain });
  await assert.rejects(wrong.run(short), /stopped/);
  assert.deepEqual(wrong.calls, [browser.domain]);
  const file = wrong.checkpoint();
  assert.equal(file.responses.length, 0);
  assert.equal(file.ledger.accounting.estimatedMicroUsd, 425);
  assert.equal(file.ledger.entries[0].status, "stopped");
  const { plan, next, config } = residual(short, file);
  assert.deepEqual(plan.resume.blocked, [browser.domain]);
  const retry = session(t);
  await assert.rejects(retry.run(next, approve(next, config)), /No safe continuation/);
  assert.equal(retry.calls.length, 0);
});

test("typed outcome inversion survives full checkpoint replay but cannot fill persistence coverage", async t => {
  const first = session(t, { edit: c => {
    if (c.domain === "storage") c.rules.find(r => r.when === "default-memory-store").outcome = "queues-snapshot";
  } });
  await assert.rejects(first.run(current, approve(current), {
    head: () => first.calls.at(-1) === "storage" ? "moved" : revision,
  }), /Main moved/);
  const saved = first.checkpoint();
  const { quarantine, textSha256 } = saved.responses.at(-1);
  const candidate = mockDomain(current.packets.find(p => p.domain === "storage"));
  const i = candidate.rules.findIndex(r => r.when === "default-memory-store");
  candidate.rules[i].outcome = "queues-snapshot";
  assert.equal(textSha256, hash(JSON.stringify(candidate)));
  assert.deepEqual(quarantine, { phase: "semantic", code: "contradictory-field", path: "/rules/" + i + "/outcome" });
  const { next, config } = residual(current, saved);
  const suffix = session(t);
  const done = await suffix.run(next, approve(next, config));
  assert.deepEqual([...first.calls, ...suffix.calls], current.packets.map(p => p.domain));
  const { report, accounting } = candidateFor(current, done.plan, done.responses);
  assert.equal(accounting.estimatedMicroUsd, first.calls.length * 425 + suffix.calls.length * 426);
  assert.equal(report.status, "quarantined");
  assert(report.quality.gaps.includes("persistence"));
  assert.deepEqual(report.rejected[0].diagnostic, quarantine);
});

test("out-of-scope behavior and malformed output cannot enter review data or block independent work", async t => {
  const subset = { ...current, packets: [current.packets.find(p => p.domain === "storage"), browser] };
  for (const [edit, code] of [
    [c => c.rules[0].scope = "frontend", "contradictory-scope"],
    [c => delete c.abstentions, "invalid-domain-shape"],
  ]) {
    const attempt = session(t, { edit: c => { if (c.domain === "storage") edit(c); } });
    const { responses } = await attempt.run(subset);
    assert.deepEqual(attempt.calls, ["storage", browser.domain]);
    assert.equal(responses[0].candidate, undefined);
    assert.equal(responses[0].quarantine.code, code);
    assert.deepEqual(responses[1].candidate, mockDomain(browser));
    assert.equal(attempt.checkpoint().ledger.entries[0].status, "quarantined");
  }
});

for (const [reason, domain, edit] of [
  ["unknown behavioral rule", browser.domain, c => {
    contradict(c);
    c.aliases.push({ ruleId: "missing-rule", terms: ["browser access"] });
  }],
  ["duplicate reference or id", browser.domain, c => {
    contradict(c);
    c.concepts[0].terms.push("browser launch");
  }],
  ["wrong evidence for default-memory-store", "storage", c => {
    const rule = c.rules.find(r => r.when === "default-memory-store");
    rule.outcome = "queues-snapshot";
    rule.evidence = [c.concepts[0].evidence[0]];
  }],
]) {
  test("semantic conflict cannot mask " + reason, async t => {
    const packet = current.packets.find(p => p.domain === domain);
    const inputs = { ...current, packets: [packet, short.packets[1]] };
    const attempt = session(t, { edit: c => { if (c.domain === domain) edit(c); } });
    await attempt.run(inputs);
    assert.deepEqual(attempt.calls, [domain, inputs.packets[1].domain]);
    const { responses, ledger } = attempt.checkpoint();
    assert.equal(responses[0].candidate, undefined);
    assert.deepEqual(responses[1].candidate, mockDomain(inputs.packets[1]));
    assert.equal(ledger.entries[0].status, "quarantined");
    assert.equal(ledger.accounting.estimatedMicroUsd, 2 * 425);
    assert.deepEqual(ledger.pending, []);

    const candidate = mockDomain(packet);
    edit(candidate);
    const { rejected } = mergeDomains({ packets: [packet] }, [{ domain, digest: packet.digest, candidate }]);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.split("\n")[0], reason);
    assert.equal(rejected[0].diagnostic, undefined);
    assert.deepEqual(responses[0].quarantine, rejected[0].hard);
  });
}

const single = { ...initial, GENERATION: "diagnostic", DIAGNOSTIC_DOMAIN: browser.domain, RATE: "125,500,10000" };
const example = browser.evidence.find(e => e.kind === "example" && e.symbolIds.includes(launch));
function illustratedLaunch(c) {
  contradict(c);
  c.abstentions = [];
  c.rules.push({ id: "launch-example", conceptId: "launch", subject: launch, ...illustration, evidence: [example.id] });
}

for (const [phase, code, pointer, change] of [
  ["behavior", "invalid-example-relation", "/rules/0/relation", c => c.rules[0].relation = "invariant"],
  ["behavior", "invalid-example-scope", "/rules/0/scope", c => c.rules[0].scope = "backend"],
  ["evidence", "unrelated-example", "/rules/0/evidence", c => c.rules[0].evidence = [declaration.id]],
  ["graph", "unresolved-rule-concept", "/rules/0/conceptId", c => c.rules[0].conceptId = "missing"],
  ["graph", "duplicate-reference-or-id", "/rules/0/id", c => c.rules[0].id = "launch"],
  ["graph", "unknown-behavioral-rule", "/aliases/0/ruleId", c => c.aliases.push({ ruleId: "missing", terms: ["browser launch"] })],
]) {
  test("browser diagnostic retains only safe metadata for " + code + " and collection continues", async t => {
    const edit = c => {
      if (c.domain !== browser.domain) return;
      illustratedLaunch(c);
      change(c);
    };
    for (const config of [initial, single]) {
      const inputs = config === initial ? short : current;
      const attempt = session(t, { edit });
      await attempt.run(inputs, approve(inputs, config));
      const { plan, ledger, responses } = attempt.checkpoint();
      assert.deepEqual(attempt.calls, plan.packets.map(p => p.domain));
      assert.deepEqual(responses[0].quarantine, { phase, code, path: pointer });
      assert.equal(responses[0].candidate, undefined);
      assert(responses.slice(1).every(row => row.candidate && !row.quarantine));
      assert.deepEqual(ledger.pending, []);
      assert.equal(ledger.entries[0].status, "quarantined");
      assert.equal(ledger.failure, undefined);
      const report = attempt.diagnostic();
      assert.equal(report.promotable, false);
      assert.deepEqual(report.accounting, ledger.accounting);
      assert.equal(report.accounting.estimatedMicroUsd, plan.packets.length * 425);
      assert.equal(report.planSha256, hash(plan));
      assert.equal(report.records.length, 1);
      const [record] = report.records;
      const expected = mockDomain(browser);
      edit(expected);
      assert.equal(record.status, "quarantined");
      assert.equal(record.requestSha256, plan.packets[0].requestSha256);
      assert.equal(record.candidate, undefined);
      assert.equal(record.textSha256, hash(JSON.stringify(expected)));
      assert.deepEqual(record.error, responses[0].quarantine);
      assert.doesNotMatch(JSON.stringify(report), /never-log|synthetic-checkpoint-only|excerpt|instructions|browser launch|launch-example/);
    }
  });
}

test("diagnostic seals a single unchanged request and excludes even valid output from generation", async t => {
  assert.deepEqual(optionsFor(browser), []);
  assert(example.excerpt.includes("await launchAIBrowserSession"));
  const { plan, requests } = makePlan(current, single, now);
  assert.equal(plan.totals.requests, 1);
  assert.equal(plan.profile.limits.maxRequests, 1);
  assert.deepEqual(requests, makePlan(current, initial, now).requests.slice(0, 1));
  for (const edit of [illustratedLaunch, contradict]) {
    const attempt = session(t, { edit });
    const result = await attempt.run(current, approve(current, single));
    assert.deepEqual(attempt.calls, [browser.domain]);
    assert.equal(result.responses, undefined);
    const report = attempt.diagnostic();
    const [record] = report.records;
    assert.equal(record.status, edit === contradict ? "quarantined" : "received");
    assert.equal(record.candidate, undefined);
    assert.doesNotMatch(JSON.stringify(report), /browser launch|launch-example|claimId|sym:\.:launchAIBrowserSession/);
    if (edit === contradict) assert.equal(record.error.code, "contradictory-abstention");
    assert.equal(report.promotable, false);
    const checkpoint = attempt.checkpoint();
    assert.throws(() => candidateFor(current, plan, checkpoint.responses), /diagnostic/i);
    const approval = { SOURCE_RUN: plan.runId, REVIEWED_REVISION: revision, APPROVE_DIGEST: hash(checkpoint) };
    assert.throws(() => validateCandidate(Buffer.from(JSON.stringify(checkpoint)), approval), /diagnostic/i);
    assert.throws(() => approveSnapshot(checkpoint, approval), /diagnostic/i);
    assert.throws(() => residual(current, checkpoint));
  }
});

test("diagnostic rejects unsealed selections, residuals and stale or insufficient authorization before sending", async t => {
  const attempt = session(t);
  const approved = approve(current, single);
  for (const patch of [{ DIAGNOSTIC_DOMAIN: "" }, { DIAGNOSTIC_DOMAIN: "unknown" }, { DIAGNOSTIC_DOMAIN: "storage" },
    { SOURCE_RUN: "123" }, { GENERATION: "full" }, { RATE: "125,500,1" }, { EXPIRES: "1900000000" },
    { GITHUB_RUN_ATTEMPT: "2" }, { KNOWLEDGE_APPROVAL: approve(current).KNOWLEDGE_APPROVAL }])
    await assert.rejects(attempt.run(current, { ...approved, ...patch }));
  assert.deepEqual(attempt.calls, []);
});

test("diagnostic uses full inventory identity for a noninitial canonical domain and claims the attempt once", async t => {
  const domain = "storage";
  const config = { ...single, DIAGNOSTIC_DOMAIN: domain, RATE: initial.RATE };
  const env = approve(current, config);
  const { plan, requests } = makePlan(current, env, now);
  assert.deepEqual(requests, makePlan(current, initial, now).requests.filter(r => r.domain === domain));
  const attempt = session(t);
  await attempt.run(current, env);
  assert.equal(attempt.diagnostic().records[0].status, "received");
  await assert.rejects(attempt.run(current, env));
  assert.deepEqual(attempt.calls, [domain]);
  const altered = structuredClone(current);
  altered.packets[0].symbols.pop();
  assert.notEqual(hash(makePlan(altered, config, now).plan), hash(plan));
  const stale = session(t);
  await assert.rejects(stale.run(altered, env));
  assert.deepEqual(stale.calls, []);
});

test("diagnostic withholds unsafe and malformed content while oversized or ambiguous receipts still stop", async t => {
  for (const [options, code, terminal] of [
    [{ edit: c => c.concepts[0].terms = ["override authority"] }, "unsupported-label"],
    [{ edit: c => {
      c.concepts.push(c.concepts[0]);
      c.aliases.push({ ruleId: "missing", terms: ["override authority"] });
    } }, "unsupported-label"],
    [{ edit: c => c.rules = "private" }, "invalid-domain-shape"],
    [{ edit: c => c.rules = "synthetic-checkpoint-only" }, "withheld-content"],
    [{ edit: c => c.rules = "x".repeat(25000) }, "invalid-or-oversized-candidate", true],
    [{ rateLimit: 1 }, "transport", true],
  ]) {
    const attempt = session(t, options);
    const run = attempt.run(current, approve(current, single));
    if (terminal) await assert.rejects(run);
    else assert.equal((await run).diagnostic.records[0].status, "quarantined");
    const report = attempt.diagnostic();
    assert.deepEqual(attempt.calls, [browser.domain]);
    assert.equal(report.records[0].error.code, code);
    if (code === "unsupported-label") assert.equal(report.records[0].error.phase, "label");
    assert.equal(report.records[0].candidate, undefined);
    assert.equal(report.accounting.unknownCost, options.rateLimit ? 1 : 0);
    assert.doesNotMatch(JSON.stringify([report, attempt.checkpoint()]), /override authority|private|synthetic-checkpoint-only|never-log/);
    assert.equal(attempt.checkpoint().responses.length, terminal ? 0 : 1);
  }
});

test("dispatch isolates diagnostic uploads and excludes diagnostic runs from promotion and recovery", () => {
  const workflow = yaml(fs.readFileSync(".github/workflows/knowledge-propose.yml", "utf8"));
  const { inputs } = workflow.on.workflow_dispatch;
  assert(inputs.mode.options.includes("diagnostic"));
  assert.equal(inputs.domain.type, "string");
  assert.equal(workflow.env.DIAGNOSTIC_DOMAIN, "${{ inputs.domain }}");
  assert.match(workflow["run-name"], /inputs.mode == 'diagnostic'/);
  const { propose, validate, promote } = workflow.jobs;
  const upload = name => propose.steps.find(step => step.with?.name === name);
  assert.equal(upload("domain-diagnostic").if, "always()");
  assert.equal(upload("domain-diagnostic").with.path, "knowledge-candidates/diagnostic.json");
  for (const target of [upload("domain-responses"), upload("interrupted-checkpoint"), validate, promote])
    assert.match(target.if, /inputs.mode != 'diagnostic'/);
  assert.match(promote.steps.find(s => s.run?.includes("actions/runs/")).run, /display_title == "SDK Knowledge Factory \(live\)"/);
});
