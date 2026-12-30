// No Keychain or real provider. The request travels through the production
// transport/parser and an in-memory byte stream.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import { mockDomain } from "../lib/knowledge-domain.mjs";
import { inputs as facts, now, revision } from "./factory-fixture.mjs";
import { assess, detailedCharge, localPlan, qualify } from "./local-qualification.mjs";
import { hash } from "./proposal-contract.mjs";
import { replayCandidate } from "./factory-validate.mjs";

const { sourceSha256, contractSha256 } = facts;
const packet = facts.packets.find(p => p.domain === "lifecycle");
const evidence = { revision, sourceSha256, contractSha256, packet };
const rates = { input: 200000, cached: 10000, write30m: 250000, write12h: 500000, output: 1000000 };
const usage = {
  input_tokens: 100, output_tokens: 75, total_tokens: 175,
  input_tokens_details: { cached_tokens: 10, cache_write_tokens: 50,
    cache_write_tokens_details: { ttl_30m_tokens: 30, ttl_12h_tokens: 20 } },
  output_tokens_details: { reasoning_tokens: 0 },
};
const secret = "synthetic-local-secret";
function setup(t, mutate = () => {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sdk-one-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { plan, request } = localPlan(root, evidence, rates, now);
  const digest = hash(plan);
  fs.writeFileSync(path.join(root, "plan.json"), JSON.stringify(plan), { mode: 0o600 });
  const calls = [], logs = [];
  t.mock.method(console, "log", line => logs.push(line));
  const runtime = {
    now: () => now,
    keychain() { calls.push("synthetic-key"); return secret; },
    send(url, options, respond) {
      const req = new EventEmitter();
      req.end = body => {
        calls.push({ url, method: options.method, agent: options.agent, key: options.headers.Authorization === "Bearer " + secret,
          request: JSON.parse(body), containsKey: body.includes(secret) });
        const provider = {
          object: "response", model: "gpt-6-luna", service_tier: "default", status: "completed",
          error: null, incomplete_details: null, usage: structuredClone(usage),
          output: [{ type: "message", role: "assistant", status: "completed", content: [
            { type: "output_text", text: JSON.stringify(mockDomain(packet)) },
          ] }],
        };
        const statusCode = mutate(provider) ?? 200;
        if (statusCode === 0) return req.emit("error", Error(secret));
        respond(Object.assign(Readable.from([Buffer.from(JSON.stringify(provider))]), {
          statusCode, complete: true, headers: { "content-type": "application/json", "x-request-id": "fixture" },
        }));
      };
      return req;
    },
  };
  const run = () => qualify(root, digest, evidence, runtime);
  const replay = ledger => assess(root, digest, hash(ledger), evidence, facts, "synthetic");
  return { root, plan, request, digest, calls, logs, runtime, run, replay };
}

test("local plan caps one Standard request and accounts for cache writes", () => {
  const { plan, request } = localPlan("test", evidence, rates, now);
  const { profile } = plan;
  assert.equal(plan.promotable, false);
  assert.equal(plan.totals.requests, 1);
  assert.equal(plan.totals.inputTokens, Buffer.byteLength(JSON.stringify(request.body)) + 8192);
  assert.equal(plan.totals.outputTokens, 4096);
  assert.equal(request.body.max_output_tokens, 4096);
  assert.equal(profile.limits.timeoutMs, 45000);
  assert.equal(profile.limits.responseBytes, 65536);
  assert.equal(profile.limits.ceilingMicroUsd, 1_000_000);
  assert.equal(profile.boundMicroUsd, Math.ceil((plan.totals.inputTokens * 500 + 4096 * 1000) / 1000));
  assert.equal(detailedCharge(profile, usage).estimatedPicoUsd, 100600000);
  for (const update of [{ output: 1_000_000_000 }, { cached: 0 }, { input: Infinity }, { write12h: 2 }])
    assert.throws(() => localPlan("test", evidence, { ...rates, ...update }, now));
  assert.throws(() => detailedCharge(profile, { ...usage, input_tokens_details: {} }));
  assert.throws(() => detailedCharge(profile, { ...usage, input_tokens_details: { ...usage.input_tokens_details, cached_tokens: 70 } }));
});

test("wrong digest, expired, copied, stale or over-limit plan never reaches key access", async t => {
  const { root, digest, runtime, calls, plan } = setup(t);
  await assert.rejects(qualify(root, "f".repeat(64), evidence, runtime));
  await assert.rejects(qualify(root, digest, evidence, { ...runtime, now: () => now + 900000 }));
  for (const stale of [{ revision: "d".repeat(40) }, { sourceSha256: "f".repeat(64) },
    { packet: { ...packet, domain: "stale" } }])
    await assert.rejects(qualify(root, digest, { ...evidence, ...stale }, runtime));
  const copy = path.join(root, "copy");
  fs.mkdirSync(copy, { mode: 0o700 });
  fs.copyFileSync(path.join(root, "plan.json"), path.join(copy, "plan.json"));
  await assert.rejects(qualify(copy, digest, evidence, runtime));
  plan.profile.model = "other";
  fs.writeFileSync(path.join(root, "plan.json"), JSON.stringify(plan));
  await assert.rejects(qualify(root, hash(plan), evidence, runtime));
  assert.deepEqual(calls, []);
});

test("private local result is metered, single-use and replayable only against its evidence", async t => {
  const { root, request, digest, calls, run, replay } = setup(t);
  const ledger = await run();
  assert.equal(ledger.status, "completed");
  assert.equal(ledger.accounting.attempts, 1);
  assert.equal(ledger.accounting.estimatedMicroUsd, 101);
  await assert.rejects(run());
  assert.deepEqual(calls, ["synthetic-key", { url: "https://api.openai.com/v1/responses", method: "POST",
    agent: false, key: true, request: request.body, containsKey: false }]);
  const result = await replay(ledger);
  assert.equal(result.transport, "synthetic");
  await assert.rejects(assess(root, digest, hash(ledger), evidence, facts));
  assert.equal(result.promotable, false);
  assert(result.units.some(u => u.disposition === "verified"));
  assert.equal(hash(result), hash(await replay(ledger)));
  assert.throws(() => replayCandidate(Buffer.from(JSON.stringify(result)), { APPROVE_DIGEST: hash(result) }));
  await assert.rejects(replay({ ...ledger, status: "mock" }));
  await assert.rejects(assess(root, digest, hash(ledger), evidence, { ...facts, packets: [] }));
  for (const file of ["debug/context.json", "debug/000.json", "attempt.json", "ledger.json"]) {
    const name = path.join(root, file);
    assert.equal(fs.statSync(name).mode & 0o777, 0o600);
    const original = fs.readFileSync(name);
    fs.appendFileSync(name, " ");
    await assert.rejects(replay(ledger));
    fs.writeFileSync(name, original);
  }
  assert.equal(calls.length, 2);
});

for (const [scenario, mutate, status] of [
  ["connection failure", () => 0, "transport-error"],
  ["HTTP rejection", () => 429, "transport-error"],
  ["wrong tier", d => { d.service_tier = "flex"; }, "rejected-response"],
  ["output limit", d => { d.usage.output_tokens = 4097; d.usage.total_tokens = 4197; }, "rejected-response"],
  ["invalid details", d => { d.usage.input_tokens_details.cache_write_tokens++; }, "invalid-usage-details"],
  ["secret reflection", d => { d.output[0].content[0].text = secret; }, "withheld"],
  ["malformed discovery", d => { d.output[0].content[0].text = "{"; }, "completed"],
]) test("local " + scenario + " preserves one reservation with no retry or authority", async t => {
  const { root, logs, calls, run, replay } = setup(t, mutate);
  const ledger = await run();
  assert.equal(ledger.status, status);
  await assert.rejects(run());
  assert.equal(calls.length, 2);
  if (status === "completed") assert.equal((await replay(ledger)).rejection.code, "invalid-candidate-json");
  else await assert.rejects(replay(ledger));
  const files = ["debug/context.json", "debug/000.json", "attempt.json", "ledger.json"];
  const captured = files.map(file => fs.readFileSync(path.join(root, file), "utf8")).join("");
  assert(!captured.includes(secret) && !logs.join("").includes(secret));
  assert(!logs.join("").includes("output_text"));
});
