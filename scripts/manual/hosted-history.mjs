// One closed historical exception. The two GitHub archive hashes and inner
// candidate hashes are independent pins. No artifact, CLI flag or environment
// variable can choose a different revision, repository, run or payload.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sha256Buffer } from "../lib/authoring-api-lib.mjs";
import { binding } from "../lib/knowledge.mjs";
import { regularFile } from "../lib/package-path.mjs";
import { verifySdkIdentity } from "../lib/verify-sdk-identity.mjs";
import { hash } from "./proposal-contract.mjs";
import { generationInputs } from "./review.mjs";

const root = fs.realpathSync(fileURLToPath(new URL("../../", import.meta.url)));
const worker = fileURLToPath(new URL("./hosted-history-worker.mjs", import.meta.url));
const revision = "1d4b11c71a3cacb85d462edc2ba01baaf86c0c92";
const repository = "anikitenko/fdo-sdk";
const workflow = ".github/workflows/knowledge-propose.yml";
const runs = [{
  runId: "52688218070", runNumber: 18, artifactId: "18215915568",
  archiveSha256: "1433aca8533e96b980fef7abbb808adf213d06a7d8e7397c13145b0a5a96c73e",
  candidateSha256: "8f7b1ec3676ca81a36f703da471661e4627791b9fd4bb7762884c5a4f42b7893",
  planSha256: "868a7526e5f3daf5bbaf3c406ca782f111bf3df96aac7ada9ca34efedc487a3d",
  inputsSha256: "ea1806ce6dc5018d48039cb0ccb1d5ba46a0f19135d76ff0ea7a6846b37a3ef8",
  responsesSha256: "fe29627e6bfc55836f1457dd88fe6bee53d574672cc3bc112171bdf0e2bd8268",
  ledgerSha256: "0174f6dd789016ce2159cf30f92d97974355ded9db90b0d359a27f01d6cc17ee",
  archives: {
    "knowledge-debug": [18215595452, "2c58a0b4808c0540da672fd031171fd56672f3505eed858612c1a0d588e504a2"],
    "public-context": [18214633191, "139d3893b2ed8956c7a01bbbbe7a714885d40ed66c8386c96dd4cfe927640c24"],
    "domain-responses": [18213949035, "f35a689dcd2cac9f9d8058a805ab7e8c86ca0a3ff3cc218d0e5e2a82f861500f"],
    usage: [18213874162, "4264386220c77a032ec0e138dca32fc4ec441c0ea8e5a0ca2cf861a5b55a75f7"],
  },
}, {
  runId: "52689934551", runNumber: 19, artifactId: "18216515804",
  archiveSha256: "456dd207264c32c8eecf677b413ab3a77aa581b5e798e14155cb767a8f1c46b9",
  candidateSha256: "f8a08b35e42fdd74575d6798612c7d6fb6f4e69cd071902c1dc412caa590fef0",
  planSha256: "a0cc82f9750ac18772a4be88df44e13fbfd18b1158fa782557730ff8f2e11ed5",
  inputsSha256: "5307c0b038d9f6b35c8c857d66a6b5ae0e7f557ec7ac703864ff8cb317d5da3b",
  responsesSha256: "153e4e0d5d1c80ab9efed050af2c3cbb597aefdd29bde7dc7f9310773c089b4f",
  ledgerSha256: "f5f2d6755a93dca1f5466a5dd4e10c4d4907a3aa48a9561dae36b03aebb0cc3b",
  archives: {
    "knowledge-debug": [18215861272, "381748b377a0b0022bd5a6f41b581b262dbdd40ad640af4b2dc0964ba9937778"],
    "domain-responses": [18215412202, "2f3f8712fcdb78576bafaa2521a4239c387fad01fcc9e1fbb517272e7d4fc866"],
    "public-context": [18214574592, "2f268e7828ddf12e7110bd0e9a4ce1433ad7a9af70edf5c929fc2747b0ec565a"],
    usage: [18214429437, "b2e161c0b1bc4bfdf5264705316b003ed217d663fb6ae2c34a5d5a8f5f118b6c"],
  },
}];

function verifyMetadata(run, listing, pin, archives) {
  assert(run.id === Number(pin.runId) && run.run_number === pin.runNumber && run.workflow_id === 472846667 &&
    run.path === workflow && run.head_sha === revision && run.head_branch === "main" && run.run_attempt === 1 &&
    run.event === "workflow_dispatch" && run.display_title === "SDK Knowledge Factory (live)" &&
    run.status === "completed" && run.conclusion === "success", "Wrong historical live run");
  for (const repo of [run.repository, run.head_repository])
    assert(repo.id === 928997560 && repo.full_name === repository, "Wrong historical repository");
  assert(listing.total_count === listing.artifacts.length && listing.total_count === Object.keys(archives).length);
  for (const [name, [id, digest]] of Object.entries(archives)) {
    const artifact = listing.artifacts.find(a => a.id === id);
    assert(artifact?.name === name && artifact.digest === "sha256:" + digest, "Wrong artifact or GitHub digest");
    assert.deepEqual(artifact.workflow_run, { id: run.id, repository_id: run.repository.id,
      head_repository_id: run.head_repository.id, head_branch: "main", head_sha: revision });
  }
}

function readArchive(directory, pin) {
  const relative = name => pin.runId + "/" + name;
  const read = (name, digest) => {
    const file = regularFile(directory, relative(name));
    assert(fs.statSync(file).size <= 8 * 1024 * 1024, "Oversized historical file");
    const bytes = fs.readFileSync(file);
    if (digest) assert(sha256Buffer(bytes) === digest, "Changed historical " + relative(name));
    return bytes;
  };
  // Hosted preflight can still authenticate both candidate archives after
  // the one-day traces expire. Audit every additional archived byte locally.
  const archives = { "unapproved-candidate": [Number(pin.artifactId), pin.archiveSha256], ...pin.archives };
  const present = name => fs.existsSync(path.join(directory, relative(name)));
  read("unapproved-candidate.zip", pin.archiveSha256);
  const candidate = JSON.parse(read("candidate.json", pin.candidateSha256));
  if (present("run.json") || present("artifacts.json"))
    verifyMetadata(JSON.parse(read("run.json")), JSON.parse(read("artifacts.json")), pin, archives);
  for (const [name, [, digest]] of Object.entries(pin.archives))
    if (present(name + ".zip")) read(name + ".zip", digest);
  for (const name of ["plan", "inputs", "ledger", "responses"])
    if (present(name + ".json")) read(name + ".json", pin[name + "Sha256"]);
  return candidate;
}

function checkSdkFiles(owner) {
  // Package scripts for the factory can change without changing the SDK.
  // Preserve the build commands and the entire public package contract.
  const manifest = dir => {
    const { scripts, ...pkg } = JSON.parse(fs.readFileSync(regularFile(dir, "package.json")));
    const build = Object.entries(scripts).filter(([key]) => /^build(:|$)/.test(key));
    return hash({ pkg, build });
  };
  assert(manifest(root) === manifest(owner), "Changed SDK manifest");
  const files = ["package-lock.json", "tsconfig.json", "tsconfig.build.json", "vitest.config.ts",
    "webpack.config.cjs", "webpack.ui.config.cjs", "extract-dom-classes.cjs", "scripts/typescript-compiler.cjs",
    "scripts/generate-authoring-api.mjs", "scripts/generate-esm-exports.cjs", "scripts/generate-ui-contract.cjs"];
  // Also cover implementation helpers which a sampled packet might omit.
  for (const dir of ["src", "examples", "tests"]) {
    const list = base => fs.readdirSync(path.join(base, dir), { recursive: true })
      .filter(file => file.endsWith(".ts")).sort();
    const paths = list(owner);
    assert(hash(paths) === hash(list(root)), "Changed SDK file set");
    for (const name of paths) files.push(dir + "/" + name);
  }
  for (const name of files)
    assert(fs.readFileSync(regularFile(owner, name)).equals(fs.readFileSync(regularFile(root, name))),
      "Changed historical SDK input " + name);
}

// Use a fixed, local Git object, a clean output directory and the checkout's
// locked dependencies. Never execute a command or path from a candidate.
function originalCompiler(envelopes) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sdk-hosted-replay-")));
  const env = { HOME: tmp, PATH: process.env.PATH, CI: "true", GIT_NO_REPLACE_OBJECTS: "1" };
  const run = (bin, args, options) => execFileSync(bin, args, {
    env, cwd: tmp, timeout: 180000, maxBuffer: 16 * 1024 * 1024, stdio: "pipe", ...options,
  });
  try {
    run("git", ["merge-base", "--is-ancestor", revision, "HEAD"], { cwd: root });
    const tar = path.join(tmp, "owner.tar");
    run("git", ["archive", "--format=tar", "--output=" + tar, revision], { cwd: root });
    run("tar", ["-xf", tar]);
    checkSdkFiles(tmp);
    fs.symlinkSync(path.join(root, "node_modules"), path.join(tmp, "node_modules"), "dir");
    run("npm", ["--offline", "run", "build"]);
    return JSON.parse(run(process.execPath, [worker], { input: JSON.stringify(envelopes) }));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function changes([before, after]) {
  const selected = new Set(after.plan.packets.map(p => p.domain));
  const comparison = rows => {
    const [a, b] = [before, after].map(c => new Map(rows(c.report.preview).map(r => [r.id, hash(r)])));
    const lost = [...a.keys()].filter(id => !b.has(id));
    const gained = [...b.keys()].filter(id => !a.has(id));
    const shared = [...b.keys()].filter(id => a.has(id));
    const changed = shared.filter(id => a.get(id) !== b.get(id));
    const repeated = shared.filter(id => selected.has(id.split(":")[0]) && a.get(id) === b.get(id));
    return { before: a.size, after: b.size, lost, gained, shared: shared.length, changed, repeated };
  };
  return {
    replacedDomains: [...selected],
    records: comparison(data => [...data.concepts, ...data.grammar, ...data.recipes]),
    edges: comparison(data => data.concepts.flatMap(c => c.relatedSymbolIds.map(target => ({ id: c.id + "->" + target })))),
    sources: comparison(data => data.sources),
    regressed: after.report.quality.gaps.filter(gap => !before.report.quality.gaps.includes(gap)),
    closed: before.report.quality.gaps.filter(gap => !after.report.quality.gaps.includes(gap)),
  };
}

// The second generation embeds the original paid receipts. A later validation
// or promotion job can replay both exact candidates without embedding either
// report or depending on mutable GitHub retention.
export function replayHostedPair(envelope, inputs) {
  assert(hash(envelope) === runs[1].responsesSha256, "Unrecognized historical pair");
  const { plan, responses, candidateSha256 } = envelope.plan.repair;
  assert(candidateSha256 === runs[0].candidateSha256 && hash({ plan, responses }) === runs[0].responsesSha256,
    "Wrong original parent");
  const { sourceSha256, contractSha256, previousSha256, packets, retained } = inputs;
  assert(hash({ sourceSha256, contractSha256, previousSha256, packets, retained }) === runs[0].inputsSha256 &&
    hash(generationInputs("full")) === runs[0].inputsSha256, "Historical SDK evidence changed");
  const api = JSON.parse(fs.readFileSync(regularFile(root, "dist/authoring-api.json")));
  const sdk = binding(root, api);
  assert(sdk.version === "1.16.1" && sdk.sdkApiVersion === "1.2.0", "Wrong historical SDK");
  verifySdkIdentity(root, api);
  const results = originalCompiler([{ plan, responses }, envelope]);
  const candidates = results.map(r => r.candidate);
  const provenance = runs.map(({ archives, ...pin }, i) => {
    const { candidate, inputsSha256, ledgerSha256 } = results[i];
    const { plan } = candidate;
    assert(hash(candidate) === pin.candidateSha256 && hash(plan) === pin.planSha256 &&
      plan.revision === revision && plan.runId === pin.runId && plan.version === "factory-v5" &&
      plan.mode === "full" && plan.profile.mode === "live" && plan.resume === null,
      "Historical candidate replay failed");
    assert(inputsSha256 === pin.inputsSha256 && ledgerSha256 === pin.ledgerSha256,
      "Historical SDK inputs or metered usage differ");
    return { repository, workflow, event: "workflow_dispatch", branch: "main", attempt: 1,
      action: "live", status: "completed", conclusion: "success", revision, ...pin, model: plan.profile.model };
  });
  return { candidates, provenance, changes: changes(candidates) };
}

export function replayHostedHistory(directory, inputs) {
  const [original, repair] = runs.map(pin => readArchive(directory, pin));
  const { plan, responses } = repair;
  assert(hash(original) === plan.repair.candidateSha256, "Original run missing from repair ancestry");
  return replayHostedPair({ plan, responses }, inputs);
}
