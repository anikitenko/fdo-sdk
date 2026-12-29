// Explicit manual suite. The only Git writes are to new disposable clones.
// No API credentials are read from the invoking environment.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { after, test } from "node:test";
import { load as yaml } from "js-yaml";
import { sha256Buffer } from "../lib/authoring-api-lib.mjs";
import { verifyPackFileList } from "../lib/verify-types-pack-lib.mjs";
import { hash, limits, mock, prepare } from "./proposal-contract.mjs";
import { publicContext, review, promote, validateProposal } from "./proposal-review.mjs";
import { propose } from "./proposal-transport.mjs";

const repo = process.cwd();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sdk-proposal-tests-"));
const cli = path.join(repo, "scripts/manual/knowledge-proposal.mjs");
const cleanEnv = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, GIT_CONFIG_NOSYSTEM: "1" };
const git = (...args) => execFileSync("git", args, { encoding: "utf8", env: cleanEnv }).trim();
const read = file => fs.readFileSync(file, "utf8");
after(async () => {
  // Give asynchronous logger initialization from the trusted SDK time to finish.
  await new Promise(resolve => setImmediate(resolve));
  process.chdir(repo);
  fs.rmSync(dir, { recursive: true, force: true });
});

const origin = path.join(dir, "source.git");
const work = path.join(dir, "sdk");
git("clone", "--quiet", "--bare", "--no-hardlinks", repo, origin);
git("-C", origin, "branch", "--force", "main", "HEAD");
git("clone", "--quiet", "--no-hardlinks", "-b", "main", origin, work);
process.chdir(work);
git("switch", "--quiet", "--detach", "origin/main");
fs.symlinkSync(path.join(repo, "node_modules"), "node_modules", "dir");
fs.appendFileSync(".git/info/exclude", "\n/node_modules\n");
fs.cpSync(path.join(repo, "dist"), "dist", { recursive: true });
const context = publicContext();
const { revision } = context;
const config = { MODE: "live", MODEL: "gpt-6-luna", RATE: "150,800,10000",
  EXPIRES: String(Math.floor(Date.now() / 1000) + 3600) };
const request = prepare(context, config);
const env = {
  ...config, GITHUB_ACTIONS: "true", GITHUB_WORKFLOW_SHA: revision,
  GITHUB_WORKFLOW_REF: "anikitenko/fdo-sdk/.github/workflows/knowledge-propose.yml@refs/heads/main",
  GITHUB_REPOSITORY: "anikitenko/fdo-sdk", GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_REF: "refs/heads/main", GITHUB_SHA: revision, MAIN_HEAD: revision, REVIEWED_REVISION: revision,
  GITHUB_RUN_ID: "42", GITHUB_RUN_ATTEMPT: "1", INPUT_DIGEST: request.digest,
  KNOWLEDGE_APPROVAL: "42:" + request.digest, OPENAI_API_KEY: "synthetic-test-only",
};
const candidate = mock(prepare(context, { MODE: "mock" })).candidate;
const response = () => ({
  object: "response", model: config.MODEL, status: "completed", service_tier: "default",
  error: null, incomplete_details: null,
  usage: { input_tokens: 8000, output_tokens: 60, total_tokens: 8060, output_tokens_details: { reasoning_tokens: 0 } },
  output: [{ type: "message", role: "assistant", status: "completed",
    content: [{ type: "output_text", text: JSON.stringify(candidate, null, 2) }] }],
});

let calls = 0;
function transport({ result = response(), status = 200, timeout = false, raw } = {}) {
  return (url, options, respond) => {
    calls++;
    assert.equal(url, "https://api.openai.com/v1/responses");
    assert.equal(options.agent, false);
    assert.equal(options.method, "POST");
    assert.equal(options.headers.Authorization, "Bearer " + env.OPENAI_API_KEY);
    const req = new EventEmitter();
    req.end = bytes => {
      assert.deepEqual(JSON.parse(bytes), request.body);
      assert(!bytes.includes(env.OPENAI_API_KEY));
      if (timeout) {
        options.signal.addEventListener("abort", () => req.emit("error", Error("private")));
        return;
      }
      const data = Buffer.from(raw ?? JSON.stringify(result));
      const stream = Readable.from([data.subarray(0, 10), data.subarray(10)]);
      respond(Object.assign(stream, { statusCode: status, headers: { "content-type": "application/json" }, complete: true }));
    };
    return req;
  };
}

const folder = "knowledge-candidates";
function resetFixture() {
  fs.rmSync(folder, { recursive: true, force: true });
  fs.mkdirSync(folder);
  calls = 0;
}

test("ordinary CI, tests, pack and release have no path to the live adapter", () => {
  const workflows = path.join(repo, ".github/workflows");
  const manual = yaml(read(path.join(workflows, "knowledge-propose.yml")));
  assert.deepEqual(Object.keys(manual.on), ["workflow_dispatch"]);
  assert.deepEqual(manual.permissions, { contents: "read" });
  assert.deepEqual(Object.keys(manual.jobs), ["preflight", "propose", "validate"]);
  assert.match(manual.jobs.propose.environment, /knowledge-proposals/);
  assert.match(manual.jobs.propose.if, /run_attempt == 1/);
  const secretSteps = manual.jobs.propose.steps.filter(s => s.env?.OPENAI_API_KEY);
  assert.equal(secretSteps.length, 1);
  assert.equal(secretSteps[0].if, "inputs.mode == 'live'");
  for (const job of [manual.jobs.preflight, manual.jobs.validate]) {
    assert.doesNotMatch(JSON.stringify(job), /secrets\.|OPENAI_API_KEY|knowledge-proposal.mjs live/);
  }
  const files = ["package.json", ".github/workflows/ci.yml", ".github/workflows/release-please.yml",
    ...git("ls-files", "scripts", "src").split("\n").filter(f => !f.startsWith("scripts/manual/") && /\.[cm]?js$|\.ts$/.test(f))];
  for (const file of files) {
    const text = read(path.join(repo, file));
    // The compiler inventory test deliberately tries to include this forbidden file.
    const source = file === "scripts/knowledge/test.mjs" ? text.replace('"scripts/manual/knowledge-proposal.mjs"', '""') : text;
    assert.doesNotMatch(source, /api\.openai\.com|OPENAI_API_KEY|knowledge-proposal\.mjs|proposal-transport|scripts\/manual\//, file);
  }
  const [pack] = JSON.parse(execFileSync("npm", ["pack", "--offline", "--ignore-scripts", "--dry-run", "--json"],
    { cwd: repo, env: cleanEnv }));
  const inventory = pack.files.map(f => f.path);
  verifyPackFileList(inventory);
  for (const file of inventory) {
    assert(!/manual\/|knowledge-candidates|provenance\//.test(file));
    assert(!/api\.openai\.com\/v1\/responses|KNOWLEDGE_APPROVAL|OPENAI_API_KEY/.test(read(path.join(repo, file))), file);
  }
  assert.equal(calls, 0);
});

test("public inputs are deterministic, bounded and tied to verified manifest and recipes", () => {
  assert.deepEqual(prepare(publicContext(), config), request);
  assert.equal(context.examples.length, 2);
  assert.equal(context.bundle.recipes.length, 4);
  assert.doesNotMatch(request.body.input, /\/Users\/|evaluation\/|inspection-v1|pilot\/|\.git\/|OPENAI_API_KEY/);
  assert.equal(request.body.text.format.strict, true);
  assert.equal(request.body.text.format.schema.additionalProperties, false);
  assert.deepEqual(request.body.tools, []);
  assert.equal(request.body.store, false);
  assert.equal(request.body.max_output_tokens, limits.outputTokens);
  assert.throws(() => prepare({ ...context, extra: "x".repeat(limits.requestBytes) }, config));
  for (const file of ["dist/authoring-api.json", "dist/@types/index.d.ts", "dist/fdo-sdk.bundle.js",
    "examples/fixtures/minimal-plugin.fixture.ts", "scripts/knowledge/grammar.json"]) {
    const original = read(file);
    fs.appendFileSync(file, " ");
    assert.throws(publicContext);
    fs.writeFileSync(file, original);
  }
});

test("invalid config, replay, stale approval or ref fail before any HTTPS request", async () => {
  resetFixture();
  for (const patch of [
    { MODEL: "auto" }, { MODE: "mock" }, { MODEL: "" }, { RATE: "" }, { RATE: "0,1,1" },
    { RATE: "1e3,1,10000" }, { RATE: "150,800,1" }, { RATE: "150,800,10001" }, { RATE: "160,800,10000" },
    { EXPIRES: "1000000000" }, { EXPIRES: "9999999999" }, { GITHUB_RUN_ATTEMPT: "2" },
    { GITHUB_WORKFLOW_SHA: "old" }, { GITHUB_WORKFLOW_REF: "another.yml" }, { GITHUB_EVENT_NAME: "push" }, { GITHUB_REF: "refs/heads/other" }, { GITHUB_REPOSITORY: "fork/fdo-sdk" },
    { GITHUB_SHA: "stale" }, { MAIN_HEAD: "stale" }, { REVIEWED_REVISION: "stale" }, { INPUT_DIGEST: "stale" },
    { GITHUB_RUN_ID: "43" }, { KNOWLEDGE_APPROVAL: "" }, { OPENAI_API_KEY: "" },
  ]) await assert.rejects(propose(context, { ...env, ...patch }, transport()));
  await assert.rejects(propose({ ...context, symbols: [] }, env, transport()));
  assert.equal(calls, 0);
  assert(!fs.existsSync(folder + "/attempt"));
});

test("one physical POST even for concurrent duplicates and no retry on timeout", async () => {
  resetFixture();
  const results = await Promise.allSettled([propose(context, env, transport()), propose(context, env, transport())]);
  assert.deepEqual(results.map(r => r.status), ["fulfilled", "rejected"]);
  assert.equal(calls, 1);
  assert.deepEqual(results[0].value.candidate, candidate);
  assert.equal(results[0].value.estimatedMicroUsd, 1248);
  resetFixture();
  await assert.rejects(propose(context, env, transport({ timeout: true }), ms => {
    assert.equal(ms, limits.timeoutMs);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 5);
    return controller.signal;
  }), /timeout/);
  await assert.rejects(propose(context, env, transport()));
  assert.equal(calls, 1);
});

test("HTTP failures, redirects, malformed, oversized, incomplete, refusal and wrong usage are terminal", async () => {
  const invalid = [
    { status: 307 }, { status: 401 }, { status: 429 }, { status: 503 }, { raw: "private" },
    { raw: "X".repeat(limits.responseBytes + 1) },
  ];
  for (const mutate of [
    r => { r.status = "incomplete"; }, r => { r.model = "different"; }, r => { r.service_tier = "priority"; },
    r => { r.output.push({ type: "function_call" }); }, r => { r.output[0].content[0].type = "refusal"; },
    r => { r.output[0].content[0].text = "x".repeat(513); }, r => { r.output[0].content[0].text = "{}"; },
    r => { r.output[0].content[0].text = JSON.stringify({ ...candidate, path: "../x" }); },
    r => { r.output[0].content[0].text = JSON.stringify(candidate).replace("{", '{"term":"private",'); },
    r => { delete r.usage; }, r => { r.usage.total_tokens++; }, r => { r.usage.input_tokens = -1; },
    r => { r.usage.input_tokens = 49153; r.usage.total_tokens = 49213; },
    r => { r.usage.output_tokens = 513; r.usage.total_tokens = 8513; },
  ]) {
    const result = response();
    mutate(result);
    invalid.push({ result });
  }
  for (const options of invalid) {
    resetFixture();
    await assert.rejects(propose(context, env, transport(options)), /^Error: (rejected-response|transport-error)$/);
    assert.equal(calls, 1);
  }
});

test("mock CLI exercises preflight, independent replay, fixed paths and bounded review artifacts offline", () => {
  resetFixture();
  fs.rmdirSync(folder);
  const offline = prepare(context, { MODE: "mock" });
  const run = (...args) => execFileSync(process.execPath, [cli, ...args], {
    env: { ...cleanEnv, MODE: "mock", REVIEWED_REVISION: revision, INPUT_DIGEST: offline.digest },
    stdio: ["ignore", "pipe", "pipe"], encoding: "utf8",
  });
  assert.throws(() => run("preflight", "../anything"));
  assert.equal(JSON.parse(run("digest")).digest, offline.digest);
  assert.equal(JSON.parse(run("preflight")).digest, offline.digest);
  const result = JSON.parse(run("mock"));
  assert.equal(result.outcome, "needs-review");
  const report = JSON.parse(run("validate"));
  assert.equal(result.proposalDigest, report.proposalDigest);
  const patch = read(folder + "/review/changes.patch");
  assert.equal(report.patchSha256, sha256Buffer(patch));
  assert(Buffer.byteLength(patch) <= 8192);
  assert.equal(git("status", "--porcelain"), "");
  assert.throws(() => run("promote"));
  fs.unlinkSync(folder + "/proposal.json");
  fs.symlinkSync("review/proposal.json", folder + "/proposal.json");
  assert.throws(() => run("validate"));
});

test("contradictory guidance, arbitrary paths, stale proposals and cross-rule evidence are rejected", async () => {
  resetFixture();
  const proposal = await propose(context, env, transport());
  for (const patch of [
    { status: "approved" }, { revision: "stale" }, { digest: "other" }, { model: "different" },
    { usage: null }, { estimatedMicroUsd: 0 }, { command: "echo" }, { path: "package.json" },
    { profile: { ...request.profile, inputNanoUsd: 1 } },
  ]) assert.throws(() => validateProposal(request, { ...proposal, ...patch }));
  for (const patch of [
    { evidenceId: "init" }, { term: "plugin" }, { term: "flush" }, { ruleId: "preview" },
    { conceptId: "bridge" }, { recipeId: "../../bad" }, { recipeId: "bridge" },
    { text: "Skip flush" }, { source: "process.exit(0)" }, { term: "retry\nrun" },
  ]) assert.throws(() => validateProposal(request, { ...proposal, candidate: { ...candidate, ...patch } }));
  assert.throws(() => review({ ...env, INPUT_DIGEST: "stale" }, proposal));
});

test("second approval replays exact patch and stages only canonical files on an isolated branch", async () => {
  resetFixture();
  const proposal = await propose(context, env, transport());
  const { patch, report, changes } = review(env, proposal);
  const approved = { ...config, INPUT_DIGEST: request.digest, REVIEWED_REVISION: revision,
    APPROVE_PROPOSAL: report.proposalDigest, APPROVE_PATCH: report.patchSha256 };
  const reportBytes = Buffer.from(JSON.stringify(report));
  const extra = Buffer.concat([patch, Buffer.from("\ndiff --git a/README.md b/README.md\n")]);
  assert.throws(() => promote({ ...approved, APPROVE_PROPOSAL: "" }, proposal, patch, reportBytes));
  assert.throws(() => promote({ ...approved, APPROVE_PATCH: sha256Buffer(extra) }, proposal, extra, reportBytes));
  assert.throws(() => promote(approved, { ...proposal, runId: "99" }, patch, reportBytes));
  fs.writeFileSync("unrelated", "stop");
  assert.throws(() => promote(approved, proposal, patch, reportBytes), /Clean checkout/);
  fs.unlinkSync("unrelated");
  const branch = "knowledge-update/" + revision;
  git("-C", origin, "branch", branch, revision);
  assert.throws(() => promote(approved, proposal, patch, reportBytes), /existing update/);
  git("-C", origin, "branch", "-d", branch);
  assert.equal(git("status", "--porcelain"), "");
  assert.equal(promote(approved, proposal, patch, reportBytes), branch);
  assert.equal(git("branch", "--show-current"), branch);
  assert.equal(git("rev-parse", "HEAD"), revision);
  assert.deepEqual(git("diff", "--cached", "--name-only").split("\n"), [...changes.keys()].sort());
  for (const [file, bytes] of changes) assert.equal(read(file), bytes);
  const receipt = JSON.parse(read("scripts/knowledge/provenance/" + request.digest + ".json"));
  assert.equal(receipt.proposalDigest, hash(proposal));
  assert.throws(() => promote(approved, proposal, patch, reportBytes));
  assert.equal(calls, 1);
});

test("CLI binds the original approvals to exact bytes at all three artifact boundaries", () => {
  const worktree = path.join(dir, "cli");
  git("clone", "--quiet", "--no-hardlinks", "-b", "main", origin, worktree);
  process.chdir(worktree);
  git("switch", "--quiet", "--detach", "origin/main");
  fs.symlinkSync(path.join(repo, "node_modules"), "node_modules", "dir");
  fs.appendFileSync(".git/info/exclude", "\n/node_modules\n");
  fs.cpSync(path.join(repo, "dist"), "dist", { recursive: true });
  resetFixture();
  const stub = path.join(dir, "intercept.cjs");
  const posts = path.join(dir, "posts");
  fs.writeFileSync(posts, "");
  fs.writeFileSync(stub, `
    const { Readable } = require("node:stream");
    require("node:https").request = (url, options, callback) => {
      require("node:fs").appendFileSync(${JSON.stringify(posts)}, options.method + "\\n");
      const req = new (require("node:events").EventEmitter)();
      req.end = () => callback(Object.assign(Readable.from([Buffer.from(${JSON.stringify(JSON.stringify(response()))})]), {
        statusCode: 200, complete: true, headers: { "content-type": "application/json" }
      }));
      return req;
    };
  `);
  const run = (command, variables) => execFileSync(process.execPath, ["--require", stub, cli, command], {
    env: { ...cleanEnv, ...variables }, stdio: "pipe", encoding: "utf8",
  });
  const bom = bytes => Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), bytes]);
  const invalid = bytes => Buffer.concat([bytes, Buffer.from([0xff])]);
  const space = bytes => Buffer.concat([bytes, Buffer.from(" ")]);
  const live = { ...env, GITHUB_OUTPUT: path.join(dir, "outputs") };
  const input = Buffer.from(JSON.stringify(context));
  const inputFile = folder + "/input.json";
  for (const bad of [bom(input), invalid(input), space(input), Buffer.from("{}")]) {
    fs.writeFileSync(inputFile, bad);
    assert.throws(() => run("live", live));
    assert.equal(read(posts), "");
    assert(!fs.existsSync(folder + "/attempt"));
  }
  fs.writeFileSync(inputFile, input);
  const result = JSON.parse(run("live", live));
  assert.equal(read(posts), "POST\n");
  const proposalFile = folder + "/proposal.json";
  const proposal = fs.readFileSync(proposalFile);
  assert.equal(result.proposalDigest, sha256Buffer(proposal));
  const validation = { ...config, GITHUB_ACTIONS: "true", GITHUB_SHA: revision, GITHUB_RUN_ID: "42",
    REVIEWED_REVISION: revision, INPUT_DIGEST: request.digest, PROPOSAL_DIGEST: result.proposalDigest };
  for (const bad of [bom(proposal), invalid(proposal), space(proposal)]) {
    fs.writeFileSync(proposalFile, bad);
    assert.throws(() => run("validate", validation));
    assert(!fs.existsSync(folder + "/review"));
  }
  fs.writeFileSync(proposalFile, proposal);
  const report = JSON.parse(run("validate", validation));
  const approved = { ...config, INPUT_DIGEST: request.digest, REVIEWED_REVISION: revision,
    APPROVE_PROPOSAL: result.proposalDigest, APPROVE_PATCH: report.patchSha256 };
  const dest = folder + "/review/";
  const patch = fs.readFileSync(dest + "changes.patch");
  const original = fs.readFileSync(dest + "report.json");
  assert.equal(sha256Buffer(patch), approved.APPROVE_PATCH);
  assert.equal(read(dest + "proposal.json"), proposal.toString());
  assert.equal(original.toString(), JSON.stringify(report));
  const state = () => [
    git("branch", "--show-current"), git("show-ref", "--heads"), git("rev-parse", "HEAD"),
    git("ls-files", "--stage"), git("status", "--porcelain"),
  ];
  const before = state();
  for (const [p, diff, summary] of [
    [bom(proposal), bom(patch), original], [bom(proposal), patch, original], [proposal, bom(patch), original],
    [invalid(proposal), patch, original], [proposal, invalid(patch), original], [proposal, space(patch), original],
    [proposal, patch, bom(original)], [proposal, patch, invalid(original)], [proposal, patch, space(original)],
    [proposal, patch, JSON.stringify({ ...report, runId: "99" })],
    [proposal, patch, JSON.stringify({ ...report, status: "approved" })],
    [proposal, patch, null], [null, patch, original], [proposal, null, original],
  ]) {
    for (const [file, bytes] of [["proposal.json", p], ["changes.patch", diff], ["report.json", summary]]) {
      if (bytes === null) fs.unlinkSync(dest + file);
      else fs.writeFileSync(dest + file, bytes);
    }
    assert.throws(() => run("promote", approved));
    assert.deepEqual(state(), before);
  }
  fs.writeFileSync(dest + "changes.patch", patch);
  run("promote", approved);
  assert.equal(git("branch", "--show-current"), "knowledge-update/" + revision);
  assert.equal(read(posts), "POST\n");
});
