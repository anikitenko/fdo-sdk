// Manual, mock-only. No provider adapter, credential reader or merge operation.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";

const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const profile = { id: "offline-alias-v1", requests: 1, inputBytes: 4096, outputBytes: 1024 };
const revision = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
assert.match(revision, /^[0-9a-f]{40}$/);
const { name, version } = JSON.parse(fs.readFileSync("package.json"));
const { concepts } = JSON.parse(fs.readFileSync("scripts/knowledge/grammar.json"));
const request = {
  profile, revision, name, version,
  instruction: "Suggest one new lowercase alias for a listed concept and cite one of its rules.",
  concepts: concepts.map(({ id, aliases, ruleIds }) => ({ id, aliases, ruleIds })),
};
assert(Buffer.byteLength(JSON.stringify(request)) <= profile.inputBytes);
const digest = hash(request);
const approval = ["mock", hash(profile), revision, digest].join(":");
const header = { schemaVersion: "1.0.0", status: "needs-review", revision, digest };

function preflight(env) {
  assert.equal(env.REVIEWED_REVISION, revision, "Revision mismatch");
  assert.equal(env.INPUT_DIGEST, digest, "Input mismatch");
  assert(env.MOCK_APPROVAL === approval, "Protected approval missing or stale");
}

function validate(data) {
  const { conceptId, alias, ruleId } = data;
  assert.deepEqual(data, { ...header, conceptId, alias, ruleId });
  assert.match(alias, /^[a-z][a-z0-9-]{1,31}$/);
  assert(!["retry", "failed", "requests", "plugin", "markup"].includes(alias), "Context required");
  assert(!concepts.some(c => c.aliases.includes(alias) || c.id === alias), "Alias already used");
  assert(concepts.find(c => c.id === conceptId)?.ruleIds.includes(ruleId), "Unrelated rule");
}

const [command, file] = process.argv.slice(2);
const mock = () => ({ ...header, conceptId: "persistence", alias: "durability", ruleId: "flush" });
if (command === "digest") {
  console.log(JSON.stringify(request, null, 2));
  console.log("Profile SHA-256", hash(profile), "Request SHA-256", digest);
} else if (command === "mock") {
  preflight(process.env);
  fs.mkdirSync("knowledge-candidates", { mode: 0o700 });
  const candidate = mock();
  validate(candidate);
  const bytes = JSON.stringify(candidate);
  assert(Buffer.byteLength(bytes) <= profile.outputBytes);
  fs.writeFileSync("knowledge-candidates/proposal.json", bytes, { flag: "wx", mode: 0o600 });
} else if (command === "validate") {
  const stat = fs.lstatSync(file);
  assert(stat.isFile() && stat.size <= profile.outputBytes);
  const bytes = fs.readFileSync(file, "utf8");
  const candidate = JSON.parse(bytes);
  assert.equal(JSON.stringify(candidate), bytes, "Expected canonical mock JSON");
  validate(candidate);
  console.log("Valid proposal. Maintainer review required.");
} else if (command === "self-test") {
  const env = { REVIEWED_REVISION: revision, INPUT_DIGEST: digest, MOCK_APPROVAL: approval };
  preflight(env);
  preflight(env); // Stateless. A fresh workspace may reuse the same matching approval.
  for (const key of Object.keys(env)) assert.throws(() => preflight({ ...env, [key]: "" }));
  validate(mock());
  for (const patch of [
    { status: "approved" }, { revision: "stale" }, { digest: "wrong" }, { code: "run" },
    { conceptId: "unknown" }, { ruleId: "metadata" }, { alias: "flush" }, { alias: "retry" }, { alias: "../escape" },
  ]) assert.throws(() => validate({ ...mock(), ...patch }));
  console.log("Passed offline preflight and proposal validation controls.");
} else {
  throw Error("Expected digest, mock, validate or self-test");
}
