// Stateful doubles for the very same entry points called by the workflow.
// Only npm pack runs locally. No Git refs, provider or registry calls.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { load } from "js-yaml";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { npmOutcome, reconcile } from "../reconcile-release.mjs";
import { rehearsalArchive } from "./evaluation/rehearse.mjs";
import { extractArchive } from "../lib/package-archive.mjs";

const workflow = load(fs.readFileSync(".github/workflows/release-please.yml", "utf8"));
const sha = "1".repeat(40), other = "2".repeat(40), tree = "3".repeat(40);
const repo = "anikitenko/fdo-sdk", name = "@anikitenko/fdo-sdk";
const pending = "autorelease: pending";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "release-tests-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const original = rehearsalArchive(dir);
const cache = new Map();
function packed(version) {
  if (!cache.has(version)) {
    // These copies exercise transfer and registry identity. The factory CLI
    // suite separately rebuilds and verifies the actual #106 version delta.
    const cwd = path.join(dir, version);
    extractArchive(original, cwd);
    for (const file of ["package.json", "dist/knowledge.json"]) {
      const target = path.join(cwd, file);
      const json = JSON.parse(fs.readFileSync(target));
      (json.sdk ?? json).version = version;
      fs.writeFileSync(target, JSON.stringify(json));
    }
    const [pack] = JSON.parse(execFileSync("npm", ["pack", "--offline", "--ignore-scripts", "--json",
      "--pack-destination", cwd], { cwd, env: { HOME: dir, PATH: process.env.PATH } }));
    cache.set(version, fs.readFileSync(path.join(cwd, pack.filename)));
  }
  return cache.get(version);
}

function simulate(version = "1.17.0") {
  const tag = "fdo-sdk-v" + version;
  const bytes = packed(version);
  const digest = createHash("sha256").update(bytes).digest("hex");
  const dist = { integrity: "sha512-" + createHash("sha512").update(bytes).digest("base64") };
  const pr = { number: 106, merged_at: "2026-12-29", merge_commit_sha: sha, base: { ref: "main" },
    head: { ref: "release-please--branches--main--components--fdo-sdk", repo: { full_name: repo } },
    labels: [{ name: pending }] };
  const state = { pr, main: sha, head: sha, tag: null, release: null, registry: null,
    publish: "submitted", comments: [], archives: [], tags: 0, releases: 0, verifications: 0,
    artifact: { id: 88, workflow_run: { id: 42 }, name: "verified-sdk-" + sha, expired: false }, bytes };
  const io = {
    head: () => state.head,
    ancestor: commit => commit === sha && [sha, other].includes(state.head),
    tree: () => tree,
    read(commit, file) {
      assert.equal(commit, sha);
      if (file === "CHANGELOG.md") return "## [" + version + "](link)\n* SDK release\n## [earlier]";
      return JSON.stringify({ name, version, packages: { "": { version } }, ".": state.manifest ?? version });
    },
    list(route) {
      if (route === "issues/106/comments") return state.comments;
      assert.match(route, /^issues\?state=closed&labels=/);
      return pr.labels.some(l => l.name === pending) ? [{ number: 106, pull_request: {} }] : [];
    },
    api(route, method = "GET", data) {
      if (route === "pulls/106") return pr;
      if (route === "compare/" + sha + "...main") return { merge_base_commit: { sha: state.diverged ? other : sha } };
      if (route === "git/ref/heads/main") return { object: { sha: state.main } };
      if (route === "actions/artifacts?name=verified-sdk-" + sha) return { total_count: state.verifications };
      if (route === "actions/artifacts/88") return state.artifact;
      if (route === "actions/runs/42") return { path: ".github/workflows/release-please.yml", head_branch: "main",
        head_repository: { full_name: repo }, event: "push" };
      if (route === "git/ref/tags/" + tag) return state.tag;
      if (route === "releases/tags/" + tag) return state.release;
      if (route === "issues/106/comments" && method === "POST") {
        state.comments.push({ ...data, user: { login: "github-actions[bot]", type: "Bot" } });
        return;
      }
      if (route === "git/refs" && method === "POST") {
        assert(!state.tag);
        assert.deepEqual(data, { ref: "refs/tags/" + tag, sha });
        state.tags++;
        state.tag = { ref: data.ref, object: { sha, type: "commit" } };
        return;
      }
      if (route === "releases" && method === "POST") {
        if (state.failRelease) throw Error("GitHub release failed");
        assert.equal(data.target_commitish, sha);
        assert.equal(data.body, "* SDK release");
        state.releases++;
        state.release = data;
        return;
      }
      if (route === "issues/106/labels" && method === "POST") {
        pr.labels.push({ name: data.labels[0] });
        return;
      }
      if (route === "issues/106/labels/" + encodeURIComponent(pending) && method === "DELETE") {
        if (state.failLabel) throw Error("pending label still present");
        pr.labels = pr.labels.filter(l => l.name !== pending);
        return;
      }
      assert.fail("unexpected operation " + method + " " + route);
    },
    archive: () => state.bytes,
    registry(v) {
      assert.equal(v, version);
      if (state.offline) throw Error("registry unavailable");
      return state.registry;
    },
    publish() {
      state.archives.push(state.bytes);
      if (state.outageAfterSubmit) state.offline = true;
      if (state.publish === "submitted" || state.accepted) state.registry = { name, version, dist };
      return state.publish;
    },
  };
  const env = { GITHUB_REPOSITORY: repo, GITHUB_SHA: sha, GITHUB_WORKFLOW_SHA: sha, GITHUB_RUN_ID: "42",
    GITHUB_REF: "refs/heads/main" };
  async function start() {
    state.head = state.main;
    env.GITHUB_SHA = env.GITHUB_WORKFLOW_SHA = state.head;
    const result = await reconcile("intent", io, env);
    if (!result.artifact && result.release === "true") state.verifications++;
    Object.assign(env, { RELEASE_SHA: result.commit, RELEASE_TREE: result.tree, RELEASE_PR: result.pr,
      EXPECTED: result.digest || digest, ARCHIVE_RUN: result.run || env.GITHUB_RUN_ID, ARTIFACT_ID: result.artifact || "88" });
    state.head = sha;
    if (result.release === "true" && !result.artifact && !state.interruptBeforeReceipt)
      await reconcile("record", io, env);
    return result;
  }
  return { state, env, start, run: (action, patch) => reconcile(action, io, { ...env, ...patch }) };
}

test("only an exact merged Release Please PR on main with a verified tree is eligible", async () => {
  const { run, state } = simulate();
  for (const patch of [{ GITHUB_REF: "refs/heads/feature" }, { GITHUB_SHA: other }, { GITHUB_WORKFLOW_SHA: other }])
    await assert.rejects(run("intent", patch));
  for (const patch of [{ merged_at: null }, { merge_commit_sha: other }, { labels: [] }, { head: { repo: { full_name: "fork" } } }]) {
    const fixture = simulate();
    Object.assign(fixture.state.pr, patch);
    await assert.rejects(fixture.start());
  }
  state.manifest = "1.16.1";
  await assert.rejects(run("intent"));
});

test("main advancing permits the same ancestor before tagging, divergence and mismatched dispatch fail closed", async () => {
  const { start, run, state } = simulate();
  assert.equal((await start()).tag, "fdo-sdk-v1.17.0");
  state.main = other;
  state.diverged = true;
  await assert.rejects(run("tag"));
  state.diverged = false;
  for (const patch of [{ RELEASE_TREE: other }, { RELEASE_SHA: other }, { EXPECTED: "0".repeat(64) }])
    await assert.rejects(run("tag", patch));
  assert.equal(state.tags, 0);
  await run("tag");
  assert.equal(state.tag.object.sha, sha);
  assert.equal(state.release.target_commitish, sha);
});

for (const whole of [false, true]) test("tag survives release failure and " + (whole ? "whole-workflow" : "failed-job") + " retry", async () => {
  const { start, run, state, env } = simulate();
  await start();
  state.failRelease = true;
  await assert.rejects(run("tag"), /GitHub release failed/);
  state.failRelease = false;
  if (whole) {
    state.main = other;
    env.GITHUB_RUN_ID = "43";
    assert.equal((await start()).artifact, "88");
    assert.equal(env.ARCHIVE_RUN, "42");
  }
  await run("tag");
  await run("tag");
  await run("publish");
  await run("label");
  assert.deepEqual([state.verifications, state.tags, state.releases, state.archives.length], [1, 1, 1, 1]);
});

test("lost receipt before tagging requires the original job and never a silent repack", async () => {
  const { state, start, run } = simulate();
  state.interruptBeforeReceipt = true;
  await start();
  await assert.rejects(start(), /unrecorded verification/);
  await run("record");
  await run("record");
  state.main = other;
  assert.equal((await start()).artifact, "88");
  await run("tag");
  assert.equal(state.verifications, 1);
  assert.equal(state.tag.object.sha, sha);
});

test("definite npm rejection permits only a retry with the same verified archive", async () => {
  const { state, start, run } = simulate();
  await start();
  await run("tag");
  state.publish = npmOutcome({ status: 1, stdout: JSON.stringify({ error: { code: "E403" } }) });
  await assert.rejects(run("publish"), /rejected/);
  await start();
  await run("tag");
  state.publish = "submitted";
  state.bytes = Buffer.concat([state.bytes, Buffer.from("x")]);
  await assert.rejects(run("publish"), /archive/);
  state.bytes = packed("1.17.0");
  await run("publish");
  await run("label");
  assert.equal(state.archives.length, 2);
  assert.deepEqual(state.archives[0], state.archives[1]);
});

const journalStates = state => state.comments.map(c => JSON.parse(c.body.split("\n").at(-1)).state);

for (const code of ["E401", "E403", "ENEEDAUTH", "EOTP"]) {
  test(code + " survives a failed follow-up lookup and permits exactly one verified retry", async () => {
    const { state, start, run } = simulate();
    await start();
    await run("tag");
    const original = Buffer.from(state.bytes);
    state.publish = npmOutcome({ status: 1, stdout: JSON.stringify({ error: { code } }) });
    state.outageAfterSubmit = true;
    await assert.rejects(run("publish"), /registry unavailable/);
    assert.deepEqual(journalStates(state), ["verified", "sending", "rejected"]);
    await assert.rejects(run("publish"), /registry unavailable/);

    state.offline = state.outageAfterSubmit = false;
    state.publish = "submitted";
    await start();
    await run("tag");
    await assert.rejects(run("publish", { RELEASE_SHA: other }));
    state.bytes = Buffer.concat([original, Buffer.from("x")]);
    await assert.rejects(run("publish"), /archive/);
    state.bytes = original;
    state.registry = { name, version: "1.17.0", dist: { integrity: "sha512-other" } };
    await assert.rejects(run("publish"), /conflicting registry/);
    assert.equal(state.archives.length, 1);
    state.registry = null;
    await run("publish");
    await run("publish");
    await run("label");
    assert.deepEqual(journalStates(state), ["verified", "sending", "rejected", "sending", "published"]);
    assert.deepEqual(state.archives, [original, original]);
    assert.equal(state.verifications, 1);
  });
}

test("matching registry identity after rejection and outage reconciles without another submission", async () => {
  const { state, start, run } = simulate();
  await start();
  await run("tag");
  state.publish = "rejected";
  state.accepted = state.outageAfterSubmit = true;
  await assert.rejects(run("publish"), /registry unavailable/);
  state.offline = false;
  await run("publish");
  await run("label");
  assert.equal(state.archives.length, 1);
  assert.deepEqual(journalStates(state), ["verified", "sending", "rejected", "published"]);
});

test("ambiguous accepted npm response reconciles SHA-512 before labels and never republishes", async () => {
  const { state, start, run } = simulate();
  await start();
  await run("tag");
  state.publish = npmOutcome({ status: 1, stdout: "timeout" });
  state.accepted = true;
  await run("publish");
  const integrity = state.registry.dist.integrity;
  state.registry.dist.integrity = "sha512-bad";
  await assert.rejects(run("label"), /registry/);
  state.registry.dist.integrity = integrity;
  state.failLabel = true;
  await assert.rejects(run("label"));
  await start();
  await run("tag");
  await run("publish");
  state.failLabel = false;
  await run("label");
  assert.deepEqual(state.pr.labels, [{ name: "autorelease: tagged" }]);
  assert.equal(state.archives.length, 1);
  assert.equal((await start()).release, "false");
});

test("unresolved publication or conflicting registry identity never permits blind retry", async () => {
  const { state, start, run } = simulate();
  await start();
  await run("tag");
  state.publish = "unknown";
  await assert.rejects(run("publish"), /unconfirmed/);
  await start();
  await run("tag");
  await assert.rejects(run("publish"), /ambiguous/);
  state.offline = true;
  await assert.rejects(run("publish"), /unavailable/);
  state.offline = false;
  state.registry = { name, version: "1.17.0", dist: { integrity: "sha512-other" } };
  await assert.rejects(run("publish"), /registry/);
  assert.equal(state.archives.length, 1);
});

test("expired, missing or conflicting evidence cannot trigger replacement, retag or publication", async () => {
  const { state, start, run } = simulate();
  await start();
  await run("tag");
  state.artifact.expired = true;
  await start();
  await assert.rejects(run("tag"), /lost archive/);
  state.artifact.expired = false;
  state.tag.object.sha = other;
  await assert.rejects(start(), /conflicting tag/);
  state.tag.object.sha = sha;
  state.release.target_commitish = other;
  await assert.rejects(run("publish"), /conflicting GitHub release/);
  state.release.target_commitish = sha;
  state.comments = [];
  await assert.rejects(start(), /without verified/);
  assert.deepEqual([state.verifications, state.tags, state.archives.length], [1, 1, 0]);
});

test("a subsequent maintenance release reconciles its own component tag and archive", async () => {
  const { state, start, run } = simulate("1.17.1");
  assert.equal((await start()).tag, "fdo-sdk-v1.17.1");
  for (const stage of ["tag", "publish", "label"]) await run(stage);
  assert.equal(state.registry.version, "1.17.1");
  assert.equal((await start()).release, "false");
});

test("production jobs run the reconciler with artifact ID, immutable checkout and pre-tag verification", () => {
  const { bootstrap, "release-please": please, verify, tag, publish, label } = workflow.jobs;
  assert.match(bootstrap.if, /refs\/heads\/main/);
  assert.equal(please.steps.find(s => s.uses?.startsWith("googleapis/")).with["skip-github-release"], true);
  assert.match(verify.if, /artifact == ''/);
  assert.match(tag.if, /skipped/);
  assert.match(JSON.stringify(verify), /generate-knowledge.mjs --release[\s\S]*verify-authoring-release[\s\S]*verified-sdk/);
  for (const [stage, job] of Object.entries({ tag, publish, label })) {
    assert.equal(job.steps[0].with.ref, "${{ needs.bootstrap.outputs.commit }}");
    assert(job.steps.some(s => s.with?.["artifact-ids"]));
    assert(job.steps.some(s => s.run === "node scripts/reconcile-release.mjs " + stage));
    assert.doesNotMatch(JSON.stringify(job), /npm pack|npm run build/);
    assert.match(job.env.EXPECTED, /bootstrap.outputs.digest.*verify.outputs.digest/);
  }
  for (const job of Object.values(workflow.jobs)) for (const step of job.steps)
    if (step.run) execFileSync("bash", ["-n"], { input: step.run });
});
