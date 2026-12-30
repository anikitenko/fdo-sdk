// One local experiment, never a hosted run, continuation or source candidate.
// Only the dispatch CLI has access to Keychain. Inventory and evaluation load
// the SDK and its dependencies in separate, credential-free processes.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { claimInstructions, domainSchema } from "../lib/knowledge-domain.mjs";
import { Probe, startDebug } from "./factory-debug.mjs";
import { ledgerFor } from "./factory-plan.mjs";
import { collectReceipt, domainCandidateBytes, receiptEntry } from "./factory-receipts.mjs";
import { cost, endpoint, hash, limits, responseBody } from "./proposal-contract.mjs";
import { assertLocalProcess, collectLocal, parseProvider } from "./proposal-transport.mjs";

const checkout = fs.realpathSync(fileURLToPath(new URL("../../", import.meta.url)));
const rawHash = bytes => createHash("sha256").update(bytes).digest("hex");
const validityMs = 15 * 60 * 1000;
const rateKeys = ["input", "cached", "write30m", "write12h", "output"];

function location(directory) {
  const root = fs.realpathSync(directory);
  const stat = fs.lstatSync(root);
  assert(stat.isDirectory() && stat.uid === process.getuid() && !(stat.mode & 0o077));
  assert(root !== checkout && !root.startsWith(checkout + path.sep));
  return root;
}
function write(root, file, data) {
  fs.writeFileSync(path.join(root, file), JSON.stringify(data), { mode: 0o600, flag: "wx", flush: true });
}
function read(root, file, sha) {
  const name = path.join(root, file);
  const stat = fs.lstatSync(name);
  assert(stat.isFile() && stat.uid === process.getuid() && !(stat.mode & 0o077) && stat.size <= 1024 * 1024);
  const bytes = fs.readFileSync(name);
  if (sha !== undefined) assert(rawHash(bytes) === sha);
  const result = JSON.parse(bytes);
  assert(hash(result) === rawHash(bytes));
  return result;
}

// Seal all Standard rates in picoUSD/token, including fractional nanoUSD.
// Reserve at the highest rounded-up rate, without assuming any cache hits.
export function localPlan(root, evidence, rates, issuedAt) {
  const { revision, sourceSha256, contractSha256, packet } = evidence;
  assert.match(revision, /^[a-f0-9]{40}$/);
  for (const digest of [sourceSha256, contractSha256, packet.digest]) assert.match(digest, /^[a-f0-9]{64}$/);
  const { digest: expected, ...content } = packet;
  assert(hash(content) === expected, "Stale SDK packet");
  assert(Number.isSafeInteger(issuedAt) && issuedAt > 0);
  assert.deepEqual(Object.keys(rates), rateKeys);
  assert(Object.values(rates).every(r => Number.isSafeInteger(r) && r > 0 && r <= 1_000_000_000));
  const { input, cached, write30m, write12h, output } = rates;
  assert(cached <= input && input <= write30m && write30m <= write12h);
  const profile = { mode: "live", model: "gpt-6-luna", standardPicoUsd: rates,
    inputNanoUsd: Math.ceil(write12h / 1000), outputNanoUsd: Math.ceil(output / 1000),
    limits: { ...limits, requestBytes: 57344, candidateBytes: domainCandidateBytes, outputTokens: 4096,
      ceilingMicroUsd: 1_000_000 }, expiresAt: issuedAt + validityMs };
  const body = responseBody(profile, packet, claimInstructions, "sdk_domain_v3", domainSchema(packet));
  const bytes = Buffer.byteLength(JSON.stringify(body));
  const inputTokens = bytes + 8192, outputTokens = profile.limits.outputTokens;
  assert(bytes <= profile.limits.requestBytes && inputTokens <= 65536);
  profile.limits.inputTokens = inputTokens;
  const boundMicroUsd = cost(profile, { input_tokens: inputTokens, output_tokens: outputTokens });
  assert(boundMicroUsd <= profile.limits.ceilingMicroUsd);
  profile.boundMicroUsd = boundMicroUsd;
  const { domain, digest } = packet;
  const packets = [{ domain, digest, bytes, requestSha256: hash(body), inputTokens, outputTokens, boundMicroUsd }];
  const plan = { version: "local-qualification-v1", mode: "local-qualification", promotable: false,
    runId: "local-" + hash([root, issuedAt]), issuedAt, revision, sourceSha256, contractSha256,
    endpoint, profile, debug: "private-local", packets, totals: { requests: 1, inputTokens, outputTokens, boundMicroUsd } };
  return { plan, request: { domain, digest, body } };
}

export function detailedCharge(profile, usage) {
  const { input_tokens: i, output_tokens: o, input_tokens_details: details, output_tokens_details: output } = usage;
  const { cached_tokens: c, cache_write_tokens: w, cache_write_tokens_details: ttl } = details;
  const { ttl_30m_tokens: short, ttl_12h_tokens: long } = ttl;
  const counts = [i, o, c, w, short, long, output.reasoning_tokens];
  assert(counts.every(n => Number.isSafeInteger(n) && n >= 0));
  assert(i > 0 && o > 0 && i + o === usage.total_tokens && i <= profile.limits.inputTokens &&
    o <= profile.limits.outputTokens && c + w <= i && short + long === w && output.reasoning_tokens <= o);
  const rates = profile.standardPicoUsd;
  const estimatedPicoUsd = (i - c - w) * rates.input + c * rates.cached +
    short * rates.write30m + long * rates.write12h + o * rates.output;
  const estimatedMicroUsd = Math.ceil(estimatedPicoUsd / 1_000_000);
  assert(Number.isSafeInteger(estimatedPicoUsd) && estimatedMicroUsd <= profile.boundMicroUsd);
  return { cachedTokens: c, write30mTokens: short, write12hTokens: long, reasoningTokens: output.reasoning_tokens,
    estimatedPicoUsd, estimatedMicroUsd };
}

function reservation(plan) {
  const { domain, requestSha256 } = plan.packets[0];
  return ledgerFor(plan, [{ domain, requestSha256, status: "attempted", usage: null, estimatedMicroUsd: null }], "reserved");
}

function rebuild(root, digest, evidence) {
  assert.match(digest, /^[a-f0-9]{64}$/);
  const sealed = read(root, "plan.json", digest);
  const rebuilt = localPlan(root, evidence, sealed.profile.standardPicoUsd, sealed.issuedAt);
  assert(hash(rebuilt.plan) === digest);
  return rebuilt;
}

// The test seam has no default credential provider or sender.
export async function qualify(directory, digest, evidence, { keychain, send, now = Date.now }) {
  const transport = send === https.request ? "direct" : "synthetic";
  if (transport === "direct") {
    assertLocalProcess();
    assert(keychain === readKeychain && now === Date.now);
  }
  const root = location(directory);
  const { plan, request } = rebuild(root, digest, evidence);
  const { profile } = plan;
  const inTime = () => now() >= plan.issuedAt && now() + profile.limits.timeoutMs <= profile.expiresAt;
  assert(inTime());
  const reserved = reservation(plan);
  write(root, "attempt.json", reserved); // Exclusive even after a crash or an ambiguous timeout.
  const key = keychain();
  assert(typeof key === "string" && /^[!-~]{16,512}$/.test(key) && !JSON.stringify(request).includes(key));
  const context = { packets: [evidence.packet], retained: [] };
  const start = startDebug(root, { OPENAI_API_KEY: key }, plan, context, []);
  const probe = start(0, request, profile, reserved);
  assert(inTime() && hash(plan) === digest && hash(request.body) === plan.packets[0].requestSha256);
  const entry = { ...reserved.entries[0] };
  let result;
  try {
    result = await collectLocal(plan, request.body, key, send, probe);
  } catch (error) {
    entry.status = ["transport-error", "timeout", "rejected-response"].includes(error.message) ? error.message : "stopped";
    if (error.billing) Object.assign(entry, error.billing);
  }
  if (result) {
    entry.usage = result.usage;
    entry.textSha256 = result.withheld ? result.textSha256 : hash(result.text);
    entry.status = result.withheld || probe.data.withheld ? "withheld" : "completed";
    try { Object.assign(entry, detailedCharge(profile, probe.data.provider.usage)); }
    catch { entry.status = "invalid-usage-details"; }
  }
  const ledger = ledgerFor(plan, [entry], entry.status);
  probe.finish(ledger, "stop-local");
  const receipt = { ...ledger, transport, promotable: false, contextSha256: hash(read(root, "debug/context.json")),
    traceSha256: hash(read(root, "debug/000.json")) };
  write(root, "ledger.json", receipt);
  return receipt;
}

export async function assess(directory, digest, ledgerSha256, evidence, facts, transport = "direct") {
  const root = location(directory);
  const { plan, request } = rebuild(root, digest, evidence);
  assert(plan.sourceSha256 === facts.sourceSha256 && plan.contractSha256 === facts.contractSha256);
  assert.deepEqual(facts.packets.filter(p => p.domain === request.domain), [evidence.packet]);
  assert.match(ledgerSha256, /^[a-f0-9]{64}$/);
  const ledger = read(root, "ledger.json", ledgerSha256);
  assert(ledger.status === "completed" && ledger.transport === transport);
  const { domain, requestSha256 } = plan.packets[0];
  const reserved = reservation(plan);
  assert.deepEqual(read(root, "attempt.json"), reserved);
  const shared = read(root, "debug/context.json", ledger.contextSha256);
  assert.deepEqual(shared, { version: 1, runId: plan.runId, revision: plan.revision, planSha256: digest,
    endpoint, totals: plan.totals, context: { packets: [evidence.packet], retained: [] }, previous: [] });
  const trace = read(root, "debug/000.json", ledger.traceSha256);
  const probe = new Probe({ index: 0, contextSha256: hash(shared), runId: plan.runId, planSha256: digest,
    packet: plan.packets[0], request, profile: plan.profile, reservation: reserved.accounting });
  const { requestId } = trace.http;
  assert(requestId === null || (typeof requestId === "string" && requestId.length <= 256));
  probe.data.http = { status: 200, json: true, requestId };
  for (const stage of ["packet.selected", "request.sealed", "budget.reserved", "attempt.checkpointed",
    "dispatch", "http.headers"]) probe.stage(stage);
  const bytes = Buffer.from(trace.responseBase64, "base64");
  assert(bytes.length <= plan.profile.limits.responseBytes);
  const { text, usage } = parseProvider(bytes, plan.profile, null, probe, probe.data.http);
  assert(!probe.data.withheld);
  const textSha256 = hash(text);
  const entry = { domain, requestSha256, status: "completed", usage, textSha256,
    ...detailedCharge(plan.profile, probe.data.provider.usage) };
  assert.deepEqual(ledger, { ...ledgerFor(plan, [entry], "completed"), transport, promotable: false,
    contextSha256: hash(shared), traceSha256: hash(trace) });
  const checkpoint = { status: "completed", pending: 0, accounting: ledger.accounting, entry };
  probe.stage("outcome.checkpointed");
  assert.deepEqual(trace, { ...probe.data, checkpoint, disposition: "completed", decision: "stop-local" });
  // Exercise the protected collector's canonicalization and redaction offline.
  // The local ledger and report remain separate from the hosted lineage.
  const { contract, evaluateClaims } = await import("../lib/knowledge-claims.mjs");
  const receipt = collectReceipt({ contract, packets: [evidence.packet], retained: [] }, request,
    { text, usage, estimatedMicroUsd: entry.estimatedMicroUsd }, []);
  const receiptSha256 = hash(receipt);
  const report = { version: "local-assessment-v1", transport, contract, promotable: false, planSha256: digest, ledgerSha256,
    domain, packetSha256: request.digest, requestSha256, responseSha256: rawHash(bytes), textSha256,
    receiptSha256, discovery: receiptEntry(receipt) };
  if (receipt.quarantine) return { ...report, rejection: receipt.quarantine };
  const row = { ...receipt, receiptSha256 };
  const { units, coverage, quality, data } = evaluateClaims(facts, [row]);
  const witnesses = data.sources.filter(s => s.kind === "test");
  if (witnesses.length) {
    const { verifyBehavior } = await import("../lib/verify-knowledge-behavior.mjs");
    verifyBehavior(data, facts.sourceSha256);
  }
  return { ...report, units, coverage, quality, data, passingTestCitations: witnesses.map(s => s.id) };
}

function evidenceFor({ packets, sourceSha256, contractSha256 }, domain) {
  const selected = packets.filter(p => p.domain === domain);
  assert(selected.length === 1);
  const revision = execFileSync("/usr/bin/git", ["-C", checkout, "rev-parse", "HEAD"],
    { env: {}, stdio: "pipe", encoding: "utf8", timeout: 5000 }).trim();
  return { revision, sourceSha256, contractSha256, packet: selected[0] };
}

function readKeychain() {
  const bytes = execFileSync("/usr/bin/security",
    ["find-generic-password", "-s", "fdo-sdk-openai-pilot", "-a", "openai", "-w"],
    { env: {}, timeout: 10000, maxBuffer: 1024, stdio: ["ignore", "pipe", "ignore"] });
  try { return bytes.toString("utf8").replace(/\n$/, ""); }
  finally { bytes.fill(0); }
}

async function main([command, directory, arg, last, ...extra]) {
  assert(!extra.length);
  if (command === "dispatch") {
    // Invoke with /usr/bin/env -i and the absolute Node executable. No
    // preloads, TLS debugging, inherited credentials or environment proxies.
    assertLocalProcess();
    assert(last === undefined);
    const root = location(directory);
    const plan = read(root, "plan.json", arg);
    const evidence = JSON.parse(execFileSync(process.execPath,
      [fileURLToPath(import.meta.url), "inventory", plan.packets[0].domain],
      { env: {}, timeout: 60000, stdio: "pipe" }));
    const ledger = await qualify(root, arg, evidence, { keychain: readKeychain, send: https.request });
    console.log(JSON.stringify({ ledgerSha256: hash(ledger), status: ledger.status,
      accounting: ledger.accounting, estimatedPicoUsd: ledger.entries[0].estimatedPicoUsd }));
    if (ledger.status !== "completed") process.exitCode = 1;
    return;
  }
  const { inventory } = await import("../lib/knowledge-inventory.mjs");
  const facts = inventory();
  if (command === "inventory") return console.log(JSON.stringify(evidenceFor(facts, directory)));
  if (command === "plan") {
    const evidence = evidenceFor(facts, arg);
    assert(path.isAbsolute(directory) && /^[1-9]\d{0,9}(,[1-9]\d{0,9}){4}$/.test(last));
    const values = last.split(",").map(Number);
    const rates = Object.fromEntries(rateKeys.map((k, i) => [k, values[i]]));
    const root = path.join(fs.realpathSync(path.dirname(directory)), path.basename(directory));
    assert(!root.startsWith(checkout + path.sep));
    const { plan } = localPlan(root, evidence, rates, Date.now());
    fs.mkdirSync(root, { mode: 0o700 });
    write(location(root), "plan.json", plan);
    console.log(JSON.stringify({ planSha256: hash(plan), plan }));
    return;
  }
  assert(command === "replay");
  const root = location(directory);
  const domain = read(root, "plan.json", arg).packets[0].domain;
  const report = await assess(root, arg, last, evidenceFor(facts, domain), facts);
  const reportSha256 = hash(report);
  const file = "assessment-" + reportSha256 + ".json";
  if (fs.existsSync(path.join(root, file))) read(root, file, reportSha256);
  else write(root, file, report);
  const counts = {};
  for (const { kind, disposition } of report.units ?? []) {
    const row = counts[kind] ??= {};
    row[disposition] = (row[disposition] ?? 0) + 1;
  }
  console.log(JSON.stringify({ reportSha256, domain, responseSha256: report.responseSha256,
    textSha256: report.textSha256, rejection: report.rejection, counts, gaps: report.quality?.gaps }));
  if (report.rejection) process.exitCode = 1;
}

if (import.meta.main) {
  try { await main(process.argv.slice(2)); }
  catch {
    console.error("Local qualification blocked. Check private plan, expiry, reservation and receipts. Never retry an attempted slot.");
    process.exitCode = 1;
  }
}
