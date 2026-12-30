import assert from "node:assert/strict";
import fs from "node:fs";
import https from "node:https";
import path from "node:path";
import { test } from "node:test";
import { hash } from "./proposal-contract.mjs";
import { authenticate } from "./trace-auth.mjs";
import { captureDigest, traceFixture } from "./trace-fixture.mjs";

test("requalification replays full metered v4 receipts without network and requires independent provenance", async t => {
  const post = t.mock.method(https, "request", () => assert.fail("unexpected network"));
  const { directory, pins, plan, responses } = await traceFixture(t, (candidate, packet, i) => {
    if (!i) candidate.concepts[0].terms.push("purple balloons");
  });
  const result = authenticate(directory, pins);
  assert.deepEqual(result.blockers, []);
  assert.deepEqual(result.plan, plan);
  assert.equal(result.candidateSha256, pins.candidateSha256);
  assert.deepEqual(result.responses, responses);
  assert.equal(result.accounting.reported, plan.packets.length);
  assert.equal(result.accounting.unknownCost, 0);
  assert.equal(result.responses[0].quarantine.code, "unsupported-label");
  assert.equal(result.discoveries[0].concepts[0].terms.at(-1), "purple balloons");
  assert.equal(result.responses[0].textSha256, hash(JSON.stringify(result.discoveries[0])));
  const blocked = authenticate(directory, { ...pins, debugRecipientSha256: undefined });
  assert.equal(blocked.plan, null);
  assert.equal(blocked.candidateSha256, null);
  assert.deepEqual(blocked.blockers, ["missing-debug-recipient-fingerprint", "unverified-historical-candidate"]);
  assert.deepEqual(blocked.responses, responses);
  for (const key of ["captureSha256", "ledgerSha256", "candidateSha256", "planSha256", "debugRecipientSha256"])
    assert.throws(() => authenticate(directory, { ...pins, [key]: hash("wrong") }), undefined, key);
  for (const patch of [{ runId: "99" }, { revision: "f".repeat(40) }])
    assert.throws(() => authenticate(directory, { ...pins, ...patch }), /Wrong historical run/);
  assert.equal(post.mock.callCount(), 0);
});

test("missing, changed, reordered or substituted private traces cannot supply an offline discovery", async t => {
  const { directory, pins } = await traceFixture(t);
  const first = path.join(directory, "000.json"), second = path.join(directory, "001.json");
  const original = fs.readFileSync(first);
  fs.unlinkSync(first);
  assert.throws(() => authenticate(directory, pins), /Missing/);
  fs.symlinkSync(second, first);
  assert.throws(() => authenticate(directory, pins), /Unsafe trace/);
  fs.unlinkSync(first);
  fs.copyFileSync(second, first);
  assert.throws(() => authenticate(directory, pins), /Changed decoded/);
  fs.writeFileSync(first, original + "\n");
  assert.throws(() => authenticate(directory, pins), /Noncanonical/);
  for (const edit of [
    row => row.profile.mode = "mock",
    row => row.index++,
    row => row.runId = "1234",
    row => row.request.body.instructions += " ",
    row => row.provider.usage.input_tokens++,
    row => row.checkpoint.entry.usage.total_tokens++,
    row => row.checkpoint.accounting.attempts++,
    row => row.checkpoint.entry.candidateSha256 = hash("bad"),
    row => row.reservation.reservedMicroUsd++,
    row => row.packet.digest = hash("bad"),
    row => row.decision = "plan-complete",
    row => row.disposition = "quarantined",
    row => row.responseBase64 = JSON.parse(fs.readFileSync(second)).responseBase64,
  ]) {
    const trace = JSON.parse(original);
    edit(trace);
    fs.writeFileSync(first, JSON.stringify(trace));
    assert.throws(() => authenticate(directory, pins), /Changed decoded/);
  }
  // Updating a local capture checksum cannot replace historical receipts.
  assert.throws(() => authenticate(directory, { ...pins, captureSha256: captureDigest(directory) }));
  fs.writeFileSync(first, original);
  const file = path.join(directory, "context.json");
  const shared = JSON.parse(fs.readFileSync(file));
  shared.context.packets[0].evidence[0].sha256 = hash("different SDK");
  fs.writeFileSync(file, JSON.stringify(shared));
  assert.throws(() => authenticate(directory, { ...pins, captureSha256: captureDigest(directory) }), /stale SDK/);
});
