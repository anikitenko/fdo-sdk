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

export async function propose(context, env, send = https.request, timeout = AbortSignal.timeout) {
  const request = prepare(context, env);
  const { profile, digest, revision } = request;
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
  const signal = timeout(limits.timeoutMs);
  // Claim before opening the socket. Never remove on ambiguous failure.
  fs.writeFileSync("knowledge-candidates/attempt", runId, { flag: "wx", mode: 0o600 });
  let outcome = "transport-error";
  let billing = { usage: null, estimatedMicroUsd: null };
  try {
    const bytes = await post(JSON.stringify(request.body), key, send, signal);
    outcome = "rejected-response";
    const response = JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(bytes));
    assert(response.object === "response" && response.model === profile.model && response.service_tier === "default");
    billing = meter(profile, response.usage);
    assert(response.status === "completed" && response.error === null && response.incomplete_details === null);
    assert(Array.isArray(response.output));
    const [message] = response.output;
    assert(response.output.length === 1 && message.type === "message" && message.role === "assistant" &&
      message.status === "completed" && Array.isArray(message.content) && message.content.length === 1);
    const [content] = message.content;
    assert(content.type === "output_text" && typeof content.text === "string");
    assert(Buffer.byteLength(content.text) <= limits.candidateBytes);
    const data = JSON.parse(content.text);
    // No duplicate keys, escaped spellings or non-string fields. Only the
    // closed vocabulary (which contains no escapes) can pass both checks.
    const proposal = envelope(request, data, runId, response.usage);
    assert(JSON.stringify(data) === content.text.replace(/"[^"]*"|\s+/g, s => s.startsWith('"') ? s : ""));
    return proposal;
  } catch {
    // Errors may echo headers or private provider payloads.
    throw Object.assign(Error(signal.aborted ? "timeout" : outcome), { billing });
  }
}
