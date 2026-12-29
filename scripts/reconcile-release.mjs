// Release Please owns PR creation. Reconcile its pending merge, never the
// mutable tip of main. All external I/O is injected for offline workflow tests.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { inspectArchive } from "./lib/package-archive.mjs";

const repo = "anikitenko/fdo-sdk";
const name = "@anikitenko/fdo-sdk";
const pending = "autorelease: pending", tagged = "autorelease: tagged";
const prefix = "SDK release receipt v1\n";
const sha = /^[a-f0-9]{40}$/;
const number = /^[1-9][0-9]{0,18}$/;
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const has = (pr, label) => pr.labels.some(l => l.name === label);

async function authorized(io, pr) {
  assert(pr.merged_at && pr.base.ref === "main" && pr.head.repo?.full_name === repo &&
    pr.head.ref === "release-please--branches--main--components--fdo-sdk");
  const commit = pr.merge_commit_sha;
  assert(sha.test(commit) && number.test(pr.number));
  // The triggering checkout must contain the release. Check live ancestry
  // again before each transition, even on a failed-job-only rerun.
  assert(io.ancestor(commit), "release outside checkout ancestry");
  const comparison = await io.api("compare/" + commit + "...main");
  assert.equal(comparison.merge_base_commit.sha, commit, "release no longer on main");
  const tree = io.tree(commit);
  assert(sha.test(tree));
  const read = file => JSON.parse(io.read(commit, file));
  const pkg = read("package.json"), lock = read("package-lock.json");
  const { version } = pkg;
  assert.equal(pkg.name, name);
  assert(/^\d+\.\d+\.\d+$/.test(version));
  assert.equal(lock.version, version);
  assert.equal(lock.packages[""].version, version);
  assert.equal(read(".release-please-manifest.json")["."], version);
  return { pr: String(pr.number), commit, tree, version, tag: "fdo-sdk-v" + version };
}

async function journal(io, identity) {
  const route = "issues/" + identity.pr + "/comments";
  const rows = (await io.list(route)).filter(c =>
    c.user.login === "github-actions[bot]" && c.user.type === "Bot" && c.body.startsWith(prefix))
    .map(c => {
      assert.equal(c.created_at, c.updated_at, "edited release receipt");
      return JSON.parse(c.body.slice(prefix.length));
    });
  const receipt = rows[0]?.receipt;
  if (receipt) {
    assert.deepEqual(receipt.identity, identity);
    assert(number.test(receipt.run) && number.test(receipt.artifact) && /^[a-f0-9]{64}$/.test(receipt.digest));
  }
  let state = "new";
  const transitions = { new: ["verified"], verified: ["sending", "published"],
    sending: ["rejected", "published"], rejected: ["sending", "published"], published: [] };
  for (const row of rows) {
    assert(receipt && transitions[state].includes(row.state), "conflicting release receipts");
    assert.deepEqual(row.receipt, receipt);
    state = row.state;
  }
  return { receipt, state, async record(next, value = receipt) {
    assert(transitions[state].includes(next));
    await io.api(route, "POST", { body: prefix + JSON.stringify({ state: next, receipt: value }) });
    state = next;
  } };
}

async function refs(io, id) {
  const tag = await io.api("git/ref/tags/" + id.tag, "GET", null, true);
  if (tag) {
    assert.equal(tag.ref, "refs/tags/" + id.tag);
    assert(tag.object.type === "commit" && tag.object.sha === id.commit, "conflicting tag");
  }
  const release = await io.api("releases/tags/" + id.tag, "GET", null, true);
  if (release) assert(tag && !release.draft && !release.prerelease &&
    release.tag_name === id.tag && release.target_commitish === id.commit, "conflicting GitHub release");
  return { tag, release };
}

async function discover(io, env) {
  assert.equal(io.head(), env.GITHUB_SHA);
  const issues = await io.list("issues?state=closed&labels=" + encodeURIComponent(pending));
  const candidates = [];
  for (const issue of issues.filter(i => i.pull_request)) {
    const pr = await io.api("pulls/" + issue.number);
    if (pr.merged_at && has(pr, pending)) candidates.push(pr);
  }
  if (!candidates.length) {
    assert.equal((await io.api("git/ref/heads/main")).object.sha, env.GITHUB_SHA);
    // Only ordinary maintenance of an already tagged version is eligible.
    const version = JSON.parse(io.read(io.head(), "package.json")).version;
    assert(/^\d+\.\d+\.\d+$/.test(version));
    assert(await io.api("git/ref/tags/fdo-sdk-v" + version), "missing release intent");
    return { release: "false" };
  }
  assert.equal(candidates.length, 1, "ambiguous pending release");
  const id = await authorized(io, candidates[0]);
  const { receipt } = await journal(io, id);
  const { tag } = await refs(io, id);
  assert(!tag || receipt, "tag without verified archive receipt");
  if (!receipt) {
    const prior = await io.api("actions/artifacts?name=verified-sdk-" + id.commit);
    assert.equal(prior.total_count, 0, "unrecorded verification, rerun the original failed job without repacking");
  }
  return { release: "true", ...id, ...receipt && { run: receipt.run, artifact: receipt.artifact, digest: receipt.digest } };
}

function archiveIdentity(bytes, receipt) {
  assert.equal(hash(bytes), receipt.digest, "wrong verified archive");
  const files = inspectArchive(bytes);
  const pkg = JSON.parse(files.get("package.json"));
  const guide = JSON.parse(files.get("dist/knowledge.json"));
  assert.equal(pkg.name, name);
  assert.equal(pkg.version, receipt.identity.version);
  assert.equal(guide.sdk.version, pkg.version);
  return "sha512-" + createHash("sha512").update(bytes).digest("base64");
}

export async function reconcile(stage, io, env) {
  assert(env.GITHUB_REF === "refs/heads/main" && env.GITHUB_REPOSITORY === repo &&
    sha.test(env.GITHUB_SHA) && env.GITHUB_WORKFLOW_SHA === env.GITHUB_SHA);
  if (stage === "intent") return discover(io, env);
  assert(["record", "tag", "publish", "label"].includes(stage));
  assert(number.test(env.RELEASE_PR));
  const pr = await io.api("pulls/" + env.RELEASE_PR);
  const id = await authorized(io, pr);
  assert.equal(id.pr, env.RELEASE_PR);
  assert(has(pr, pending) || has(pr, tagged));
  assert.equal(io.head(), id.commit);
  assert.equal(env.RELEASE_SHA, id.commit);
  assert.equal(env.RELEASE_TREE, id.tree);
  const log = await journal(io, id);
  const receipt = { identity: id, run: env.ARCHIVE_RUN, artifact: env.ARTIFACT_ID, digest: env.EXPECTED };
  assert(number.test(receipt.run) && number.test(receipt.artifact) && /^[a-f0-9]{64}$/.test(receipt.digest));
  if (log.receipt) assert.deepEqual(log.receipt, receipt);
  else assert(stage === "record" && has(pr, pending) && env.GITHUB_RUN_ID === receipt.run);
  const artifact = await io.api("actions/artifacts/" + receipt.artifact);
  assert(!artifact.expired && String(artifact.id) === receipt.artifact &&
    String(artifact.workflow_run.id) === receipt.run && artifact.name === "verified-sdk-" + id.commit, "lost archive");
  const origin = await io.api("actions/runs/" + receipt.run);
  assert(origin.path === ".github/workflows/release-please.yml" && origin.head_branch === "main" &&
    origin.head_repository.full_name === repo && ["push", "workflow_dispatch"].includes(origin.event));
  if (stage === "record") {
    if (!log.receipt) await log.record("verified", receipt);
    return;
  }
  const integrity = archiveIdentity(io.archive(), receipt);
  const { tag, release } = await refs(io, id);
  const checkRegistry = async () => {
    const pkg = await io.registry(id.version);
    if (pkg === null) return false; // only an explicit registry 404
    assert(pkg?.name === name && pkg?.version === id.version &&
      pkg?.dist?.integrity === integrity, "conflicting registry identity");
    return true;
  };
  if (stage === "tag") {
    await checkRegistry();
    if (!tag) {
      assert(log.state === "verified", "missing previously created tag");
      await io.api("git/refs", "POST", { ref: "refs/tags/" + id.tag, sha: id.commit });
      assert((await refs(io, id)).tag);
    }
    if (!release) {
      assert.equal(log.state, "verified", "missing previously created GitHub release");
      const section = io.read(id.commit, "CHANGELOG.md").split(/^## /m).find(s => s.startsWith("[" + id.version + "]"));
      const body = section?.slice(section.indexOf("\n")).trim();
      assert(body);
      await io.api("releases", "POST", { tag_name: id.tag, target_commitish: id.commit, name: id.tag, body });
    }
    assert((await refs(io, id)).release);
    return;
  }
  assert(tag && release);
  const published = await checkRegistry();
  if (stage === "label") {
    assert(published && log.state === "published");
    if (!has(pr, tagged)) await io.api("issues/" + id.pr + "/labels", "POST", { labels: [tagged] });
    if (has(pr, pending)) await io.api("issues/" + id.pr + "/labels/" + encodeURIComponent(pending), "DELETE");
    return;
  }
  if (!published) {
    assert(["verified", "rejected"].includes(log.state), "ambiguous publication, reconcile registry before retry");
    await log.record("sending");
    const outcome = io.publish();
    // A registry outage must not erase a definite rejection of this attempt.
    if (outcome === "rejected") await log.record("rejected");
    if (!await checkRegistry()) {
      throw Error("publication unconfirmed: " + outcome);
    }
  }
  assert((await refs(io, id)).release);
  if (log.state !== "published") await log.record("published");
}

export function npmOutcome(result) {
  if (result.status === 0) return "submitted";
  // Only explicit authentication/access rejection permits a new attempt.
  // A timeout, HTTP 5xx or unexpected CLI output is always ambiguous.
  try {
    const { error } = JSON.parse(result.stdout);
    if (["E401", "E403", "ENEEDAUTH", "EOTP"].includes(error.code)) return "rejected";
  } catch {}
  return "unknown";
}

function runner(env) {
  const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
  const file = () => {
    const dir = path.join(env.RUNNER_TEMP, "verified");
    const files = fs.readdirSync(dir);
    assert(files.length === 1 && files[0].endsWith(".tgz"));
    const target = path.join(dir, files[0]);
    assert(fs.lstatSync(target).isFile());
    return target;
  };
  async function api(route, method = "GET", body, optional = false) {
    const response = await fetch("https://api.github.com/repos/" + repo + "/" + route, {
      method, redirect: "error", signal: AbortSignal.timeout(30000),
      headers: { authorization: "Bearer " + env.GH_TOKEN, "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (optional && response.status === 404) return null;
    assert(response.ok, "GitHub HTTP " + response.status);
    return response.status === 204 ? null : response.json();
  }
  return {
    api,
    async list(route) {
      const result = [];
      for (let page = 1; page <= 20; page++) {
        const batch = await api(route + (route.includes("?") ? "&" : "?") + "per_page=100&page=" + page);
        result.push(...batch);
        if (batch.length < 100) return result;
      }
      throw Error("release history exceeds bound");
    },
    head: () => git("rev-parse", "HEAD"),
    ancestor: commit => spawnSync("git", ["merge-base", "--is-ancestor", commit, "HEAD"]).status === 0,
    tree: commit => git("rev-parse", commit + "^{tree}"),
    read: (commit, file) => git("show", commit + ":" + file),
    archive: () => fs.readFileSync(file()),
    async registry(version) {
      const result = await fetch("https://registry.npmjs.org/@anikitenko%2ffdo-sdk/" + version,
        { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(20000) });
      if (result.status === 404) return null;
      assert(result.ok, "registry HTTP " + result.status);
      return result.json();
    },
    publish() {
      const { GH_TOKEN, ...npmEnv } = env;
      return npmOutcome(spawnSync("npm", ["publish", file(), "--ignore-scripts", "--provenance",
        "--access", "public", "--json", "--fetch-retries=0", "--registry=https://registry.npmjs.org/"],
      { timeout: 120000, encoding: "utf8", env: npmEnv }));
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const output = await reconcile(process.argv[2], runner(process.env), process.env);
  for (const [key, value] of Object.entries(output ?? {}))
    fs.appendFileSync(process.env.GITHUB_OUTPUT, key + "=" + value + "\n");
}
