// Exercise the provider boundary with an in-memory HTTP stream only.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { test } from "node:test";
import { hash, limits } from "./proposal-contract.mjs";
import { collectApproved, parseProvider, sendApproved } from "./proposal-transport.mjs";
import { Probe } from "./factory-debug.mjs";

const revision = "c".repeat(40);
const repo = "anikitenko/fdo-sdk";
const request = {
  body: { input: "offline" }, revision, digest: hash("offline"),
  profile: { mode: "live", model: "fixture", limits, inputNanoUsd: 125, outputNanoUsd: 500, boundMicroUsd: 155 },
};
const env = {
  GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: repo, GITHUB_REF: "refs/heads/main",
  GITHUB_WORKFLOW_REF: repo + "/.github/workflows/knowledge-propose.yml@refs/heads/main",
  GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_RUN_ID: "76", GITHUB_RUN_ATTEMPT: "1",
  GITHUB_SHA: revision, GITHUB_WORKFLOW_SHA: revision, MAIN_HEAD: revision, REVIEWED_REVISION: revision,
  INPUT_DIGEST: request.digest, KNOWLEDGE_APPROVAL: "76:" + request.digest, OPENAI_API_KEY: "synthetic-receipt-only",
};
const usage = { input_tokens: 1000, output_tokens: 60, total_tokens: 1060 };
const billed = { usage, estimatedMicroUsd: 155 };
const envelope = text => JSON.stringify({
  object: "response", model: "fixture", service_tier: "default", status: "completed",
  error: null, incomplete_details: null, usage,
  output: [{ type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text }] }],
});
function stream(raw, complete = true) {
  return (url, options, respond) => {
    const req = new EventEmitter();
    req.end = () => respond(Object.assign(Readable.from([Buffer.from(raw)]), {
      statusCode: 200, complete, headers: { "content-type": "application/json" },
    }));
    return req;
  };
}

// Synthetic shape of run 52711984462. No provider bytes belong in fixtures.
const profile = { ...request.profile, reasoning: "medium" };
function withReasoning(fields) {
  const response = JSON.parse(envelope("{}"));
  response.reasoning = { effort: profile.reasoning };
  response.output.unshift({ type: "reasoning", id: "rs_fixture", summary: [], ...fields });
  return response;
}
const parse = (response, probe) => parseProvider(Buffer.from(JSON.stringify(response)), profile, null, probe);

test("opaque reasoning metadata never changes final text or metered usage", () => {
  for (const fields of [
    {}, { content: null, encrypted_content: null }, { content: [] },
    { encrypted_content: "opaque-fixture" },
    { content: [], encrypted_content: "opaque-fixture" },
    { status: "completed", content: [], encrypted_content: "opaque-fixture" },
  ]) assert.deepEqual(parse(withReasoning(fields)), { text: "{}", ...billed });
});

test("invalid reasoning fails closed with a distinct, content-free diagnostic after metering", () => {
  for (const fields of [
    { content: [{ type: "reasoning_text", text: "private" }] }, { content: {} }, { content: "" },
    { summary: [{ text: "private" }] }, { summary: false }, { status: "in_progress" },
    { encrypted_content: {} }, { encrypted_content: [] }, { encrypted_content: 42 },
    { encrypted_content: "" }, { encrypted_content: " " }, { id: {} }, { extra: "private" },
  ]) {
    const probe = new Probe();
    assert.throws(() => parse(withReasoning({ content: [], encrypted_content: "opaque-fixture", ...fields }), probe),
      { message: "rejected-response", reason: "invalid-reasoning-envelope", billing: billed });
    assert.equal(probe.data.failure.predicate, "output.reasoning");
    assert.equal(probe.data.failure.path, "/output/0");
    assert.doesNotMatch(JSON.stringify(probe.data.failure), /private|opaque-fixture/);
  }
});

test("an opaque prefix still requires exactly one completed assistant output", () => {
  for (const mutate of [
    r => r.output.pop(), r => r.output.push(r.output[1]), r => r.output.unshift(r.output[0]),
    r => r.output.push({ type: "function_call" }), r => r.output[1].type = "function_call",
    r => r.output[1].role = "tool", r => r.output[1].content.push({ type: "refusal" }),
    r => r.output[1].content = [{ type: "refusal" }], r => r.output[1].status = "incomplete",
    r => r.status = "incomplete", r => r.incomplete_details = { reason: "max_output_tokens" },
  ]) {
    const response = withReasoning({ content: [], encrypted_content: "opaque-fixture" });
    mutate(response);
    assert.throws(() => parse(response), { message: "rejected-response", reason: "refusal-or-incomplete", billing: billed });
  }
  const disabled = withReasoning({ content: [], encrypted_content: "opaque-fixture" });
  disabled.reasoning.effort = "none";
  assert.throws(() => parseProvider(Buffer.from(JSON.stringify(disabled)), { ...profile, reasoning: "none" }),
    /rejected-response/);
});

test("completed receipts preserve exact accounting independently of candidate syntax", async () => {
  for (const text of ["", "{", '{"x":1,"x":2}', '{"n":"{ } \\"key\\": 1"}', "x".repeat(limits.candidateBytes)]) {
    const receipt = await collectApproved(request, env, stream(envelope(text)));
    assert.deepEqual(receipt, { text, ...billed });
  }
  const valid = await sendApproved(request, env, data => data, stream(envelope('{"x":1}')));
  assert.deepEqual(valid, { candidate: { x: 1 }, ...billed });
  await assert.rejects(sendApproved(request, env, data => data, stream(envelope("{"))), /rejected-response/);
});

test("reflected key bytes and JSON escapes leave only a digest and the metered receipt", async () => {
  for (const text of [env.OPENAI_API_KEY, '{"x":"\\u0073ynthetic-receipt-only"}']) {
    const receipt = await collectApproved(request, env, stream(envelope(text)));
    assert.deepEqual(receipt, { withheld: true, textSha256: hash(text), ...billed });
  }
});

test("ambiguous, incomplete, unaffordable and oversized provider receipts stop collection", async () => {
  const raw = envelope("private");
  for (const bad of [
    raw.replace("{", '{"status":"failed",'),
    raw.replace('"output_tokens":', '"output_\\u0074okens":40,"output_tokens":'),
    raw.replace('"text":', '"text":"other","text":'),
    raw.replace('"content":[', '"content":[{"type":"refusal"},'),
    raw.replace('"output_tokens":60', '"output_tokens":60.00000000000000001'),
    raw.replace('"total_tokens":1060', '"total_tokens":1061'),
    raw.replace('"output_tokens":60', '"output_tokens":61').replace('"total_tokens":1060', '"total_tokens":1061'),
    envelope("é".repeat(limits.candidateBytes / 2 + 1)),
  ]) {
    await assert.rejects(collectApproved(request, env, stream(bad)), error => {
      assert.equal(error.message, "rejected-response");
      assert.doesNotMatch(JSON.stringify(error), /private|synthetic-receipt-only/);
      return true;
    });
  }
  await assert.rejects(collectApproved(request, env, stream(raw, false)), /transport-error/);
});
