// Only the live step imports this module. No SDK client, cookie jar, shared
// connection, redirect handling, retry middleware or configurable endpoint.
import assert from "node:assert/strict";
import fs from "node:fs";
import https from "node:https";
import { endpoint, envelope, hash, limits, meter, prepare } from "./proposal-contract.mjs";

function post(body, key, send, signal) {
  return new Promise((resolve, reject) => {
    const req = send(endpoint, {
      method: "POST", agent: false, signal,
      headers: {
        Authorization: "Bearer " + key, "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(body), "Accept-Encoding": "identity",
      },
    }, res => {
      if (res.statusCode !== 200 || !/^application\/json(?:;|$)/i.test(res.headers["content-type"])) {
        res.destroy();
        reject(Error("provider"));
        return;
      }
      const chunks = [];
      let size = 0;
      res.on("error", reject);
      res.on("aborted", () => reject(Error("incomplete")));
      res.on("data", chunk => {
        size += chunk.length;
        if (size > limits.responseBytes) {
          res.destroy();
          reject(Error("oversized"));
        } else chunks.push(chunk);
      });
      res.on("end", () => {
        if (res.complete) resolve(Buffer.concat(chunks));
        else reject(Error("incomplete"));
      });
    });
    req.on("error", reject);
    req.end(body);
  });
}

export function checkApproval({ profile, digest, revision }, env) {
  assert(profile.mode === "live" && env.GITHUB_EVENT_NAME === "workflow_dispatch");
  assert(env.GITHUB_REPOSITORY === "anikitenko/fdo-sdk" && env.GITHUB_REF === "refs/heads/main");
  assert(env.GITHUB_WORKFLOW_REF === "anikitenko/fdo-sdk/.github/workflows/knowledge-propose.yml@refs/heads/main");
  assert(env.GITHUB_WORKFLOW_SHA === revision && env.GITHUB_ACTIONS === "true");
  assert(env.GITHUB_SHA === revision && env.REVIEWED_REVISION === revision && env.MAIN_HEAD === revision);
  assert(digest === env.INPUT_DIGEST && env.GITHUB_RUN_ATTEMPT === "1");
  const runId = env.GITHUB_RUN_ID;
  assert(/^[1-9]\d{0,19}$/.test(runId) && env.KNOWLEDGE_APPROVAL === runId + ":" + digest);
  const key = env.OPENAI_API_KEY;
  assert(typeof key === "string" && /^[!-~]{16,512}$/.test(key));
}

// JSON.parse silently keeps the last occurrence of a key. Check the already
// syntax-validated envelope for ambiguous fields, including escaped spellings.
// Text inside a string (in particular the proposal) is opaque to this scan.
function parseReceipt(bytes) {
  const json = new TextDecoder("utf8", { fatal: true, ignoreBOM: true }).decode(bytes);
  const response = JSON.parse(json);
  const objects = [];
  let field;
  for (const match of json.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}]/g)) {
    const [token] = match;
    if (token === "{") objects.push(new Set());
    else if (token === "}") objects.pop();
    else if (token.endsWith(":")) {
      const key = JSON.parse(token.slice(0, -1));
      const keys = objects.at(-1);
      assert(!keys.has(key));
      keys.add(key);
      if (objects.length === 1) field = key;
      if (objects.length === 2 && field === "usage" && ["input_tokens", "output_tokens", "total_tokens"].includes(key)) {
        // A fractional count can round to a safe integer during JSON.parse.
        const count = /\s*\d+\s*[,}]/y;
        count.lastIndex = match.index + token.length;
        assert(count.test(json));
      }
    }
  }
  return response;
}

// A reflected secret must never reach a checkpoint. Check the literal text
// and printable JSON escapes even when the proposal itself is malformed.
function echoesKey(text, key) {
  return text.includes(key) || text.replace(/\\(u[\da-fA-F]{4}|["\\/])/g, (_, escape) =>
    escape.length === 1 ? escape : String.fromCharCode(parseInt(escape.slice(1), 16))).includes(key);
}

// The caller claims the attempt first. Return only a bounded, completed,
// metered receipt. Candidate syntax and SDK semantics belong to collection.
export async function collectApproved(request, env, send = https.request, timeout = AbortSignal.timeout) {
  checkApproval(request, env);
  const { profile, body } = request;
  const key = env.OPENAI_API_KEY;
  const signal = timeout(profile.limits.timeoutMs);
  let outcome = "transport-error";
  let reason = "transport";
  let billing = { usage: null, estimatedMicroUsd: null };
  try {
    const bytes = await post(JSON.stringify(body), key, send, signal);
    assert(!signal.aborted);
    outcome = "rejected-response";
    reason = "invalid-provider-json";
    const response = parseReceipt(bytes);
    // Preserve credible token counts even if the response exceeds its budget.
    const { input_tokens, output_tokens, total_tokens } = response.usage ?? {};
    if ([input_tokens, output_tokens, total_tokens].every(n => Number.isSafeInteger(n) && n >= 0) &&
      input_tokens + output_tokens === total_tokens) {
      billing.usage = { input_tokens, output_tokens, total_tokens };
    }
    reason = "unexpected-model-or-tier";
    assert(response.object === "response" && response.model === profile.model && response.service_tier === "default");
    reason = "invalid-or-over-budget-usage";
    billing = meter(profile, response.usage);
    reason = "refusal-or-incomplete";
    assert(response.status === "completed" && response.error === null && response.incomplete_details === null);
    assert(Array.isArray(response.output));
    const [message] = response.output;
    assert(response.output.length === 1 && message.type === "message" && message.role === "assistant" &&
      message.status === "completed" && Array.isArray(message.content) && message.content.length === 1);
    const [content] = message.content;
    assert(content.type === "output_text" && typeof content.text === "string");
    reason = "invalid-or-oversized-candidate";
    assert(Buffer.byteLength(content.text) <= profile.limits.candidateBytes);
    if (echoesKey(content.text, key))
      return { withheld: true, textSha256: hash(content.text), ...billing };
    return { text: content.text, ...billing };
  } catch {
    // Errors may echo headers or private provider payloads.
    throw Object.assign(Error(signal.aborted ? "timeout" : outcome), { billing, reason });
  }
}

// Historical pilot protocol. Keep its one-shot validation semantics isolated
// from the factory's independent per-domain content decisions.
export async function sendApproved(request, env, validate, send, timeout) {
  const { text, usage, estimatedMicroUsd } = await collectApproved(request, env, send, timeout);
  const billing = { usage, estimatedMicroUsd };
  let reason = "invalid-or-oversized-candidate";
  try {
    const data = JSON.parse(text);
    assert(JSON.stringify(data) === text.replace(/"[^"]*"|\s+/g, s => s.startsWith('"') ? s : ""));
    reason = "invalid-shape-or-reference";
    return { candidate: validate(data), ...billing };
  } catch {
    throw Object.assign(Error("rejected-response"), { billing, reason });
  }
}

export async function propose(context, env, send, timeout) {
  assert(typeof send === "function" && send !== https.request, "Historical protocol requires a test double");
  const request = prepare(context, env);
  checkApproval(request, env);
  // Claim before opening the socket. Never remove on ambiguous failure.
  fs.writeFileSync("knowledge-candidates/attempt", env.GITHUB_RUN_ID, { flag: "wx", mode: 0o600 });
  const { candidate, usage } = await sendApproved(request, env, data => data, send, timeout);
  try {
    return envelope(request, candidate, env.GITHUB_RUN_ID, usage);
  } catch {
    throw Object.assign(Error("rejected-response"), { billing: meter(request.profile, usage) });
  }
}
