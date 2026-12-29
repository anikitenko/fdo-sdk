import assert from "node:assert/strict";
import { isUtf8 } from "node:buffer";
import { sha256Buffer } from "../lib/authoring-api-lib.mjs";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { regularFile } from "../lib/package-path.mjs";
import { isDraft } from "./draft-schema.mjs";
import { draftLimits, hash, limits, mock, prepare } from "./proposal-contract.mjs";

const root = "knowledge-candidates";
const write = (name, bytes) => fs.writeFileSync(root + "/" + name, bytes, { flag: "wx", mode: 0o600 });
const save = (name, data) => write(name, JSON.stringify(data));
const bom = Buffer.from([0xef, 0xbb, 0xbf]);
function read(name, limit, approvedDigest) {
  const file = regularFile(".", root + "/" + name);
  assert(fs.statSync(file).size <= limit);
  const bytes = fs.readFileSync(file);
  assert(bytes.length > 0 && bytes.length <= limit);
  if (approvedDigest !== undefined) assert(sha256Buffer(bytes) === approvedDigest);
  assert(!bytes.subarray(0, bom.length).equals(bom) && isUtf8(bytes));
  return bytes;
}

function canonicalJson(bytes) {
  const data = JSON.parse(bytes.toString("utf8"));
  assert(bytes.equals(Buffer.from(JSON.stringify(data))));
  return data;
}

const env = process.env;
const [command, ...extra] = process.argv.slice(2);
let metadata = {};
async function main() {
  assert(!extra.length);
  if (command === "self-test") {
    const tests = ["proposal-tests.mjs", "draft-tests.mjs"].map(file => fileURLToPath(new URL(file, import.meta.url)));
    execFileSync(process.execPath, ["--test", ...tests], { stdio: "inherit" });
    return;
  }
  if (command === "digest" || command === "preflight") {
    const { publicContext } = await import("./proposal-review.mjs");
    const context = publicContext(env);
    const { revision, profile, body, digest } = prepare(context, env);
    if (command === "preflight") {
      assert(revision === env.REVIEWED_REVISION && digest === env.INPUT_DIGEST);
      if (env.GITHUB_ACTIONS) assert(revision === env.GITHUB_SHA);
    }
    fs.mkdirSync(root, { mode: 0o700, recursive: true });
    assert(fs.lstatSync(root).isDirectory());
    save(command === "digest" ? "request.json" : "input.json", command === "digest" ? body : context);
    console.log(JSON.stringify({ revision, profile, digest, bytes: Buffer.byteLength(JSON.stringify(body)) }));
    return;
  }
  if (command === "mock" || command === "live") {
    const input = read("input.json", limits.requestBytes);
    const context = canonicalJson(input);
    const request = prepare(context, env);
    // The existing input approval covers the entire request including this exact string.
    assert(input.equals(Buffer.from(request.body.input)));
    const { revision, profile, digest } = request;
    assert(profile.mode === command && revision === env.REVIEWED_REVISION && digest === env.INPUT_DIGEST);
    metadata = { revision, model: profile.model, digest };
    const result = command === "mock" ? mock(request) :
      await (await import("./proposal-transport.mjs")).propose(context, env);
    if (isDraft(env)) assert(Buffer.byteLength(JSON.stringify(result)) <= draftLimits.proposalBytes);
    save("proposal.json", result);
    const proposalDigest = hash(result);
    console.log(JSON.stringify({ ...metadata, proposalDigest, usage: result.usage,
      estimatedMicroUsd: result.estimatedMicroUsd, outcome: result.status }));
    if (env.GITHUB_ACTIONS) fs.appendFileSync(env.GITHUB_OUTPUT, "proposal=" + proposalDigest + "\n");
    return;
  }
  if (command === "validate") {
    if (env.GITHUB_ACTIONS) assert(env.PROPOSAL_DIGEST && env.GITHUB_SHA === env.REVIEWED_REVISION);
    const draft = isDraft(env);
    if (draft) assert(env.PROPOSAL_DIGEST);
    const proposal = canonicalJson(read("proposal.json", draft ? draftLimits.proposalBytes : 4096, env.PROPOSAL_DIGEST));
    if (env.GITHUB_ACTIONS) {
      if (env.MODE === "live") assert(proposal.runId === env.GITHUB_RUN_ID);
    }
    if (draft) {
      const { reviewDraft } = await import("./draft-review.mjs");
      const { text, provenance } = reviewDraft(env, proposal);
      fs.mkdirSync(root + "/draft-review", { mode: 0o700 });
      save("draft-review/draft.json", proposal);
      save("draft-review/provenance.json", provenance);
      write("draft-review/review.txt", text);
      const { status, inputDigest, proposalDigest, reviewSha256 } = provenance;
      console.log(JSON.stringify({ status, inputDigest, proposalDigest, reviewSha256, provenanceSha256: hash(provenance) }));
      return;
    }
    const { review } = await import("./proposal-review.mjs");
    const { patch, report } = review(env, proposal);
    fs.mkdirSync(root + "/review", { mode: 0o700 });
    save("review/proposal.json", proposal);
    save("review/report.json", report);
    write("review/changes.patch", patch);
    console.log(JSON.stringify(report));
    return;
  }
  if (command === "promote") {
    assert(!env.GITHUB_ACTIONS && !isDraft(env));
    assert(env.APPROVE_PROPOSAL && env.APPROVE_PATCH);
    const proposal = read("review/proposal.json", 4096, env.APPROVE_PROPOSAL);
    const patch = read("review/changes.patch", 8192, env.APPROVE_PATCH);
    const report = read("review/report.json", 4096);
    canonicalJson(report);
    const { promote } = await import("./proposal-review.mjs");
    const branch = promote(env, canonicalJson(proposal), patch, report);
    console.log("Review staged changes on", branch);
    return;
  }
  throw Error("command");
}

try {
  await main();
} catch (error) {
  // Never log the transport error, assertion values, request or candidate.
  const outcome = ["timeout", "rejected-response", "transport-error"].includes(error.message)
    ? error.message : "rejected";
  console.error(JSON.stringify({ ...metadata, ...error.billing, outcome }));
  process.exitCode = 1;
}
