import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { generateKeyPairSync } from "node:crypto";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { approved, fixture, inputs, live, small, now } from "./factory-fixture.mjs";
import { load as yaml } from "js-yaml";
import { makePlan, replayPlan } from "./factory-plan.mjs";
import { hash } from "./proposal-contract.mjs";

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 3072 });
const debug = { ...live, KNOWLEDGE_DEBUG: "true",
  KNOWLEDGE_DEBUG_PUBLIC_KEY: publicKey.export({ format: "der", type: "spki" }).toString("base64") };
const one = { ...small, packets: small.packets.slice(0, 1) };
const cli = (...args) => execFileSync(process.execPath, ["scripts/manual/factory-debug.mjs", ...args],
  { encoding: "utf8", env: {}, stdio: "pipe" });
function decrypt(directory) {
  const key = path.join(directory, "private.pem");
  fs.writeFileSync(key, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  const target = path.join(directory, "private");
  cli("decrypt", path.join(directory, "debug"), key, target);
  return target;
}
const read = (dir, name) => JSON.parse(fs.readFileSync(path.join(dir, name + ".json")));

test("opaque reasoning stays out of public artifacts and malformed prefixes stop with known billing", async t => {
  const sol = { ...debug, CLAIM_CONTRACT: "claim-v2", MODEL: "gpt-6.2-sol",
    REASONING: "medium", RATE: "5000,10000,2000000" };
  const logs = [];
  t.mock.method(console, "log", line => logs.push(line));
  for (const malformed of [false, true]) {
    const run = fixture(t, { mutate(response) {
      response.reasoning = { effort: "medium" };
      response.output.unshift({ type: "reasoning", summary: [], encrypted_content: "opaque-fixture",
        content: malformed ? [{ type: "reasoning_text", text: "visible-fixture" }] : [] });
    } });
    const result = run.run(approved(one, sol), one);
    if (malformed) await assert.rejects(result, /rejected-response/);
    else assert.doesNotMatch(JSON.stringify(await result), /opaque-fixture|encrypted_content/);
    const ledger = read(run.directory, "ledger");
    assert.equal(ledger.entries[0].estimatedMicroUsd, 11000);
    assert.equal(ledger.failure?.reason, malformed ? "invalid-reasoning-envelope" : undefined);
    const replay = JSON.parse(cli("replay", decrypt(run.directory)));
    assert.equal(replay.decision, malformed ? "stop-invalid-reasoning-envelope" : "plan-complete");
    assert.equal(replay.predicate, malformed ? "output.reasoning" : null);
    assert.doesNotMatch(JSON.stringify([logs, replay, ledger, read(run.directory, "checkpoint")]),
      /opaque-fixture|visible-fixture|encrypted_content/);
  }
});

function unsupported(d) {
  const item = d.output[0].content[0];
  const candidate = JSON.parse(item.text);
  candidate.concepts[0].terms = ["purple balloons"];
  item.text = JSON.stringify(candidate);
}
function truncated(d) {
  d.status = "incomplete";
  d.incomplete_details = { reason: "max_output_tokens" };
  Object.assign(d.usage, { output_tokens: 4096, total_tokens: 5096, output_tokens_details: { reasoning_tokens: 77 } });
  d.output[0].content[0].text = "private partial output";
}
for (const [name, mutate, predicate, pointer, options = {}] of [
  ["completed", () => {}, null],
  ["truncated", truncated, "response.status", "/status"],
  ["details only", d => d.incomplete_details = { reason: "max_output_tokens" }, "response.incomplete_details", "/incomplete_details"],
  ["provider error", d => d.error = { code: "fixture-error" }, "response.error", "/error"],
  ["bad item status", d => d.output[0].status = "incomplete", "output.status", "/output/0/status"],
  ["schema", d => d.output[0].content[0].text = "{}", "invalid-domain-shape", "/version"],
  ["refused", d => d.output[0].content = [{ type: "refusal", refusal: "private refusal" }], "content.type", "/output/0/content/0/type"],
  ["extra output", d => d.output.push({ type: "reasoning" }), "output.count", "/output"],
  ["malformed envelope", () => {}, "response.json", "", { raw: "{invalid-private" }],
  ["malformed candidate", d => d.output[0].content[0].text = "{invalid-private", "candidate.json", ""],
  ["meter mismatch", d => d.usage.total_tokens++, "usage.total", "/usage/total_tokens"],
  ["unsupported", unsupported, "unsupported-label", "/concepts/0/terms/0"],
  ["http", () => {}, "http.status", "", { status: 429 }],
  ["connection", () => {}, "transport.connection", "", { disconnect: true }],
]) test("private exact trace and offline replay: " + name, async t => {
  let raw;
  const run = fixture(t, { ...options, mutate(d) { mutate(d); raw = options.raw ?? JSON.stringify(d); } });
  const logs = [];
  t.mock.method(console, "log", line => logs.push(line));
  const result = run.run(approved(one, debug), one);
  if (["completed", "malformed candidate", "unsupported", "schema"].includes(name)) await result;
  else await assert.rejects(result);
  assert.equal(run.calls.length, 1);
  const encrypted = path.join(run.directory, "debug");
  assert.deepEqual(fs.readdirSync(encrypted).sort(), ["000.jwe", "context.jwe"]);
  const publicData = logs.join("") + fs.readdirSync(encrypted).map(file => fs.readFileSync(path.join(encrypted, file), "utf8")).join("");
  assert.doesNotMatch(publicData, /purple balloons|private|synthetic-test-only|never-log|instructions|output_text|req-fixture/);
  const folder = decrypt(run.directory);
  const trace = read(folder, "000");
  assert.deepEqual(trace.request.body, run.calls[0]);
  assert.equal(trace.packet.requestSha256, hash(run.calls[0]));
  assert.equal(trace.checkpoint.accounting.attempts, 1);
  assert.equal(trace.checkpoint.accounting.reservedMicroUsd, trace.packet.boundMicroUsd);
  assert.doesNotMatch(JSON.stringify(trace), /synthetic-test-only|never-log|Bearer /);
  if (!options.disconnect) {
    assert.equal(trace.http.requestId, "req-fixture");
    assert.equal(Buffer.from(trace.responseBase64, "base64").toString(), raw);
  }
  if (name === "provider error") assert.equal(trace.provider.errorCode, "fixture-error");
  if (name === "completed") {
    assert.deepEqual(trace.provider.outputs, [{ type: "message", status: "completed", count: 1, types: ["output_text"] }]);
    for (const stage of ["packet.selected", "dispatch", "usage.metered", "candidate.schema", "domain.merge", "outcome.checkpointed"])
      assert(trace.stages.includes(stage));
  }
  if (name === "truncated") {
    assert.equal(trace.provider.usage.output_tokens_details.reasoning_tokens, 77);
    assert.equal(trace.provider.incomplete_details.reason, "max_output_tokens");
    assert.equal(trace.provider.texts[0], "private partial output");
    assert.equal(trace.failure.actual, "incomplete");
    assert.equal(trace.failure.expected, "completed");
  }
  assert.equal(trace.failure?.predicate ?? null, predicate);
  if (predicate) assert.equal(trace.failure.path, pointer);
  const replay = JSON.parse(cli("replay", folder));
  assert.equal(replay.predicate, predicate);
  assert.equal(replay.disposition, trace.disposition);
  assert.equal(JSON.parse(logs.at(-1)).predicate, predicate);
});

test("quarantine continues once, second packet stops, remaining inventory unsent", async t => {
  const run = fixture(t, { mutate: (d, n) => n === 1 ? unsupported(d) : truncated(d) });
  await assert.rejects(run.run(approved(inputs, debug), inputs), /rejected-response/);
  const folder = decrypt(run.directory);
  assert.equal(run.calls.length, 2);
  const first = read(folder, "000"), second = read(folder, "001");
  assert.equal(first.decision, "continue-quarantined");
  assert.equal(first.failure.actual, "purple balloons");
  assert.equal(second.checkpoint.accounting.outputTokens, 4696);
  assert.equal(second.checkpoint.pending, inputs.packets.length - 2);
  assert.equal(second.decision, "stop-refusal-or-incomplete");
  const replay = cli("replay", folder).trim().split("\n").map(s => JSON.parse(s));
  assert.deepEqual(replay.map(r => r.predicate), ["unsupported-label", "response.status"]);
  for (const name of ["checkpoint", "diagnostic", "ledger"])
    assert.doesNotMatch(JSON.stringify(read(run.directory, name)), /purple balloons|private partial output|never-log|req-fixture/);
});

test("missing key, malformed key, unapproved recipient or unavailable capture stops before sending", async t => {
  const run = fixture(t);
  const env = approved(one, debug);
  for (const patch of [{ KNOWLEDGE_DEBUG_PUBLIC_KEY: "" }, { KNOWLEDGE_DEBUG_PUBLIC_KEY: "invalid" },
    { KNOWLEDGE_DEBUG: "false" }, { INPUT_DIGEST: approved(one).INPUT_DIGEST }])
    await assert.rejects(run.run({ ...env, ...patch }, one));
  fs.mkdirSync(path.join(run.directory, "debug"));
  await assert.rejects(run.run(env, one));
  assert.equal(run.calls.length, 0);
});

test("reflected credentials are withheld even on malformed or incomplete output", async t => {
  for (const options of [
    { raw: "malformed " + live.OPENAI_API_KEY },
    { mutate(d) { truncated(d); d.output[0].content[0].text = "\\u0073ynthetic-test-only"; } },
    { mutate(d) { d.output[0].content[0].text = live.OPENAI_API_KEY; } },
  ]) {
    const run = fixture(t, options);
    await run.run(approved(one, debug), one).catch(error => assert.equal(error.message, "rejected-response"));
    const folder = decrypt(run.directory);
    const trace = read(folder, "000");
    assert(trace.withheld && !trace.provider && !trace.responseBase64);
    assert.doesNotMatch(JSON.stringify(trace), /synthetic-test-only|ynthetic-test-only|never-log/);
    assert.throws(() => cli("replay", folder));
  }
});

test("authenticated capture rejects a changed tag before writing plaintext", async t => {
  const run = fixture(t);
  await run.run(approved(one, debug), one);
  const file = path.join(run.directory, "debug/000.jwe");
  const parts = fs.readFileSync(file, "utf8").split(".");
  parts[4] = (parts[4][0] === "a" ? "b" : "a") + parts[4].slice(1);
  fs.writeFileSync(file, parts.join("."));
  assert.throws(() => decrypt(run.directory));
  assert.deepEqual(fs.readdirSync(path.join(run.directory, "private")), []);
});

test("debug off has identical artifacts and debug plans still replay without keys", async t => {
  const baseline = fixture(t), off = fixture(t), enabled = fixture(t);
  const disabled = { ...live, KNOWLEDGE_DEBUG: "false" };
  assert.deepEqual(makePlan(one, disabled, now), makePlan(one, live, now));
  assert.deepEqual(await baseline.run(approved(one), one), await off.run(approved(one, disabled), one));
  for (const name of ["ledger", "checkpoint"]) assert.deepEqual(read(baseline.directory, name), read(off.directory, name));
  assert(!fs.existsSync(path.join(off.directory, "debug")));
  const { plan, responses } = await enabled.run(approved(one, debug), one);
  assert.deepEqual(replayPlan(one, plan, responses).plan, plan);
  assert.deepEqual(enabled.calls, baseline.calls);
});

test("keyless local mock uses private files, hosted workflow only uploads encrypted traces on opt-in", async t => {
  const config = { MODE: "mock", GENERATION: "full", KNOWLEDGE_DEBUG: "true",
    REVIEWED_REVISION: live.REVIEWED_REVISION, GITHUB_RUN_ID: "10" };
  const run = fixture(t);
  await run.run(approved(one, config), one);
  const folder = path.join(run.directory, "debug");
  assert.equal(fs.statSync(folder).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(folder, "000.json")).mode & 0o777, 0o600);
  assert.equal(JSON.parse(cli("replay", folder)).disposition, "received");
  assert.equal(run.calls.length, 0);
  const workflow = yaml(fs.readFileSync(".github/workflows/knowledge-propose.yml", "utf8"));
  const input = workflow.on.workflow_dispatch.inputs.debug;
  assert.equal(input.default, false);
  assert.equal(input.type, "boolean");
  const step = workflow.jobs.propose.steps.find(s => s.with?.name === "knowledge-debug");
  assert.equal(step.if, "always() && inputs.debug");
  assert.equal(step.with.path, "knowledge-candidates/debug/*.jwe");
});
