// Entirely offline. These tests never use process credentials or a real socket.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import { Project } from "ts-morph";
import { load as yaml } from "js-yaml";
import { emptySource } from "../lib/knowledge-snapshot.mjs";
import { mockDomain } from "../lib/knowledge-domain.mjs";
import { hash } from "./proposal-contract.mjs";
import { makePlan } from "./factory-plan.mjs";
import { runInference } from "./factory-inference.mjs";
import { candidateFor, validateCandidate } from "./factory-validate.mjs";
import { generationInputs } from "./review.mjs";

const revision = "a".repeat(40);
const now = 1900000000000;
const repo = "anikitenko/fdo-sdk";
const inputs = generationInputs("full");
const small = { ...inputs, packets: inputs.packets.slice(0, 3) };
const live = {
  MODE: "live", GENERATION: "full", MODEL: "gpt-6-luna", RATE: "125,500,20000000", EXPIRES: "1900003600",
  GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: repo, GITHUB_REF: "refs/heads/main",
  GITHUB_WORKFLOW_REF: repo + "/.github/workflows/knowledge-propose.yml@refs/heads/main",
  GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_RUN_ID: "123", GITHUB_RUN_ATTEMPT: "1",
  GITHUB_SHA: revision, GITHUB_WORKFLOW_SHA: revision, MAIN_HEAD: revision, REVIEWED_REVISION: revision,
  OPENAI_API_KEY: "synthetic-test-only",
};
function approved(data, config = live) {
  const digest = hash(makePlan(data, config, now).plan);
  return { ...config, INPUT_DIGEST: digest, KNOWLEDGE_APPROVAL: config.GITHUB_RUN_ID + ":" + digest };
}
function fixture(t, options = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "sdk-factory-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const calls = [];
  function send(url, settings, respond) {
    assert.equal(url, "https://api.openai.com/v1/responses");
    assert.equal(settings.method, "POST");
    assert.equal(settings.agent, false);
    assert.equal(settings.headers.Authorization, "Bearer " + live.OPENAI_API_KEY);
    const request = new EventEmitter();
    request.end = text => {
      assert(!text.includes(live.OPENAI_API_KEY));
      const body = JSON.parse(text);
      calls.push(body);
      if (options.timeout) {
        settings.signal.addEventListener("abort", () => request.emit("error", Error("private")));
        return;
      }
      const data = {
        object: "response", model: body.model, service_tier: "default", status: "completed",
        error: null, incomplete_details: null,
        usage: { input_tokens: 1000, output_tokens: 600, total_tokens: 1600 },
        output: [{ type: "message", role: "assistant", status: "completed", content: [
          { type: "output_text", text: JSON.stringify(mockDomain(JSON.parse(body.input))) },
        ] }],
      };
      options.mutate?.(data, calls.length);
      const stream = Readable.from([Buffer.from(options.raw ?? JSON.stringify(data))]);
      respond(Object.assign(stream, {
        complete: true, statusCode: options.status ?? 200,
        headers: { "content-type": "application/json", "private-header": "never-log" },
      }));
    };
    return request;
  }
  return {
    calls, directory,
    run: (config = approved(small), data = small, defaults = {}) => runInference(data, config, {
      directory, now: () => now, head: () => revision, send, ...defaults,
    }),
  };
}

test("manual-only, least-privilege workflow gates inference and separate PR creation", () => {
  const read = file => fs.readFileSync(".github/workflows/" + file, "utf8");
  const workflow = yaml(read("knowledge-propose.yml"));
  assert.deepEqual(Object.keys(workflow.on), ["workflow_dispatch"]);
  assert.deepEqual(workflow.permissions, { contents: "read" });
  assert.deepEqual(workflow.on.workflow_dispatch.inputs.action.options, ["preflight", "mock", "live", "promote"]);
  const { propose, preflight, validate, promote, pull_request: pr } = workflow.jobs;
  assert.match(propose.environment, /knowledge-proposals/);
  assert.match(propose.if, /run_attempt == 1/);
  assert.doesNotMatch(JSON.stringify(propose), /npm ci|npm run/);
  assert.equal(propose.steps.filter(s => s.env?.OPENAI_API_KEY).length, 1);
  assert.equal(propose.steps.find(s => s.env?.OPENAI_API_KEY).if, "inputs.action == 'live'");
  for (const job of [preflight, validate, promote, pr])
    assert.doesNotMatch(JSON.stringify(job), /OPENAI_API_KEY|factory.mjs live/);
  assert.match(promote.if, /inputs.action == 'promote'/);
  assert.match(JSON.stringify(promote), /actions\/runs|actions\/workflows/);
  assert.equal(pr.environment, "knowledge-promotion");
  assert.equal(pr.needs, "promote");
  assert.deepEqual(pr.permissions, { contents: "write", "pull-requests": "write" });
  assert.match(JSON.stringify(pr), /KNOWLEDGE_PROMOTION/);
  assert.match(JSON.stringify(pr), /gh pr create/);
  assert.doesNotMatch(JSON.stringify(workflow), /gh pr merge|npm publish|git push/);
  for (const job of Object.values(workflow.jobs)) for (const step of job.steps) {
    if (step.run) execFileSync("bash", ["-n"], { input: step.run });
  }
  for (const file of fs.readdirSync(".github/workflows").filter(f => f !== "knowledge-propose.yml"))
    assert.doesNotMatch(read(file), /OPENAI_API_KEY|factory.mjs live|knowledge-proposal.mjs live/);
});

test("simulated protected PR step requires a matching second approval, reviewed bytes and current main", t => {
  const workflow = yaml(fs.readFileSync(".github/workflows/knowledge-propose.yml", "utf8"));
  const script = workflow.jobs.pull_request.steps.at(-1).run;
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "sdk-factory-pr-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  fs.mkdirSync(path.join(cwd, "reviewed"));
  const source = { snapshot: "synthetic-only" };
  fs.writeFileSync(path.join(cwd, "reviewed/generated.json"), JSON.stringify(source));
  const env = {
    PATH: process.env.PATH, GITHUB_RUN_ID: "99", SOURCE_RUN: "88", APPROVE_DIGEST: hash("digest"),
    SNAPSHOT_SHA: hash(source), GITHUB_SHA: revision, HEAD_SHA: revision, GITHUB_REPOSITORY: repo,
    KNOWLEDGE_PROMOTION: "99:88:" + hash("digest"),
  };
  // No credential environment or GitHub executable. Capture the exact tree
  // and arguments passed to our fake API without creating any Git objects.
  const fake = `
    gh() {
      case "$*" in
        *git/ref/heads/main*) echo "$HEAD_SHA" ;;
        *git/commits/*) echo base-tree ;;
        *git/trees*) cat > tree.json; echo fake-tree ;;
        *git/commits*) cat > commit.json; echo fake-commit ;;
        *git/refs*) echo "$*" > ref.txt ;;
        "pr create "*) echo "$*" > pr.txt ;;
        *) return 1 ;;
      esac
    }
  `;
  const run = patch => execFileSync("bash", ["-c", fake + script],
    { cwd, env: { ...env, ...patch }, stdio: "pipe" });
  for (const patch of [{ KNOWLEDGE_PROMOTION: "" }, { SOURCE_RUN: "89" }, { APPROVE_DIGEST: hash(1) },
    { SNAPSHOT_SHA: hash(2) }, { HEAD_SHA: "moved" }]) {
    assert.throws(() => run(patch));
    assert(!fs.existsSync(path.join(cwd, "tree.json")));
  }
  run({});
  const read = name => fs.readFileSync(path.join(cwd, name), "utf8");
  assert.deepEqual(JSON.parse(read("tree.json")), { base_tree: "base-tree", tree: [
    { path: "scripts/knowledge/generated.json", type: "blob", mode: "100644", content: JSON.stringify(source) },
  ] });
  assert.deepEqual(JSON.parse(read("commit.json")).parents, [revision]);
  assert.match(read("ref.txt"), /ref=refs\/heads\/knowledge-update\/88 -f sha=fake-commit/);
  assert.match(read("pr.txt"), /--head knowledge-update\/88 --base main/);
});

test("preflight deterministically bounds every request and binds evidence, revision, run, model and rates", () => {
  const { plan, requests } = makePlan(inputs, live, now);
  assert.deepEqual(makePlan(inputs, live, now).plan, plan);
  assert.equal(plan.totals.requests, inputs.packets.length);
  assert.equal(plan.totals.boundMicroUsd, plan.packets.reduce((n, p) => n + p.boundMicroUsd, 0));
  assert(plan.totals.boundMicroUsd <= plan.profile.maxMicroUsd);
  for (const [i, { body }] of requests.entries()) {
    assert.equal(hash(body), plan.packets[i].requestSha256);
    assert.equal(plan.packets[i].inputTokens, Buffer.byteLength(JSON.stringify(body)) + 8192);
    assert.equal(body.text.format.strict, true);
    assert.equal(body.truncation, "disabled");
    assert.equal(body.store, false);
    assert.deepEqual(body.tools, []);
    assert.equal(body.max_output_tokens, plan.profile.limits.outputTokens);
  }
  for (const patch of [{ MODEL: "gpt-test-2027-01-01" }, { RATE: "126,500,20000000" },
    { GITHUB_RUN_ID: "124" }, { REVIEWED_REVISION: "b".repeat(40) }, { GENERATION: "incremental" }])
    assert.notEqual(hash(makePlan(inputs, { ...live, ...patch }, now).plan), hash(plan));
  const altered = structuredClone(inputs);
  altered.packets[0].evidence[0].excerpt += "x";
  assert.notEqual(hash(makePlan(altered, live, now).plan), hash(plan));
  altered.packets[0].evidence[0].excerpt = "x".repeat(65536);
  assert.throws(() => makePlan(altered, live, now));
  assert.throws(() => makePlan({ ...inputs, packets: [] }, live, now), /No affected/);
});

test("bad approval, wrong source or unaffordable plan spends nothing", async t => {
  const { run, calls } = fixture(t);
  const env = approved(small);
  for (const patch of [
    { MODEL: "auto" }, { MODEL: "gpt-latest" }, { MODEL: "gpt-other" },
    { RATE: "1,1,1" }, { RATE: "1,1,25000001" }, { RATE: "0,1,100" }, { RATE: "125.0,500,10000" },
    { RATE: "999999,999999,25000000" }, { EXPIRES: String(now / 1000) },
    { EXPIRES: "1900100000" }, { GITHUB_RUN_ID: "456" }, { INPUT_DIGEST: "0".repeat(64) },
    { KNOWLEDGE_APPROVAL: "" }, { GITHUB_RUN_ATTEMPT: "2" }, { GITHUB_WORKFLOW_SHA: "wrong" },
    { GITHUB_REPOSITORY: "another/repo" }, { GITHUB_REF: "refs/heads/develop" },
    { GITHUB_EVENT_NAME: "push" }, { MAIN_HEAD: "moved" }, { OPENAI_API_KEY: "" },
  ]) await assert.rejects(run({ ...env, ...patch }));
  await assert.rejects(run(env, { ...small, sourceSha256: "f".repeat(64) }));
  await assert.rejects(run(env, small, { head: () => "moved" }));
  assert.equal(calls.length, 0);
});

test("full mock rehearsal and all-domain synthetic Responses transport replay exact review bytes offline", async t => {
  const { run, calls, directory } = fixture(t);
  const mock = { ...live, MODE: "mock", MODEL: "", RATE: "", EXPIRES: "", OPENAI_API_KEY: "" };
  const offline = approved(inputs, mock);
  const result = await run(offline, inputs);
  assert.equal(calls.length, 0);
  assert.equal(result.responses.length, inputs.packets.length);
  const folder = path.join(directory, "knowledge-candidates");
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, "inputs.json"), JSON.stringify(inputs));
  const cli = digest => execFileSync(process.execPath, [path.resolve("scripts/manual/factory.mjs"), "mock"], {
    cwd: directory, stdio: "pipe", env: { MODE: "mock", GENERATION: "full", REVIEWED_REVISION: revision,
      GITHUB_RUN_ID: offline.GITHUB_RUN_ID, INPUT_DIGEST: digest },
  });
  assert.throws(() => cli(hash("wrong")));
  assert.equal(JSON.parse(cli(offline.INPUT_DIGEST)).resultSha256, hash(result));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(folder, "responses.json"))), result);
  assert.throws(() => cli(offline.INPUT_DIGEST));
  const mocked = candidateFor(inputs, result.plan, result.responses);
  const promotion = { REVIEWED_REVISION: revision, SOURCE_RUN: "123", APPROVE_DIGEST: hash(mocked) };
  assert.throws(() => validateCandidate(Buffer.from(JSON.stringify(mocked)), promotion));

  const paidShape = fixture(t);
  const { plan, responses } = await paidShape.run(approved(inputs), inputs);
  assert.equal(paidShape.calls.length, inputs.packets.length);
  assert.equal(responses.length, inputs.packets.length);
  assert.equal(responses[0].estimatedMicroUsd, 425);
  const candidate = candidateFor(inputs, plan, responses);
  assert.equal(candidate.report.status, "unapproved");
  assert.equal(candidate.report.quality.ready, true);
  assert.equal(candidate.report.executionComplete, true);
  assert.equal(candidate.report.mechanicallyValid, true);
  assert.equal(candidate.report.counts.accepted, 0);
  assert.equal(candidate.report.releaseReady, false);
  const preview = candidate.report.preview;
  const storage = preview.concepts.find(c => c.domain === "storage");
  assert(storage.relatedConceptIds.includes("plugin-registration:overview"));
  assert(preview.recipes.some(r => new Set(r.steps.map(s => s.subject)).size > 1));
  assert(preview.grammar.some(r => r.relation === "avoid"));
  const bytes = Buffer.from(JSON.stringify(candidate));
  const env = { ...promotion, APPROVE_DIGEST: hash(candidate) };
  assert.deepEqual(validateCandidate(bytes, env), candidate);
  for (const patch of [{ APPROVE_DIGEST: "" }, { SOURCE_RUN: "124" }, { REVIEWED_REVISION: "bad" }])
    assert.throws(() => validateCandidate(bytes, { ...env, ...patch }));
  assert.throws(() => validateCandidate(Buffer.concat([bytes, Buffer.from(" ")]), env));
  assert.throws(() => candidateFor(inputs, plan, responses.slice(1)));
  const changed = structuredClone(candidate);
  changed.responses[0].estimatedMicroUsd++;
  assert.throws(() => validateCandidate(Buffer.from(JSON.stringify(changed)), { ...env, APPROVE_DIGEST: hash(changed) }));
  assert.throws(() => candidateFor({ ...inputs, contractSha256: "1".repeat(64) }, plan, responses));
});

test("an interrupted, expired or moved run stops before the next request, never retries or leaks private data", async t => {
  for (const stop of ["moved", "expired", "revoked", "provider"]) {
    const env = approved(small);
    const { run, calls, directory } = fixture(t, { mutate: (response, n) => {
      if (stop === "provider" && n === 2) response.error = "private";
      if (stop === "revoked") env.KNOWLEDGE_APPROVAL = "";
    } });
    await assert.rejects(run(env, small, {
      head: () => stop === "moved" && calls.length ? "moved" : revision,
      now: () => stop === "expired" && calls.length ? now + 3600001 : now,
    }));
    const count = stop === "provider" ? 2 : 1;
    assert.equal(calls.length, count);
    await assert.rejects(run());
    assert.equal(calls.length, count);
    const log = fs.readFileSync(path.join(directory, "ledger.json"), "utf8");
    const ledger = JSON.parse(log);
    assert.equal(ledger.status, "incomplete");
    assert.equal(ledger.entries.length, count);
    assert.equal(ledger.pending.length, small.packets.length - count);
    assert.equal(ledger.accounting.reported, count);
    assert.equal(ledger.accounting.estimatedMicroUsd, count * 425);
    assert.doesNotMatch(log, /synthetic-test-only|never-log|private|excerpt|instructions/);
  }
});

test("refusal, redirect, timeout, oversized output, duplicate keys, missing or excess usage are terminal", async t => {
  const failures = [
    { status: 307 }, { status: 429 }, { status: 503 }, { raw: "x".repeat(65537) }, { raw: "private" },
    { timeout: true },
    ...[
      r => { r.model = "other"; }, r => { r.service_tier = "fast"; }, r => { r.usage = null; },
      r => { r.usage = { input_tokens: 9e4, output_tokens: 5, total_tokens: 90005 }; },
      r => { r.usage = { input_tokens: 1, output_tokens: 4097, total_tokens: 4098 }; },
      r => { r.output[0].content[0].type = "refusal"; },
      r => { r.output[0].content[0].text = "{}"; },
      r => { r.output[0].content[0].text = r.output[0].content[0].text.replace("{", '{"domain":"duplicate",'); },
    ].map(mutate => ({ mutate })),
  ];
  for (const settings of failures) {
    const { run, calls } = fixture(t, settings);
    await assert.rejects(run(approved(small), small, {
      timeout: ms => {
        assert(ms > 0 && ms <= 45000);
        const controller = new AbortController();
        if (settings.timeout) setTimeout(() => controller.abort(), 5);
        return controller.signal;
      },
    }), /^Error: (transport-error|timeout|rejected-response)$/);
    assert.equal(calls.length, 1);
  }
});

test("promotion CLI in a disposable checkout preserves rejected input and rebinds a real version-only build", async t => {
  const { directory: cwd, run } = fixture(t);
  const { plan, responses } = await run(approved(inputs), inputs);
  const candidate = candidateFor(inputs, plan, responses);
  const read = file => fs.readFileSync(path.join(cwd, file), "utf8");
  const write = (file, bytes) => fs.writeFileSync(path.join(cwd, file), bytes);
  for (const file of ["scripts", "src", "tests", "docs", "dist", "examples", "package.json", "tsconfig.json",
    "vitest.config.ts", "package-lock.json", "CHANGELOG.md", ".release-please-manifest.json", "tsconfig.build.json", "webpack.config.cjs", "webpack.ui.config.cjs", "extract-dom-classes.cjs", "Assistant.md"])
    fs.cpSync(file, path.join(cwd, file), { recursive: true });
  fs.symlinkSync(path.resolve("node_modules"), path.join(cwd, "node_modules"), "dir");
  fs.mkdirSync(path.join(cwd, "knowledge-candidates"));
  write("knowledge-candidates/candidate.json", JSON.stringify(candidate));
  const clean = { HOME: cwd, PATH: process.env.PATH, TMPDIR: cwd };
  const command = (bin, args, env = {}) => execFileSync(bin, args, {
    cwd, stdio: "pipe", timeout: 120000, env: { ...clean, ...env },
  });
  const digest = hash(candidate);
  const decide = (...args) => command(process.execPath,
    ["scripts/manual/decisions.mjs", "knowledge-candidates/candidate.json", ...args]).toString().trim();
  const decisions = JSON.parse(decide());
  assert.equal(decisions.candidateSha256, digest);
  assert(decisions.decisions.length > 0);
  assert.deepEqual(decisions.decisions, candidate.report.review);
  const decideFile = "knowledge-candidates/decisions.json";
  write(decideFile, JSON.stringify(decisions));
  assert.throws(() => decide(decideFile), "pending reviews");
  for (const d of decisions.decisions) d.decision = "accept";
  decisions.decisions[0].decision = "reject";
  write(decideFile, JSON.stringify(decisions));
  assert.throws(() => decide(decideFile), "rejected claim");
  decisions.decisions[0].decision = "accept";
  write(decideFile, JSON.stringify(decisions));
  const decisionsSha = decide(decideFile);
  const promote = (approvedDigest, DECISIONS_SHA = decisionsSha) => command(process.execPath, ["scripts/manual/promote.mjs"], {
    DECISIONS_SHA,
    APPROVE_DIGEST: approvedDigest, SOURCE_RUN: plan.runId, REVIEWED_REVISION: plan.revision,
    GITHUB_SHA: plan.revision, GITHUB_REF: "refs/heads/main", GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_ACTIONS: "true",
  });
  const file = "scripts/knowledge/generated.json";
  const previous = read(file);
  assert.throws(() => promote(hash("wrong")));
  assert.throws(() => promote(digest, hash("wrong decisions")));
  assert.throws(() => promote(digest, ""));
  assert.equal(read(file), previous);
  promote(digest);
  const reviewed = read(file);
  assert.equal(JSON.parse(reviewed).approval.candidateSha256, digest);
  assert.deepEqual(JSON.parse(reviewed).decisions, decisions.decisions);
  assert.throws(() => promote(digest), "stale previous source");
  assert.equal(read(file), reviewed);
  const compile = () => command(process.execPath, ["scripts/generate-knowledge.mjs"]);
  compile();
  const artifact = read("dist/knowledge.json");
  compile();
  assert.equal(read("dist/knowledge.json"), artifact);
  const before = JSON.parse(artifact);
  assert.equal(before.status, "generated");
  const release = () => command(process.execPath, ["scripts/generate-knowledge.mjs", "--release"]);
  const build = () => command("npm", ["--offline", "run", "build"]);
  function versionOnly(version) {
    const pkg = JSON.parse(read("package.json"));
    const lock = JSON.parse(read("package-lock.json"));
    assert.notEqual(version, pkg.version, "version mutation did not change the package");
    pkg.version = lock.version = lock.packages[""].version = version;
    for (const [name, obj] of [["package.json", pkg], ["package-lock.json", lock], [".release-please-manifest.json", { ".": version }]])
      write(name, JSON.stringify(obj, null, 2) + "\n");
  }
  // Apply #106's four-file release delta on top of the corrected package.
  // CI can run without the remote PR ref or the original Git object.
  const delta = JSON.parse(read("scripts/knowledge/release-106.json"));
  const starting = before.sdk.version;
  const nextPatch = version => version.replace(/\d+$/, n => String(Number(n) + 1));
  if (starting !== delta.version) versionOnly(delta.version);
  if (!read("CHANGELOG.md").includes("## [" + delta.version + "]")) {
    const beforeNotes = read("CHANGELOG.md");
    write("CHANGELOG.md", beforeNotes.replace("## [1.16.1]", delta.section + "## [1.16.1]"));
    assert.notEqual(read("CHANGELOG.md"), beforeNotes);
  }
  write(file, JSON.stringify(emptySource, null, 2) + "\n");
  build();
  const guide = () => JSON.parse(read("dist/knowledge.json"));
  assert.equal(guide().sdk.version, "1.17.0");
  assert.equal(guide().status, "not_generated");
  assert.throws(release, /bootstrap/);
  write(file, reviewed);
  compile();
  release();
  const after = guide();
  assert.equal(after.sdk.version, "1.17.0");
  if (starting !== delta.version) assert.notEqual(after.sdk.contentsSha256, before.sdk.contentsSha256);
  assert.deepEqual({ ...after, sdk: before.sdk }, before);
  assert.equal(read(file), reviewed);
  const storage = "src/StoreJson.ts";
  // Also prove an actual version-only rebind when CI starts on the release PR.
  const maintenance = nextPatch(after.sdk.version);
  if (starting === delta.version) {
    versionOnly(maintenance);
    build();
    assert.equal(guide().sdk.version, maintenance);
    assert.notEqual(guide().sdk.contentsSha256, after.sdk.contentsSha256);
    assert.deepEqual({ ...guide(), sdk: after.sdk }, after);
    versionOnly(delta.version);
  }
  const oldText = read(storage);
  const writer = inputs.packets.find(p => p.domain === "storage").evidence.find(e => e.role === "json-write");
  const project = new Project({ useInMemoryFileSystem: true });
  const unit = project.createSourceFile(storage, oldText);
  const declaration = unit.getDescendants().find(node => node.getText() === writer.excerpt && node.rename);
  assert(declaration);
  declaration.rename(declaration.getName() + "Next");
  write(storage, unit.getFullText());
  assert.notEqual(read(storage), oldText);
  build();
  assert.equal(guide().status, "stale");
  assert.throws(release, /bootstrap/);
  versionOnly(maintenance);
  build();
  assert.equal(guide().sdk.version, maintenance);
  assert.equal(guide().status, "stale");
  assert.deepEqual(guide().concepts, []);
  release();
  assert.equal(read(file), reviewed);
});
