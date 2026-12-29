import assert from "node:assert/strict";
import fs from "node:fs";
import { regularFile } from "../lib/package-path.mjs";
import { verifySdkIdentity } from "../lib/verify-sdk-identity.mjs";
import { fileURLToPath } from "node:url";
import { Ajv2020 } from "ajv/dist/2020.js";
import { binding } from "../lib/knowledge.mjs";
import { ts } from "ts-morph";
import { asciiCompare, sha256Buffer, sha256File } from "../lib/authoring-api-lib.mjs";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const read = file => fs.readFileSync(file, "utf8");
const json = file => JSON.parse(read(file));
const schema = read(regularFile(repo, "scripts/knowledge/curated.schema.json"));
const ajv = new Ajv2020({ strict: true });
const validate = ajv.compile(JSON.parse(schema));
const validateApi = ajv.compile(json(regularFile(repo, "scripts/authoring-api.schema.json")));
const byId = (a, b) => asciiCompare(a.id, b.id);

function index(records) {
  const map = new Map(records.map(item => [item.id, item]));
  assert.equal(map.size, records.length, "Duplicate record ID");
  return id => {
    assert(map.has(id), "Unresolved reference " + id);
    return map.get(id);
  };
}

function member(file, owner, name) {
  const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true);
  return source.statements.filter(s => s.name?.text === owner)
    .flatMap(s => [...(s.members ?? [])]).filter(m => m.name?.text === name);
}

// Selectors are reviewed source references, never executable expressions.
function evidence(root, id, [file, selector]) {
  assert(/^(Assistant\.md|(?:src|dist|examples|docs)\/[\w@./-]+)$/.test(file) && !file.includes(".."));
  const origin = file.startsWith("src/") || file === "Assistant.md" ? "repository" : "package";
  const absolute = regularFile(origin === "repository" ? repo : root, file);
  const key = selector.slice(selector.indexOf(":") + 1);
  const lines = read(absolute).split(/\r?\n/);
  if (selector.startsWith("heading:")) {
    assert.equal(lines.filter(l => /^#+ /.test(l) && l.replace(/^#+ /, "") === key).length, 1, selector);
  } else if (selector.startsWith("member:")) {
    assert.equal(member(absolute, ...key.split(".")).length, 1, selector);
  } else if (selector.startsWith("line:")) {
    assert.equal(lines.filter(l => l.trim().startsWith(key)).length, 1, selector);
  } else {
    assert(selector.startsWith("pointer:/") && Object.hasOwn(json(absolute), key.slice(1)), selector);
  }
  return { id, origin, path: file, selector, sha256: sha256File(absolute) };
}

export function checkCurated(bundle, api, root = repo) {
  assert(validate(bundle), JSON.stringify(validate.errors));
  assert(validateApi(api), JSON.stringify(validateApi.errors));
  assert.deepEqual(bundle.sdk, binding(root, api));
  assert.equal(bundle.schemaSha256, sha256Buffer(schema));
  const symbol = index(api.symbols);
  const example = index(api.examples);
  const source = index(bundle.sources);
  const rule = index(bundle.grammar);
  const recipe = index(bundle.recipes);
  index(bundle.concepts);

  const declarations = verifySdkIdentity(root, api);
  for (const item of bundle.grammar) {
    const [id, name] = item.subject.split("#");
    const owner = symbol(id);
    assert(!owner.deprecated && owner.entrypoint === bundle.sdk.name, id);
    if (name) {
      const actual = declarations.get(id)?.find(m => m.name === name);
      assert(actual, "Missing public member " + item.subject);
      assert.equal(actual.kind, name === "flush" ? "property" : "method", item.subject);
      assert.equal(actual.optional, name === "flush", item.subject);
      assert.equal(actual.static, id === "sym:.:PluginRegistry", item.subject);
      if (owner.members) assert(owner.members.some(m => m.name === name && !m.deprecated), item.subject);
    }
    item.evidence.forEach(source);
  }
  for (const item of bundle.recipes) assert.equal(item.sha256, sha256Buffer(item.source), item.id);
  const aliases = new Set();
  const conceptIds = new Set(bundle.concepts.map(c => c.id));
  for (const concept of bundle.concepts) {
    for (const alias of concept.aliases) {
      assert(/^[a-z][a-z0-9-]*$/.test(alias) && !aliases.has(alias), "Invalid or duplicate alias " + alias);
      assert(alias === concept.id || !conceptIds.has(alias), "Ambiguous concept " + alias);
      aliases.add(alias);
    }
    for (const phrase of concept.phrases) {
      assert(!aliases.has(phrase), "Ambiguous phrase " + phrase);
      aliases.add(phrase);
    }
    concept.ruleIds.forEach(rule);
    concept.recipeIds.forEach(recipe);
    for (const id of concept.symbolIds) assert(!symbol(id).deprecated, id);
    for (const id of concept.exampleIds) {
      const ex = example(id);
      assert(ex.verification.passed === true && ex.verification.method === "typescript-typecheck", id);
      assert(/^examples\/[\w/.-]+\.ts$/.test(ex.path) && !ex.path.includes(".."));
      assert.equal(ex.sha256, sha256File(regularFile(root, ex.path)), id);
    }
  }
  assert.equal(sha256Buffer(JSON.stringify(api)), sha256Buffer(JSON.stringify(json(regularFile(root, "dist/authoring-api.json")))),
    "Authoring API differs from supplied data");
  for (const [key, expected] of Object.entries(reviewedData(root))) {
    assert.deepEqual(bundle[key], expected, "Mismatch against reviewed " + key);
  }
  for (const [records, refs] of [
    [bundle.sources, bundle.grammar.flatMap(r => r.evidence)],
    [bundle.grammar, bundle.concepts.flatMap(c => c.ruleIds)],
    [bundle.recipes, bundle.concepts.flatMap(c => c.recipeIds)],
  ]) assert.deepEqual(records.map(r => r.id).sort(), [...new Set(refs)].sort(), "Unreachable records");
}

function reviewedData(root) {
  const { sources, grammar, concepts } = json(regularFile(repo, "scripts/knowledge/grammar.json"));
  const recipes = ["bridge", "flush", "lifecycle", "setup"].map(id => {
    const source = read(regularFile(repo, "scripts/knowledge/recipes/" + id + ".ts"));
    return { id, language: "typescript", source, sha256: sha256Buffer(source) };
  });
  return {
    sources: Object.entries(sources).map(([id, ref]) => evidence(root, id, ref)).sort(byId),
    grammar: grammar.sort(byId),
    concepts: concepts.sort(byId),
    recipes,
  };
}

// Historical v1 migration fixture. Never selected by the package compiler.
export function curatedFixture(root = repo) {
  const api = json(regularFile(root, "dist/authoring-api.json"));
  const bundle = { schemaVersion: "1.0.0", schemaSha256: sha256Buffer(schema),
    sdk: binding(root, api), ...reviewedData(root) };
  checkCurated(bundle, api, root);
  return bundle;
}
