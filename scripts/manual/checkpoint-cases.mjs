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
import { mockDomain } from "../lib/knowledge-domain.mjs";
import { hash } from "./proposal-contract.mjs";
import { generationInputs } from "./review.mjs";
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
  return { calls, checkpoint, run: (inputs, env = approve(inputs), overrides = {}) =>
    runInference(inputs, env, { directory, now: () => now, head: () => revision, send, ...overrides }) };
}

test("mechanically invalid first candidate stops spending immediately and keeps exact billed usage", async t => {
  const attempt = session(t, { badFirst: true });
  await assert.rejects(attempt.run(short));
  assert.equal(attempt.calls.length, 1);
  const file = attempt.checkpoint();
  assert.equal(file.responses.length, 0);
  assert.equal(file.ledger.status, "incomplete");
  assert.equal(file.ledger.accounting.estimatedMicroUsd, 425);
  assert.equal(file.ledger.accounting.reservedMicroUsd, file.plan.packets[0].boundMicroUsd);
  assert.equal(file.ledger.accounting.unknownCost, 0);
  assert.match(file.ledger.failure.reason, /duplicate|invalid/);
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
  const check = (patch = {}, extra = []) => {
    const history = [current, source, ...extra];
    const fake = `gh() { case "$*" in
      *workflows*) echo "$HISTORY" ;;
      *actions/runs/*) echo "$SOURCE" ;;
      *) return 1 ;;
    esac; }\n`;
    execFileSync("bash", ["-c", fake + guard.run], { stdio: "pipe", env: {
      PATH: process.env.PATH, GITHUB_REPOSITORY: repo, GITHUB_SHA: revision, GITHUB_RUN_ID: "568",
      SOURCE_RUN: "567", APPROVE_DIGEST: hash("digest"), SOURCE: JSON.stringify({ ...source, ...patch }),
      HISTORY: JSON.stringify({ total_count: history.length, workflow_runs: history }),
    } });
  };
  check();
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
