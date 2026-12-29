import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Ajv2020 } from "ajv/dist/2020.js";
import { checkCurated, curatedFixture } from "./curated.mjs";
import { compileKnowledge, matchConcepts, verifyKnowledge } from "../lib/knowledge.mjs";
import { verifyPackFileList } from "../lib/verify-types-pack-lib.mjs";

const json = file => JSON.parse(fs.readFileSync(file));
const published = json("dist/knowledge.json");
const bundle = curatedFixture();
const api = json("dist/authoring-api.json");
const validate = new Ajv2020({ strict: true }).compile(json("scripts/knowledge/curated.schema.json"));
const validatePublic = new Ajv2020({ strict: true }).compile(json("dist/knowledge.schema.json"));
const find = (records, id) => records.find(r => r.id === id);

test("identical fresh compilations match dist and contain only the extension", () => {
  const first = compileKnowledge();
  assert.deepEqual(compileKnowledge(), first);
  for (const [file, bytes] of Object.entries(first)) assert.equal(fs.readFileSync("dist/" + file, "utf8"), bytes);
  assert(validatePublic(published));
  assert(validate(bundle));
  assert.deepEqual(bundle.recipes.map(r => r.id), ["bridge", "flush", "lifecycle", "setup"]);
  assert(!("symbols" in bundle || "typeGraph" in bundle || "examples" in bundle));
  assert.doesNotMatch(JSON.stringify(bundle), /(?:\/Users\/|\/private\/|\.tgz|evaluation\/|pilot\/|inspection-v1|composition-v1|\.receipt)/);
});

test("narrow persistence queries retain grants, configuration and the barrier", () => {
  for (const term of ["save settings", "retry save", "flush", "failed JSON storage", "session-only fallback"]) {
    const matches = matchConcepts(bundle, term);
    assert.deepEqual(matches.map(c => c.id), ["persistence"]);
    assert.deepEqual(matches[0].recipeIds, ["flush"]);
    for (const id of ["grants", "root", "flush", "retry", "set-only"]) {
      assert(matches[0].ruleIds.includes(id));
      assert.equal(find(bundle.grammar, id).when, "json");
    }
  }
  assert.deepEqual(find(bundle.grammar, "grants").grants, ["storage", "storage.json"]);
});

test("legacy setup failures retrieve the frontend recommendation with ordinary teardown", () => {
  const matches = matchConcepts(bundle, "How do I handle a legacy setup failure?");
  assert.deepEqual(matches.map(c => c.id), ["frontend"]);
  const id = "legacy-setup-cleanup";
  assert(matches[0].ruleIds.includes(id) && matches[0].ruleIds.includes("teardown"));
  const rule = find(bundle.grammar, id);
  assert.equal(rule.relation, "should");
  assert.match(rule.text, /legacy examples using defineExampleSetup/);
  for (const query of ["setup failure", "legacy plugin", "cleanup", "legacy backend setup"])
    assert.deepEqual(matchConcepts(bundle, query), []);
});

test("historical curated schema rejects incompatible, unsafe and malformed data", () => {
  for (const mutate of [
    b => { b.grammar[0].text = " "; },
    b => { find(b.grammar, "legacy-setup-cleanup").relation = "must"; },
    b => { find(b.grammar, "legacy-setup-cleanup").evidence.pop(); },
    b => { find(b.concepts, "frontend").ruleIds.splice(2, 1); },
    b => { find(b.grammar, "root").relation = "forbid"; },
    b => { find(b.grammar, "flush").subject = "sym:.:FDOInterface#init"; },
    b => { find(b.grammar, "retry").when = "always"; },
    b => { find(b.concepts, "persistence").ruleIds.pop(); },
    b => { b.concepts[0].aliases.push("plugin"); },
    b => { b.sources[0].id = "undeclared"; },
    b => { b.schemaVersion = "2.0.0"; },
    b => { b.sdk.name = "another"; },
    b => { b.sdk.contentsSha256 = "x"; },
    b => { b.concepts[0].extra = true; },
    b => { b.sources[0].path = "docs/../private"; },
    b => { b.grammar[0].relation = "execute"; },
    b => { find(b.grammar, "grants").grants.pop(); },
    b => { b.recipes[0].source = ""; },
    b => { b.recipes[0].language = "javascript"; },
  ]) {
    const copy = structuredClone(bundle);
    mutate(copy);
    assert.equal(validate(copy), false, String(mutate));
  }
});

test("semantic validation rejects stale SDK identity, duplicates and invalid links", () => {
  for (const mutate of [
    b => { b.sources[0].sha256 = "0".repeat(64); },
    b => { b.sdk.version = "0.0.0"; },
    b => { b.sdk.sdkApiVersion = "0.0.0"; },
    b => { b.sdk.contentsSha256 = "0".repeat(64); },
    b => { b.sdk.authoringApiSha256 = "0".repeat(64); },
    b => { b.sdk.authoringSchemaSha256 = "0".repeat(64); },
    b => { b.schemaSha256 = "0".repeat(64); },
    b => { b.concepts.push(b.concepts[0]); },
    b => { b.concepts[0].aliases.push("flush"); },
    b => { b.concepts[0].ruleIds.push("unknown"); },
    b => { b.concepts[0].symbolIds.push("sym:.:createBackendReq"); },
    b => { b.concepts[0].recipeIds.push("unknown"); },
    b => { b.concepts[0].exampleIds.push("ex:unknown"); },
    b => { b.grammar[0].subject = "sym:.:StoreLifecycle#missing"; },
    b => { b.grammar[0].evidence.push("unknown"); },
    b => { b.recipes[0].source += " // changed"; },
    b => { find(b.concepts, "persistence").ruleIds.shift(); },
  ]) {
    const copy = structuredClone(bundle);
    mutate(copy);
    assert.throws(() => checkCurated(copy, api), undefined, String(mutate));
  }
  const unverified = structuredClone(api);
  find(unverified.examples, "ex:minimal-plugin").verification.passed = false;
  assert.throws(() => checkCurated(bundle, unverified), /ex:minimal-plugin/);
});

test("exact replay rejects changed evidence, manifest bytes, examples and schema-valid edits", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sdk-knowledge-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const file of ["package.json", "dist", "docs", "examples"])
    fs.cpSync(file, path.join(root, file), { recursive: true });
  verifyKnowledge(root);
  for (const file of ["docs/SAFE_PLUGIN_AUTHORING.md", "dist/authoring-api.json",
    "dist/@types/index.d.ts", "dist/knowledge.schema.json", "examples/fixtures/minimal-plugin.fixture.ts",
    "examples/shared/frontend-lifecycle.ts"]) {
    const filename = path.join(root, file);
    const before = fs.readFileSync(filename);
    fs.appendFileSync(filename, " ");
    assert.throws(() => verifyKnowledge(root), undefined, file);
    fs.writeFileSync(filename, before);
  }
  const altered = structuredClone(published);
  altered.sdk.contentsSha256 = "0".repeat(64);
  assert(validatePublic(altered));
  fs.writeFileSync(path.join(root, "dist/knowledge.json"), JSON.stringify(altered, null, 2) + "\n");
  assert.throws(() => verifyKnowledge(root), /altered knowledge.json/);
});

test("package policy rejects archive, proposal and undeclared dist files", () => {
  const [pack] = JSON.parse(execFileSync("npm", ["pack", "--ignore-scripts", "--dry-run", "--offline", "--json", "--cache", ".npm-cache-pack"]));
  const paths = pack.files.map(f => f.path);
  verifyPackFileList(paths);
  for (const file of ["pilot/live.mjs", "inspection-v1/REPORT.md", "examples/raw/A.ts", "docs/REPORT.md",
    "artifacts/binding.json", "scripts/manual/knowledge-proposal.mjs", "dist/candidate.json", "dist/extra.mjs"])
    assert.throws(() => verifyPackFileList([...paths, file]), /development-only/);
  for (const file of ["dist/knowledge.json", "dist/knowledge.schema.json"])
    assert.throws(() => verifyPackFileList(paths.filter(p => p !== file)), /missing/);
});

test("schema accepts SemVer build metadata and rejects invalid versions", () => {
  const valid = version => validatePublic({ ...published, sdk: { ...published.sdk, version } });
  for (const v of ["0.0.0", "1.17.0-rc.1+build.01", "1.0.0+01"]) assert(valid(v), v);
  for (const v of ["01.2.3", "1.2.3-01", "1.2.3-..", "1.2.3+", "1.2.3+bad..id", "1.2.3\n"]) assert(!valid(v), v);
});

test("contextual lookup avoids irrelevant groups and retains complete matched groups", () => {
  const match = q => matchConcepts(bundle, q).map(c => c.id);
  for (const query of ["retry failed requests", "plugin markup", "failed network requests", "retry", "markup", "plugin"])
    assert.deepEqual(match(query), []);
  assert.deepEqual(match("retry failed backend requests"), ["bridge"]);
  assert.deepEqual(match("plugin entrypoint"), ["lifecycle"]);
  assert.deepEqual(match("static markup preview"), ["preview"]);
  assert.deepEqual(match("UI_MESSAGE and retry SAVE"), ["bridge", "persistence"]);
  assert.deepEqual(find(bundle.concepts, "persistence").exampleIds, []);
  assert.equal(find(bundle.grammar, "preview").when, "static-preview");
});

test("knowledge replay rejects identical external symlink targets and parent links", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sdk-links-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const file of ["package.json", "dist", "docs", "examples"])
    fs.cpSync(file, path.join(root, file), { recursive: true });
  for (const file of ["package.json", "dist/knowledge.json", "dist/knowledge.schema.json",
    "dist/authoring-api.json", "dist/authoring-api.schema.json", "dist/@types/types.d.ts",
    "docs/SAFE_PLUGIN_AUTHORING.md", "examples/fixtures/minimal-plugin.fixture.ts", "docs", "dist"]) {
    const dest = path.join(root, file);
    fs.renameSync(dest, dest + ".original");
    fs.symlinkSync(path.resolve(file), dest);
    assert.throws(() => verifyKnowledge(root), /regular|dist directory/i, file);
    fs.unlinkSync(dest);
    fs.renameSync(dest + ".original", dest);
  }
});

test("standalone compilation rejects regenerated identities even before detached verification", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sdk-symbols-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const file of ["package.json", "dist", "docs", "examples"])
    fs.cpSync(file, path.join(root, file), { recursive: true });
  for (const mutate of [
    a => { a.package.sdkApiVersion = "9.0.0"; },
    a => { find(a.symbols, "sym:.:StoreLifecycle").importKind = "runtime"; },
    a => { find(a.symbols, "sym:.:StoreLifecycle").name = "StoreWithLifecycle"; },
    a => { find(a.symbols, "sym:.:PluginRegistry").members.find(m => m.name === "useStore").static = false; },
  ]) {
    const copy = structuredClone(api);
    mutate(copy);
    fs.writeFileSync(path.join(root, "dist/authoring-api.json"), JSON.stringify(copy));
    assert.throws(() => compileKnowledge(root), /identity|kind mismatch|API version mismatch/);
  }
});
