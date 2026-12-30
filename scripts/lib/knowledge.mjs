import assert from "node:assert/strict";
import fs from "node:fs";
import { regularFile } from "./package-path.mjs";
import { verifySdkIdentity } from "./verify-sdk-identity.mjs";
import { fileURLToPath } from "node:url";
import { Ajv2020 } from "ajv/dist/2020.js";
import { assertReady } from "./knowledge-quality.mjs";
import { inventory } from "./knowledge-inventory.mjs";
import { publishedData, verifySource } from "./knowledge-snapshot.mjs";
import { computeContentsSha256, sha256Buffer, sha256File } from "./authoring-api-lib.mjs";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const read = file => fs.readFileSync(file, "utf8");
const json = file => JSON.parse(read(file));
const schema = read(regularFile(repo, "scripts/knowledge.schema.json"));
const ajv = new Ajv2020({ strict: true });
const validate = ajv.compile(JSON.parse(schema));
const validateApi = ajv.compile(json(regularFile(repo, "scripts/authoring-api.schema.json")));
const validateDom = ajv.compile(json(regularFile(repo, "scripts/dom-authoring-contract.schema.json")));
export const serialize = data => JSON.stringify(data, null, 2) + "\n";

export function binding(root, api) {
  const pkg = json(regularFile(root, "package.json"));
  const { name, version, sdkApiVersion, contentsSha256 } = api.package;
  assert.equal(name, pkg.name);
  assert.equal(version, pkg.version, "Stale SDK version");
  assert.equal(api.schemaVersion, "1.0.0");
  assert.equal(sha256File(regularFile(root, "dist/authoring-api.schema.json")),
    sha256File(regularFile(repo, "scripts/authoring-api.schema.json")), "Stale authoring schema");
  assert.equal(api.package.tarballFilename, null, "Unexpected embedded tarball filename");
  assert.equal(api.package.tarballSha256, null, "Expected in-package authoring API");
  assert.equal(contentsSha256, computeContentsSha256(root), "Stale SDK contents");
  for (const base of ["authoring-api", "knowledge"]) {
    for (const suffix of [".json", ".schema.json"]) {
      const key = "./" + base + suffix;
      assert.equal(pkg.exports[key], "./dist/" + base + suffix, key);
    }
  }
  return {
    name, version, sdkApiVersion, contentsSha256,
    authoringApiSha256: sha256File(regularFile(root, "dist/authoring-api.json")),
    authoringSchemaSha256: sha256File(regularFile(root, "dist/authoring-api.schema.json")),
  };
}

// Whole terms and contiguous phrases only. Each match contributes its complete
// rule group. A broad word in isolation cannot select a group.
export function matchConcepts(bundle, query) {
  const text = " " + (query.toLowerCase().replaceAll("_", "-").match(/[a-z0-9-]+/g) ?? []).join(" ") + " ";
  return bundle.concepts.filter(c => (c.terms ?? [...c.aliases, ...c.phrases]).some(term => text.includes(" " + term + " ")));
}

export function readSource() {
  const file = regularFile(repo, "scripts/knowledge/generated.json");
  assert(fs.statSync(file).size <= 8 * 1024 * 1024);
  const bytes = read(file);
  const source = JSON.parse(bytes);
  assert.equal(serialize(source), bytes, "Noncanonical knowledge source");
  verifySource(source);
  for (const row of [...source.domains, ...(source.exclusions ?? []), ...(source.claimReview?.receipts ?? []),
    ...(source.claimReview?.retainedSource?.receipts ?? []), ...(source.approval ? [source.approval] : [])])
    assert(!row.origin.model.startsWith("offline"), "Rehearsal cannot be published");
  return source;
}

function assemble(api, root, source) {
  const dom = json(regularFile(root, "dist/dom-authoring-contract.json"));
  assert(validateDom(dom), JSON.stringify(validateDom.errors));
  assert(validateApi(api), JSON.stringify(validateApi.errors));
  assert.equal(dom.sdkVersion, api.package.version, "Stale DOM contract");
  const sdk = binding(root, api);
  verifySdkIdentity(root, api);
  // Bootstrap needs no source scan. For an accepted snapshot, always replay
  // the current packet identities including against an installed archive.
  const facts = source.status === "not_generated" ? null : inventory(root);
  const bundle = {
    schemaVersion: "2.0.0", schemaSha256: sha256Buffer(schema), sdk,
    ...publishedData(source, facts),
  };
  assert(validate(bundle), JSON.stringify(validate.errors));
  return bundle;
}

export function checkKnowledge(bundle, api, root = repo) {
  assert.deepEqual(api, json(regularFile(root, "dist/authoring-api.json")));
  assert.deepEqual(bundle, assemble(api, root, readSource()), "Knowledge failed deterministic replay");
}

export function compileKnowledge(root = repo, source = readSource()) {
  const api = json(regularFile(root, "dist/authoring-api.json"));
  const bytes = serialize(assemble(api, root, source));
  assert(Buffer.byteLength(bytes) <= 4 * 1024 * 1024, "Knowledge exceeds 4 MiB");
  return { "knowledge.json": bytes, "knowledge.schema.json": schema };
}

// Replay with package inputs from the actual tarball and reviewed repository
// inputs from this checkout. A valid schema alone does not prove provenance.
export function verifyKnowledge(root = repo) {
  for (const file of json(regularFile(repo, "package.json")).files) {
    if (!/^(examples|docs)\//.test(file)) continue;
    assert.equal(sha256File(regularFile(root, file)), sha256File(regularFile(repo, file)), "Altered package evidence " + file);
  }
  for (const [file, expected] of Object.entries(compileKnowledge(root))) {
    const actual = read(regularFile(root, "dist/" + file));
    assert.equal(sha256Buffer(actual), sha256Buffer(expected), "Stale or altered " + file);
  }
}

// This one-time gate runs before Release Please can tag the initial feature
// release. Maintenance builds still use explicit, version-bound fallback.
export function assertReleasePolicy(bundle) {
  if (bundle.status === "generated") assertReady(bundle);
  if (bundle.sdk.version === "1.17.0") {
    assert.equal(bundle.status, "generated", "Knowledge bootstrap review required before 1.17.0");
  }
}
