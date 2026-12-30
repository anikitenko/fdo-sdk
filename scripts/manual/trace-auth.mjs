// Offline, full factory-v4 captures only. The approved ledger binds every
// request, metered receipt and historical disposition. The decoded capture
// digest additionally freezes fields (e.g. HTTP metadata) outside the ledger.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Probe } from "./factory-debug.mjs";
import { ledgerFor, makePlan, requestProfile } from "./factory-plan.mjs";
import { collectReceipt, contextFor, receiptEntry } from "./factory-receipts.mjs";
import { candidateFor } from "./factory-validate.mjs";
import { hash } from "./proposal-contract.mjs";
import { parseProvider } from "./proposal-transport.mjs";
import { generationInputs } from "./review.mjs";

// Run, plan, ledger and candidate digests come from the historical operator
// record. captureSha256 is a local regression pin, not a hosted attestation.
export const luna52604458478 = Object.freeze({
  sdkVersion: "1.16.1", sdkApiVersion: "1.2.0",
  runId: "52604458478", revision: "8c0ad4e7ea092fd8c60aadedcb7125030c4eed15", model: "gpt-6-luna",
  planSha256: "ee1b45880088f6e360dc695648e3843a02776b36a0fdfc52504641c74d0fd819",
  ledgerSha256: "34bae5818af27d25838ed0e181b293901f65fb1aca68e9c35a07dcb678d601e8",
  candidateSha256: "fc4d2d16992e5652725371ef477ca09ef80b63cf3febb848f74d732dfdd94be4",
  captureSha256: "209dc9eede4a8e869a6228009ced79d375449004acb54a1fbea6e8bdad0010bd",
});

function read(directory, name, limit) {
  const file = path.join(directory, name);
  const stat = fs.lstatSync(file);
  assert(stat.isFile() && stat.size <= limit, "Unsafe trace file");
  const bytes = fs.readFileSync(file);
  let data;
  try { data = JSON.parse(bytes); }
  catch { throw Error("Invalid trace JSON"); }
  assert(Buffer.from(JSON.stringify(data)).equals(bytes), "Noncanonical trace JSON");
  return data;
}

// Pins belong to the reviewer. Never obtain them from the capture or a
// derived candidate. No replayed packet, trace or model data supplies a path.
export function authenticate(directory, pins = luna52604458478) {
  const { runId, revision, model, planSha256, ledgerSha256, candidateSha256, captureSha256, debugRecipientSha256 } = pins;
  const origin = { runId, revision, model, planSha256 };
  const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
  assert([planSha256, ledgerSha256, candidateSha256, captureSha256].every(digest), "Missing historical pins");
  assert(fs.lstatSync(directory).isDirectory(), "Unsafe trace directory");
  const shared = read(directory, "context.json", 16 * 1024 * 1024);
  const n = shared.totals.requests;
  assert(Number.isInteger(n) && n > 0 && n <= 128, "Invalid trace count");
  const files = Array.from({ length: n }, (_, i) => String(i).padStart(3, "0") + ".json");
  assert(hash(fs.readdirSync(directory).sort()) === hash([...files, "context.json"]), "Missing or unexpected trace files");
  const traces = files.map(name => read(directory, name, 1024 * 1024));
  const contextSha256 = hash(shared);
  assert(hash([contextSha256, ...traces.map(hash)]) === captureSha256, "Changed decoded capture");
  assert(shared.runId === runId && shared.revision === revision && shared.planSha256 === planSha256, "Wrong historical run");
  const { inputNanoUsd, outputNanoUsd, maxMicroUsd, expires } = traces[0].profile;
  const inputs = generationInputs("full");
  const { plan: rebuilt, requests } = makePlan(inputs, {
    REVIEWED_REVISION: revision, GITHUB_RUN_ID: runId, GENERATION: "full", MODE: "live", MODEL: model,
    RATE: [inputNanoUsd, outputNanoUsd, maxMicroUsd].join(","), EXPIRES: String(expires),
  }, expires * 1000 - 1);
  assert(rebuilt.version === "factory-v4" && rebuilt.mode === "full", "Unsupported historical collection");
  const { endpoint, sourceSha256, contractSha256, previousSha256, inventorySha256, packets, totals } = rebuilt;
  const manifest = { sourceSha256, contractSha256, previousSha256, inventorySha256, packets, totals };
  const context = contextFor(inputs);
  assert(contextSha256 === hash({ version: 1, runId, revision, planSha256, endpoint, totals, context, previous: [] }),
    "Incomplete or stale SDK capture");

  const responses = [], discoveries = [], entries = [], identities = [];
  // The request-only reconstruction has no debug key. Use the independently
  // pinned historical plan ID in the original ledger format and require an
  // exact byte digest match before exposing any discovery.
  const ledger = status => ({ ...ledgerFor(rebuilt, entries, status), digest: planSha256 });
  for (const [index, request] of requests.entries()) {
    const trace = traces[index], packet = packets[index], profile = requestProfile(rebuilt, index);
    const { domain, requestSha256 } = packet;
    const entry = { domain, requestSha256, status: "attempted", usage: null, estimatedMicroUsd: null };
    entries.push(entry);
    const reservation = ledger("incomplete").accounting;
    // Re-run the original parser, transport metering and semantic collector.
    // Compare the entire debug observation, never trust provider.texts alone.
    const probe = new Probe({ index, contextSha256, runId, planSha256, packet, request, profile, reservation });
    for (const stage of ["packet.selected", "request.sealed", "budget.reserved", "attempt.checkpointed",
      "dispatch", "http.headers"]) probe.stage(stage);
    const http = probe.data.http = { status: 200, json: true, requestId: trace.http.requestId };
    assert(http.requestId === null || (typeof http.requestId === "string" && http.requestId.length <= 256));
    const bytes = Buffer.from(trace.responseBase64, "base64");
    assert(bytes.length <= profile.limits.responseBytes, "Oversized response");
    const result = parseProvider(bytes, profile, null, probe, http);
    const receipt = collectReceipt(context, request, result, responses, probe);
    assert(!probe.data.withheld && probe.data.stages.includes("candidate.canonical"), "Withheld or invalid discovery");
    responses.push(receipt);
    identities.push({ domain, digest: packet.digest, requestSha256, textSha256: hash(result.text),
      receiptSha256: hash(receipt), traceSha256: hash(trace), usage: result.usage,
      estimatedMicroUsd: result.estimatedMicroUsd, historical: receiptEntry(receipt) });
    discoveries.push(JSON.parse(result.text));
    Object.assign(entry, { usage: result.usage, estimatedMicroUsd: result.estimatedMicroUsd }, receiptEntry(receipt));
    const last = index === n - 1;
    const { status, pending, accounting } = ledger(last ? "received" : "incomplete");
    const checkpoint = { status, pending: pending.length, accounting, entry };
    const decision = last ? "plan-complete" : receipt.quarantine ? "continue-quarantined" : "continue-received";
    probe.stage("outcome.checkpointed");
    assert(hash(trace) === hash({ ...probe.data, checkpoint, disposition: entry.status, decision }),
      "Changed request, response, or checkpoint at slot " + index);
  }
  const complete = ledger("received");
  assert(hash(complete) === ledgerSha256, "Historical ledger mismatch");
  const result = { origin, manifest, inputs, identities, responses, discoveries,
    accounting: complete.accounting, captureSha256, ledgerSha256 };

  // Debug v1 does not record the hosted recipient fingerprint. Its absence
  // prevents authenticating the full plan and original candidate bytes.
  if (debugRecipientSha256 === undefined)
    return { ...result, plan: null, candidateSha256: null,
      blockers: ["missing-debug-recipient-fingerprint", "unverified-historical-candidate"] };
  assert(digest(debugRecipientSha256), "Invalid public recipient fingerprint");
  const { version, mode, profile, ...rest } = rebuilt;
  const plan = { version, revision, runId, mode, profile, endpoint, debug: debugRecipientSha256, ...rest };
  assert(hash(plan) === planSha256, "Historical plan mismatch");
  assert(hash(candidateFor(inputs, plan, responses)) === candidateSha256, "Historical candidate mismatch");
  return { ...result, plan, candidateSha256, blockers: [] };
}
