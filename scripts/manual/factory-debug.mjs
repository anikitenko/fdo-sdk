// Debug evidence is separate from every generation, recovery and approval artifact.
// Hosted files are compact JWE (RSA-OAEP-256 + A256GCM), never temporary plaintext.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createPublicKey, createPrivateKey, publicEncrypt, privateDecrypt, randomBytes,
  createCipheriv, createDecipheriv, createHash } from "node:crypto";
import { hash } from "./proposal-contract.mjs";

const header = Buffer.from('{"alg":"RSA-OAEP-256","enc":"A256GCM"}').toString("base64url");
const maxContext = 16 * 1024 * 1024;
const maxTrace = 1024 * 1024;
const bound = name => name === "context" ? maxContext : maxTrace;
function recipient(value) {
  assert(typeof value === "string" && value.length < 2048);
  const key = createPublicKey({ key: Buffer.from(value, "base64"), format: "der", type: "spki" });
  assert(key.asymmetricKeyType === "rsa" && [3072, 4096].includes(key.asymmetricKeyDetails.modulusLength));
  assert(key.export({ format: "der", type: "spki" }).toString("base64") === value);
  return key;
}
export function debugBinding(env) {
  if (!env.KNOWLEDGE_DEBUG || env.KNOWLEDGE_DEBUG === "false") return;
  assert(env.KNOWLEDGE_DEBUG === "true");
  if (!env.GITHUB_ACTIONS && !env.KNOWLEDGE_DEBUG_PUBLIC_KEY) return "private-local";
  try { recipient(env.KNOWLEDGE_DEBUG_PUBLIC_KEY); }
  catch { throw Error("Missing or invalid debug public key"); }
  return createHash("sha256").update(Buffer.from(env.KNOWLEDGE_DEBUG_PUBLIC_KEY, "base64")).digest("hex");
}

function seal(plaintext, key) {
  const secret = randomBytes(32), iv = randomBytes(12);
  const wrapped = publicEncrypt({ key, oaepHash: "sha256" }, secret);
  const cipher = createCipheriv("aes-256-gcm", secret, iv);
  cipher.setAAD(Buffer.from(header));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return [header, ...[wrapped, iv, ciphertext, cipher.getAuthTag()].map(b => b.toString("base64url"))].join(".");
}
function open(encoded, key) {
  const [protectedHeader, ...parts] = encoded.split(".");
  assert(protectedHeader === header && parts.length === 4);
  const [wrapped, iv, ciphertext, tag] = parts.map(s => {
    const bytes = Buffer.from(s, "base64url");
    assert(bytes.toString("base64url") === s);
    return bytes;
  });
  assert(iv.length === 12 && tag.length === 16);
  const secret = privateDecrypt({ key, oaepHash: "sha256" }, wrapped);
  const cipher = createDecipheriv("aes-256-gcm", secret, iv);
  cipher.setAAD(Buffer.from(header));
  cipher.setAuthTag(tag);
  return Buffer.concat([cipher.update(ciphertext), cipher.final()]);
}

function privateWrite(file, bytes) {
  fs.writeFileSync(file, bytes, { flag: "wx", flush: true, mode: 0o600 });
}
function read(file, limit) {
  const stat = fs.lstatSync(file);
  assert(stat.isFile() && stat.size <= limit);
  return fs.readFileSync(file, "utf8");
}
function files(dir, ext) {
  const names = fs.readdirSync(dir).filter(f => f.endsWith(ext)).map(f => f.slice(0, -ext.length)).sort();
  assert(names.includes("context") && names.length <= 129 && names.every(n => /^(context|\d{3})$/.test(n)));
  return names;
}
function decrypt(dir, file, target) {
  const key = createPrivateKey(read(file, 16384));
  fs.mkdirSync(target, { mode: 0o700 });
  for (const name of files(dir, ".jwe")) {
    const bytes = open(read(path.join(dir, name + ".jwe"), bound(name) * 2), key);
    assert(bytes.length <= bound(name));
    privateWrite(path.join(target, name + ".json"), bytes);
  }
}

// Compare before serialization, including escaped reflections in nested JSON.
// Never capture request headers or exception messages.
function sensitive(text, secrets) {
  for (let i = 0; i < 5; i++) {
    if (secrets.some(s => text.includes(s)) || /\bBearer\s+\S+|\bsk-[a-zA-Z0-9_-]{16,}/i.test(text) ||
      /["'](?:authorization|api[_-]?key|password|access_token|refresh_token|cookie|set-cookie)["']\s*:/i.test(text)) return true;
    const decoded = text.replace(/\\(u[\da-fA-F]{4}|["\\/])/g, (_, v) =>
      v.length === 1 ? v : String.fromCharCode(parseInt(v.slice(1), 16)));
    if (decoded === text) return false;
    text = decoded;
  }
  return true;
}

// Keep exact bytes separately. Pathologically deep malformed JSON must
// not cause the observer to overflow the stack or change collection policy.
function detail(value) {
  if (value === undefined) return { missing: true };
  try { JSON.stringify(value); return value; }
  catch { return { seeRawBytes: true }; }
}

export class Probe {
  constructor(data = {}, secrets = []) {
    this.data = { ...data, stages: [] };
    this.secrets = secrets;
  }
  stage(stage) { this.data.stages.push(stage); }
  fail(predicate, path, expected, actual) {
    this.data.failure ??= { predicate, path, expected, actual: detail(actual) };
  }
  response(bytes) {
    if (sensitive(bytes.toString("utf8"), this.secrets)) this.data.withheld = true;
    else this.data.responseBase64 = bytes.toString("base64");
    // Error HTTP bodies never enter receipt validation. Extract metadata
    // best-effort for inspection only, without trusting or billing it.
    if (this.data.http && (this.data.http.status !== 200 || !this.data.http.json)) {
      try { this.provider(JSON.parse(bytes.toString("utf8"))); } catch { /* raw bytes retained */ }
    }
  }
  provider(response) {
    const { status, error, incomplete_details, usage, output } = response;
    const items = Array.isArray(output) ? output : [];
    const texts = [];
    const outputs = items.map(item => {
      const contents = Array.isArray(item?.content) ? item.content : [];
      for (const part of contents) if (typeof part?.text === "string") texts.push(part.text);
      return { type: item?.type, status: item?.status, count: contents.length, types: contents.map(c => c?.type) };
    });
    this.data.provider = detail({ status, errorCode: error?.code ?? null, incomplete_details, usage,
      count: items.length, outputs, texts });
  }
}

function summary(data) {
  const { failure, disposition, packet, decision, checkpoint, provider } = data;
  const reason = provider?.incomplete_details?.reason;
  return { domain: packet.domain, requestSha256: packet.requestSha256, disposition, decision,
    predicate: failure?.predicate ?? null, path: failure?.path, attempts: checkpoint.accounting.attempts,
    ...(reason === "max_output_tokens" && { incomplete: reason }),
    ...(failure?.predicate === "content.type" && failure.actual === "refusal" && { refusal: true }),
    withheld: !!data.withheld };
}

export function startDebug(directory, env, plan, context, previous) {
  if (!plan.debug) return;
  const hosted = plan.debug !== "private-local";
  assert(hosted || !env.GITHUB_ACTIONS);
  const key = hosted && recipient(env.KNOWLEDGE_DEBUG_PUBLIC_KEY);
  const secrets = [env.OPENAI_API_KEY, env.GH_TOKEN, env.KNOWLEDGE_APPROVAL].filter(Boolean);
  const root = path.join(directory, "debug");
  fs.mkdirSync(root, { mode: 0o700 });
  function write(name, data) {
    const json = JSON.stringify(data);
    assert(Buffer.byteLength(json) <= bound(name) && !sensitive(json, secrets));
    const file = path.join(root, name + (hosted ? ".jwe" : ".json"));
    privateWrite(file + ".tmp", hosted ? seal(json, key) : json);
    fs.renameSync(file + ".tmp", file);
  }
  const shared = { version: 1, runId: plan.runId, revision: plan.revision, planSha256: hash(plan),
    endpoint: plan.endpoint, totals: plan.totals, context, previous: [...previous] };
  const contextSha256 = hash(shared);
  // Exercises the actual key, cipher, permissions and atomic destination before spending.
  write("context", shared);
  return (index, request, profile, ledger) => {
    const packet = plan.packets[index];
    const base = { index, contextSha256, runId: plan.runId, planSha256: shared.planSha256,
      packet, request, profile, reservation: ledger.accounting };
    const probe = new Probe(base, secrets);
    probe.stage("packet.selected");
    probe.stage("request.sealed");
    probe.stage("budget.reserved");
    probe.stage("attempt.checkpointed");
    const name = String(index).padStart(3, "0");
    write(name, probe.data);
    probe.finish = (ledger, decision) => {
      const entry = ledger.entries.at(-1);
      const checkpoint = { status: ledger.status, pending: ledger.pending.length,
        accounting: ledger.accounting, entry, failure: ledger.failure };
      const final = { checkpoint, disposition: entry.status, decision };
      probe.stage("outcome.checkpointed");
      let data = { ...probe.data, ...final };
      // Fail closed on reflected credentials even in malformed nested content.
      if (data.withheld || sensitive(JSON.stringify(data), secrets)) {
        data = { ...base, ...final, withheld: true, stages: data.stages,
          failure: { predicate: "sensitive-content", path: "" } };
      }
      write(name, data);
      console.log(JSON.stringify(summary(data)));
    };
    return probe;
  };
}

async function replay(directory) {
  const { parseProvider } = await import("./proposal-transport.mjs");
  const { collectReceipt, receiptEntry } = await import("./factory-receipts.mjs");
  const load = name => JSON.parse(read(path.join(directory, name + ".json"), bound(name)));
  const shared = load("context");
  const contextSha256 = hash(shared);
  const previous = [...shared.previous];
  const names = files(directory, ".json").filter(n => n !== "context");
  assert(names.length);
  for (const name of names) {
    const data = load(name);
    const { request, packet, profile, http, responseBase64 } = data;
    assert(data.contextSha256 === contextSha256 && data.index === previous.length && Number(name) === data.index);
    assert(hash(request.body) === packet.requestSha256 && request.digest === packet.digest && request.domain === packet.domain);
    assert(!data.withheld && data.checkpoint);
    const probe = new Probe();
    let disposition;
    try {
      probe.data.http = http;
      const result = profile.mode === "mock" ? data.mock :
        parseProvider(responseBase64 === undefined ? null : Buffer.from(responseBase64, "base64"), profile, null, probe, http);
      const receipt = collectReceipt(shared.context, request, result, previous, probe);
      disposition = receiptEntry(receipt).status;
      previous.push(receipt);
    } catch (error) {
      assert(probe.data.failure);
      disposition = ["timeout", "transport-error", "rejected-response"].includes(error.message) ? error.message : "stopped";
    }
    assert.deepEqual(JSON.parse(JSON.stringify(probe.data.failure ?? null)), data.failure ?? null);
    assert.equal(disposition, data.disposition);
    console.log(JSON.stringify(summary({ ...data, failure: probe.data.failure, disposition })));
  }
}

if (import.meta.main) {
  try {
    const [command, ...args] = process.argv.slice(2);
    if (command === "decrypt" && args.length === 3) decrypt(...args);
    else if (command === "replay" && args.length === 1) await replay(...args);
    else throw Error();
  } catch {
    console.error("Debug file unavailable, unsafe, incomplete or inconsistent. Check key, capture and checkout.");
    process.exitCode = 1;
  }
}
