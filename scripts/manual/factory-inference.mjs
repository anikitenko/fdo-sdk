// No package dependencies or runtime imports. The protected job receives only
// the public, digest-bound inputs. Never pass provider credentials to gh.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { checkDomainShape, mockDomain } from "../lib/knowledge-domain.mjs";
import { ledgerFor, makePlan, maxCheckpointBytes, requestProfile, verifyPrefix } from "./factory-plan.mjs";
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
  const entries = [];
  const write = (name, data) => {
    const bytes = JSON.stringify(data);
    assert(Buffer.byteLength(bytes) <= maxCheckpointBytes);
    const temp = path.join(directory, name + ".tmp");
    fs.writeFileSync(temp, bytes, { flag: "wx", mode: 0o600, flush: true });
    fs.renameSync(temp, path.join(directory, name + ".json"));
  };
  const checkpoint = (failure, status = "incomplete") => {
    const ledger = ledgerFor(plan, entries, status, failure);
    // The checkpoint is the atomic recovery unit. The ledger is a public
    // accounting view. An attempted slot is always claimed before the POST.
    write("checkpoint", { version: "checkpoint-v1", plan, ledger, responses });
    write("ledger", ledger);
  };
  fs.writeFileSync(path.join(directory, "attempt"), digest, { flag: "wx", mode: 0o600 });
  checkpoint();
  let reserved = 0;
  for (let i = responses.length; i < requests.length; i++) {
    const { domain, digest: packetDigest, body } = requests[i];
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
    try {
      const checked = data => checkDomainShape(body.text.format.schema, data);
      const scoped = requestProfile(plan, i);
      const remaining = deadline - now();
      assert(remaining > 0);
      scoped.limits.timeoutMs = Math.min(scoped.limits.timeoutMs, remaining);
      const result = live
        ? await transport.sendApproved({ ...approval, profile: scoped, body }, env, checked, send, timeout)
        : { candidate: checked(mockDomain(inputs.packets[i])), usage: null, estimatedMicroUsd: 0 };
      const { usage, estimatedMicroUsd, candidate } = result;
      Object.assign(entry, { usage, estimatedMicroUsd });
      const row = { domain, digest: packetDigest, candidate, usage, estimatedMicroUsd };
      const diagnostic = verifyPrefix(inputs, [...responses, row]).get(domain);
      if (diagnostic) row.quarantine = diagnostic;
      responses.push(row);
      Object.assign(entry, { candidateSha256: hash(candidate), status: diagnostic ? "quarantined" : "received" });
    } catch (error) {
      const outcome = ["timeout", "rejected-response", "transport-error", "invalid-domain-claim"].includes(error.message)
        ? error.message : "stopped";
      Object.assign(entry, error.billing, { status: outcome === "invalid-domain-claim" ? "rejected-response" : outcome });
      checkpoint({ domain, reason: error.reason ?? outcome });
      throw Error(outcome);
    }
    if (now() >= deadline) {
      checkpoint({ domain, reason: "Expired" });
      throw Error("Expired");
    }
    checkpoint();
  }
  assert(responses.length === plan.packets.length && entries.length === totals.requests && reserved === totals.boundMicroUsd);
  checkpoint(null, "received");
  return { plan, responses };
}
