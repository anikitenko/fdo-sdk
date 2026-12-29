// Only the live step imports this module. No SDK client, cookie jar, shared
// connection, redirect handling, retry middleware or configurable endpoint.
import assert from "node:assert/strict";
import fs from "node:fs";
import https from "node:https";
import { endpoint, envelope, limits, meter, prepare } from "./proposal-contract.mjs";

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

// Both proposal formats share authorization, TLS, strict Responses parsing,
// accounting and sanitization. Callers claim the attempt before this operation.
export async function sendApproved(request, env, validate, send = https.request, timeout = AbortSignal.timeout) {
  checkApproval(request, env);
  const { profile, body } = request;
  const signal = timeout(profile.limits.timeoutMs);
  let outcome = "transport-error";
  let reason = "transport";
  let billing = { usage: null, estimatedMicroUsd: null };
  try {
    const bytes = await post(JSON.stringify(body), env.OPENAI_API_KEY, send, signal);
    assert(!signal.aborted);
    outcome = "rejected-response";
    reason = "invalid-provider-json";
    const response = JSON.parse(new TextDecoder("utf8", { fatal: true, ignoreBOM: true }).decode(bytes));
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
    const data = JSON.parse(content.text);
    // All schemas disallow escaped punctuation. Reject duplicate keys and alternate spellings.
    assert(JSON.stringify(data) === content.text.replace(/"[^"]*"|\s+/g, s => s.startsWith('"') ? s : ""));
    assert(!content.text.includes(env.OPENAI_API_KEY));
    reason = "invalid-shape-or-reference";
    return { candidate: validate(data), ...billing };
  } catch {
    // Errors may echo headers or private provider payloads.
    throw Object.assign(Error(signal.aborted ? "timeout" : outcome), { billing, reason });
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
