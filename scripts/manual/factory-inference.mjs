// No package dependencies or runtime imports. The protected job receives only
// the public, digest-bound inputs. Never pass provider credentials to gh.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { mockDomain } from "../lib/knowledge-domain.mjs";
import { ledgerFor, makePlan, maxCheckpointBytes, requestProfile } from "./factory-plan.mjs";
import { collectReceipt, receiptEntry } from "./factory-receipts.mjs";
import { collectionContext } from "./factory-repair.mjs";
import { startDebug } from "./factory-debug.mjs";
import { hash } from "./proposal-contract.mjs";

function mainHead(env) {
  assert(env.GH_TOKEN && env.RUNNER_TEMP);
  return execFileSync("gh", ["api", "repos/anikitenko/fdo-sdk/git/ref/heads/main", "--jq", ".object.sha"], {
    env: { PATH: env.PATH, HOME: env.RUNNER_TEMP, GH_TOKEN: env.GH_TOKEN,
      GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1" },
    encoding: "utf8", timeout: 10000, stdio: ["ignore", "pipe", "ignore"],
  }).trim();
}

export async function runInference(inputs, env, {
  directory = "knowledge-candidates", now = Date.now, head = mainHead, send, timeout,
} = {}) {
  const started = now();
  const { plan, requests } = makePlan(inputs, env, started);
  const digest = hash(plan);
  assert(digest === env.INPUT_DIGEST);
  const { profile, revision, runId, totals } = plan;
  const live = profile.mode === "live";
  const deadline = Math.min(started + profile.limits.runMs, live ? profile.expires * 1000 : Infinity);
  const transport = live ? await import("./proposal-transport.mjs") : null;
  const approval = { profile, revision, digest };
  if (live) transport.checkApproval(approval, env);
  assert(fs.lstatSync(directory).isDirectory());
  assert(!plan.resume?.blocked.length && totals.requests > 0, "No safe continuation");
  const responses = [...(inputs.checkpoint?.responses ?? [])];
  const context = collectionContext(inputs, plan);
  const startTrace = startDebug(directory, env, plan, context, responses);
  const entries = [];
  let latestLedger;
  const diagnosticOnly = plan.mode === "diagnostic";
  // Diagnostic artifacts contain no candidate fields, including model IDs,
  // even for successful requests. A pointer contains only trusted schema keys.
  const records = [];
  function record(index, entry, error) {
    const { domain, digest: packetSha256, requestSha256 } = plan.packets[index];
    const { usage, estimatedMicroUsd, status, textSha256, candidateSha256 } = entry;
    records.push({ domain, packetSha256, requestSha256, status, usage, estimatedMicroUsd,
      ...(error && { error }), ...(textSha256 && { textSha256, withheld: true }),
      ...(candidateSha256 && { candidateSha256 }) });
  }
  const write = (name, data) => {
    const bytes = JSON.stringify(data);
    assert(Buffer.byteLength(bytes) <= maxCheckpointBytes);
    const temp = path.join(directory, name + ".tmp");
    fs.writeFileSync(temp, bytes, { flag: "wx", mode: 0o600, flush: true });
    fs.renameSync(temp, path.join(directory, name + ".json"));
  };
  const checkpoint = (failure, status = "incomplete") => {
    const ledger = ledgerFor(plan, entries, status, failure);
    latestLedger = ledger;
    // The checkpoint is the atomic recovery unit. The ledger is a public
    // accounting view. An attempted slot is always claimed before the POST.
    write("checkpoint", { version: "checkpoint-v1", plan, ledger, responses });
    write("ledger", ledger);
    if (diagnosticOnly || records.length) {
      const report = { version: "domain-diagnostic-v2", untrusted: true, promotable: false,
        runId, revision, mode: plan.mode, planSha256: digest, status, accounting: ledger.accounting,
        ...(failure && { failure }), records };
      write("diagnostic", report);
      return report;
    }
  };
  fs.writeFileSync(path.join(directory, "attempt"), digest, { flag: "wx", mode: 0o600 });
  checkpoint();
  let reserved = 0, finalProbe;
  for (let i = responses.length; i < requests.length; i++) {
    const { domain, body } = requests[i];
    const packet = plan.packets[i];
    assert(hash(body) === packet.requestSha256 && hash(plan) === digest);
    reserved += packet.boundMicroUsd;
    assert(entries.length < totals.requests && reserved <= totals.boundMicroUsd && reserved <= profile.maxMicroUsd);
    try {
      assert(now() < deadline, "Expired");
      if (live) {
        transport.checkApproval(approval, env);
        assert(head(env) === revision, "Main moved");
      }
      assert(now() < deadline, "Expired");
    } catch (error) {
      const reason = ["Expired", "Main moved"].includes(error.message) ? error.message : "approval-or-head-check";
      checkpoint({ domain, reason });
      throw Error(reason);
    }
    const entry = { domain, requestSha256: packet.requestSha256, status: "attempted",
      usage: null, estimatedMicroUsd: null };
    entries.push(entry);
    checkpoint();
    const scoped = requestProfile(plan, i);
    const probe = startTrace?.(i, requests[i], scoped, latestLedger);
    try {
      const remaining = deadline - now();
      assert(remaining > 0);
      scoped.limits.timeoutMs = Math.min(scoped.limits.timeoutMs, remaining);
      const result = live
        ? await transport.collectApproved({ ...approval, profile: scoped, body, plan, index: i }, env, send, timeout, probe)
        : { text: JSON.stringify(mockDomain(inputs.packets[i])), usage: null, estimatedMicroUsd: 0 };
      Object.assign(entry, { usage: result.usage, estimatedMicroUsd: result.estimatedMicroUsd });
      if (probe && !live) probe.data.mock = result;
      const receipt = collectReceipt(context, requests[i], result, responses, probe);
      Object.assign(entry, receiptEntry(receipt));
      responses.push(receipt);
      if (receipt.quarantine || diagnosticOnly) record(i, entry, receipt.quarantine);
    } catch (error) {
      // No exception resumes collection. Preserve known billing and stop.
      const outcome = ["timeout", "rejected-response", "transport-error"].includes(error.message)
        ? error.message : "stopped";
      const reason = ["transport", "invalid-provider-json", "unexpected-model-or-tier", "invalid-or-over-budget-usage",
        "invalid-reasoning-envelope", "refusal-or-incomplete", "invalid-or-oversized-candidate"]
        .includes(error.reason) ? error.reason : outcome;
      if (error.billing) Object.assign(entry, error.billing);
      entry.status = outcome;
      if (diagnosticOnly) record(i, entry, { phase: outcome === "rejected-response" ? "response" : "transport", code: reason });
      checkpoint({ domain, reason });
      probe?.finish(latestLedger, "stop-" + reason);
      throw Error(outcome);
    }
    if (now() >= deadline) {
      checkpoint({ domain, reason: "Expired" });
      probe?.finish(latestLedger, "stop-expired");
      throw Error("Expired");
    }
    checkpoint();
    if (i + 1 < requests.length) probe?.finish(latestLedger,
      entry.status === "quarantined" ? "continue-quarantined" : "continue-received");
    else finalProbe = probe;
  }
  assert(responses.length === plan.packets.length && entries.length === totals.requests && reserved === totals.boundMicroUsd);
  const diagnostic = checkpoint(null, "received");
  finalProbe?.finish(latestLedger, "plan-complete");
  return diagnosticOnly ? { diagnostic } : { plan, responses };
}
