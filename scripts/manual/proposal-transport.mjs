// Only the hosted caller and isolated local qualifier open a connection.
// No SDK client, cookie jar, shared connection, redirect handling, retry
// middleware or configurable endpoint.
import assert from "node:assert/strict";
import fs from "node:fs";
import https from "node:https";
import { endpoint, envelope, hash, limits, meter, prepare } from "./proposal-contract.mjs";

function post(body, key, send, signal, probe) {
  return new Promise((resolve, reject) => {
    const req = send(endpoint, {
      method: "POST", agent: false, signal,
      headers: {
        Authorization: "Bearer " + key, "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(body), "Accept-Encoding": "identity",
      },
    }, res => {
      const json = /^application\/json(?:;|$)/i.test(res.headers["content-type"]);
      if (probe) {
        const requestId = res.headers["x-request-id"];
        probe.data.http = { status: res.statusCode, json,
          requestId: typeof requestId === "string" ? requestId.slice(0, 256) : null };
        probe.stage("http.headers");
      }
      if (!probe && (res.statusCode !== 200 || !json)) {
        res.destroy();
        reject(Error("provider"));
        return;
      }
      const chunks = [];
      let size = 0;
      if (probe) probe.partial = () => probe.response(Buffer.concat(chunks));
      res.on("error", reject);
      res.on("aborted", () => reject(Error("incomplete")));
      res.on("data", chunk => {
        size += chunk.length;
        if (size > limits.responseBytes) {
          if (probe) {
            chunks.push(chunk.subarray(0, limits.responseBytes - (size - chunk.length)));
            probe.data.http.oversized = true;
          }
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
function parseReceipt(bytes, probe) {
  let json, response;
  try { json = new TextDecoder("utf8", { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch (error) { probe?.fail("response.utf8", "", "UTF-8", "invalid encoding"); throw error; }
  probe?.stage("response.utf8");
  try { response = JSON.parse(json); }
  catch (error) { probe?.fail("response.json", "", "JSON", json); throw error; }
  probe?.stage("response.json");
  if (response && probe) probe.provider(response);
  probe?.stage("response.envelope-keys");
  const objects = [];
  let field;
  for (const match of json.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}]/g)) {
    const [token] = match;
    if (token === "{") objects.push(new Set());
    else if (token === "}") objects.pop();
    else if (token.endsWith(":")) {
      const key = JSON.parse(token.slice(0, -1));
      const keys = objects.at(-1);
      if (keys.has(key)) probe?.fail("response.unique-key", "", "unique keys", key);
      assert(!keys.has(key));
      keys.add(key);
      if (objects.length === 1) field = key;
      if (objects.length === 2 && field === "usage" && ["input_tokens", "output_tokens", "total_tokens"].includes(key)) {
        // A fractional count can round to a safe integer during JSON.parse.
        const count = /\s*\d+\s*[,}]/y;
        count.lastIndex = match.index + token.length;
        const valid = count.test(json);
        if (!valid) probe?.fail("usage.integer", "/usage/" + key, "unsigned integer", response.usage?.[key]);
        assert(valid);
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
export async function collectApproved(request, env, send = https.request, timeout = AbortSignal.timeout, probe) {
  checkApproval(request, env);
  return exchange(request, env.OPENAI_API_KEY, send, timeout, probe);
}

// Local admission owns the exclusive reservation, expiry, inventory and
// Keychain checks. There is no default sender here or local mode in checkApproval.
export function assertLocalProcess() {
  assert(process.platform === "darwin" && process.execArgv.length === 0 &&
    Object.keys(process.env).every(k => k === "__CF_USER_TEXT_ENCODING"));
}

export function collectLocal(plan, body, key, send, probe) {
  if (send === https.request) assertLocalProcess();
  assert(plan.mode === "local-qualification" && plan.promotable === false);
  assert(plan.endpoint === endpoint && plan.debug === "private-local" && plan.packets.length === 1);
  assert(plan.packets[0].requestSha256 === hash(body) && plan.profile.model === "gpt-6-luna");
  assert(probe && typeof send === "function");
  return exchange({ profile: plan.profile, body }, key, send, AbortSignal.timeout, probe);
}

async function exchange({ profile, body }, key, send, timeout, probe) {
  const signal = timeout(profile.limits.timeoutMs);
  let bytes;
  probe?.stage("dispatch");
  try {
    bytes = await post(JSON.stringify(body), key, send, signal, probe);
    assert(!signal.aborted);
  } catch {
    if (probe) {
      probe.partial?.();
      probe.data.http ??= {};
      probe.data.http.failure = signal.aborted ? "timeout" : probe.data.http.oversized ? "oversized" :
        probe.data.http.status ? "incomplete" : "connection";
    }
    return parseProvider(null, profile, key, probe, probe?.data.http ?? { failure: signal.aborted ? "timeout" : "connection" });
  }
  return parseProvider(bytes, profile, key, probe, probe?.data.http);
}

// The keyless replay command enters here. It never creates a request or a socket.
export function parseProvider(bytes, profile, key, probe, http = { status: 200, json: true }) {
  let outcome = "transport-error";
  let reason = "transport";
  let billing = { usage: null, estimatedMicroUsd: null };
  function requireValue(predicate, path, expected, actual, valid = actual === expected) {
    if (!valid) {
      probe?.fail(predicate, path, expected, actual);
      throw Error();
    }
    probe?.stage(predicate);
  }
  try {
    if (bytes && probe) probe.response(bytes);
    if (http.failure) {
      if (http.failure === "timeout") outcome = "timeout";
      requireValue("transport." + http.failure, "", "complete bounded HTTP response", http.failure, false);
    }
    requireValue("http.status", "", 200, http.status);
    requireValue("http.content-type", "", true, http.json);
    outcome = "rejected-response";
    reason = "invalid-provider-json";
    const response = parseReceipt(bytes, probe);
    requireValue("response.present", "", "non-null", response, response != null);
    const { input_tokens, output_tokens, total_tokens } = response.usage ?? {};
    if ([input_tokens, output_tokens, total_tokens].every(n => Number.isSafeInteger(n) && n >= 0) &&
      input_tokens + output_tokens === total_tokens) {
      billing.usage = { input_tokens, output_tokens, total_tokens };
    }
    reason = "unexpected-model-or-tier";
    requireValue("response.object", "/object", "response", response.object);
    requireValue("response.model", "/model", profile.model, response.model);
    requireValue("response.tier", "/service_tier", "default", response.service_tier);
    reason = "invalid-or-over-budget-usage";
    billing = meter(profile, response.usage, probe);
    probe?.stage("usage.metered");
    reason = "refusal-or-incomplete";
    requireValue("response.status", "/status", "completed", response.status);
    requireValue("response.error", "/error", null, response.error);
    requireValue("response.incomplete_details", "/incomplete_details", null, response.incomplete_details);
    requireValue("output.array", "/output", "array", response.output, Array.isArray(response.output));
    requireValue("output.count", "/output", 1, response.output.length);
    const [message] = response.output;
    requireValue("output.type", "/output/0/type", "message", message?.type);
    requireValue("output.role", "/output/0/role", "assistant", message.role);
    requireValue("output.status", "/output/0/status", "completed", message.status);
    const pointer = "/output/0/content";
    requireValue("content.array", pointer, "array", message.content, Array.isArray(message.content));
    requireValue("content.count", pointer, 1, message.content.length);
    const [content] = message.content;
    requireValue("content.type", pointer + "/0/type", "output_text", content?.type);
    requireValue("content.text", pointer + "/0/text", "string", typeof content.text);
    reason = "invalid-or-oversized-candidate";
    const length = Buffer.byteLength(content.text);
    requireValue("candidate.bytes", pointer + "/0/text", profile.limits.candidateBytes, length, length <= profile.limits.candidateBytes);
    if (key && echoesKey(content.text, key))
      return { withheld: true, textSha256: hash(content.text), ...billing };
    return { text: content.text, ...billing };
  } catch {
    throw Object.assign(Error(outcome), { billing, reason });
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
