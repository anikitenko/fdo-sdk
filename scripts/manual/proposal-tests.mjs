// Offline comparison with the pilot protocol in a disposable workspace.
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
import { verifyPackFileList } from "../lib/verify-types-pack-lib.mjs";
import { limits, mock, prepare } from "./proposal-contract.mjs";
import { publicContext, validateProposal } from "./proposal-review.mjs";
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

const work = path.join(dir, "sdk");
git("clone", "--quiet", "--no-hardlinks", repo, work);
process.chdir(work);
fs.symlinkSync(path.join(repo, "node_modules"), "node_modules", "dir");
for (const file of ["package.json", "docs", "examples", "scripts/knowledge", "dist"])
  fs.cpSync(path.join(repo, file), file, { recursive: true });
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
  assert.deepEqual(Object.keys(manual.jobs), ["preflight", "propose", "validate", "promote", "pull_request"]);
  assert.match(manual.jobs.propose.environment, /knowledge-proposals/);
  assert.match(manual.jobs.propose.if, /run_attempt == 1/);
  const secretSteps = manual.jobs.propose.steps.filter(s => s.env?.OPENAI_API_KEY);
  assert.equal(secretSteps.length, 1);
  assert.equal(secretSteps[0].if, "inputs.action == 'live'");
  for (const job of [manual.jobs.preflight, manual.jobs.validate]) {
    assert.doesNotMatch(JSON.stringify(job), /secrets\.|OPENAI_API_KEY|knowledge-proposal.mjs live/);
  }
  const files = [ ".github/workflows/ci.yml", ".github/workflows/release-please.yml",
    ...git("ls-files", "scripts", "src").split("\n").filter(f => !f.startsWith("scripts/manual/") && !f.startsWith("scripts/knowledge/") && /\.[cm]?js$|\.ts$/.test(f))];
  for (const file of files) {
    const text = read(path.join(repo, file));
    // The compiler inventory test deliberately tries to include this forbidden file.
    const source = file === "scripts/knowledge/test.mjs" ? text.replace('"scripts/manual/knowledge-proposal.mjs"', '""') : text;
    assert.doesNotMatch(source, /api\.openai\.com|OPENAI_API_KEY|knowledge-proposal\.mjs|proposal-transport|scripts\/manual\//, file);
  }
  assert.doesNotMatch(JSON.stringify(JSON.parse(read("package.json")).scripts.build), /manual|factory/);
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
});

test("the old CLI has no live, patch or promotion path", () => {
  for (const command of ["live", "promote", "preflight", "mock", "validate"]) {
    assert.throws(() => execFileSync(process.execPath, [cli, command], { env: cleanEnv, stdio: "pipe" }), /retired/);
  }
});
