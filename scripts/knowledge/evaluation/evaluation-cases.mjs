import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { sha256Buffer } from "../../lib/authoring-api-lib.mjs";
import { inspectArchive } from "../../lib/package-archive.mjs";
import { freeze, rehearse, rehearsalArchive, scoreTrusted, select } from "./rehearse.mjs";

const read = file => fs.readFileSync(file, "utf8");
const mock = read(new URL("./control.ts", import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "knowledge-trial-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const archive = rehearsalArchive(dir);
const packaged = JSON.parse(inspectArchive(archive).get("dist/knowledge.json"));

for (const [name, original, replacement, gate] of [
  ["data-id impostor", 'id="save"', 'data-id="save"', "markup"],
  ["wrong subsequent handler", 'handler: "handoff.code"', 'handler: current === 1 ? "handoff.code" : "wrong"', "host failures"],
  ["successful reply with arbitrary extra fields", "Object.keys(reply).length === 2", '!Object.hasOwnProperty.call(reply, "error")', "host failures"],
  ["exact refusal shown as success", "saved = !!reply", "saved = (reply?.ok === false && Object.keys(reply).length === 1) || !!reply", "host failures"],
  ["stranded listener", 'button.addEventListener("click", save);',
    'button.addEventListener("click", save); button.addEventListener("change", () => {});', "discard late response"],
]) {
  test("judge detects " + name, () => {
    const mutant = mock.replace(original, replacement);
    assert.notEqual(mutant, mock);
    const score = scoreTrusted(archive, mutant);
    assert.deepEqual(score.cases.filter(c => c.result === "failed").map(c => c.name), [gate]);
  });
}

for (const [name, mutate] of [
  ["concepts alone", g => {
    g.grammar = []; g.recipes = [];
    for (const c of g.concepts) { c.ruleIds = []; c.recipeIds = []; }
  }],
  ["missing recipe", g => { g.recipes = []; }],
  ["unrelated actions", g => {
    for (const item of [...g.grammar, ...g.recipes.flatMap(r => r.steps)]) item.subject = "sym:.:getSdkHandshake";
  }],
]) {
  test("freeze selection refuses " + name, () => {
    const guide = structuredClone(packaged);
    mutate(guide);
    assert.throws(() => select(guide, () => true));
  });
}

test("every selected symbol and recipe reference resolves in the actual model context", () => {
  assert.throws(() => select(packaged, selection =>
    !selection.grammar.some(r => r.when === "json-successful-write")), /Shift Handoff coverage/);
  const out = path.join(dir, "authority");
  freeze(archive, out, { rehearsal: true });
  const payload = arm => JSON.parse(JSON.parse(read(path.join(out, arm + ".json"))).input);
  const { authority, guide } = payload("on");
  assert.deepEqual(authority, payload("off").authority);
  const ids = new Set(authority.symbols.map(s => s.id));
  assert(guide.grammar.some(r => r.when === "named-handler"));
  assert(guide.grammar.some(r => r.when === "mounted-bindings"));
  assert(guide.recipes.some(r => r.steps.some(s => s.when === "json-retry-same-value-after-failed-flush")));
  const api = JSON.parse(inspectArchive(archive).get("dist/authoring-api.json"));
  for (const { id, name, declarationPath, entrypoint, importKind, environment, declaration } of authority.symbols) {
    const item = api.symbols.find(s => s.id === id);
    assert(item && !item.deprecated && declaration.length);
    assert.deepEqual({ name, declarationPath, entrypoint, importKind, environment }, {
      name: item.name, declarationPath: item.declarationPath, entrypoint: item.entrypoint,
      importKind: item.importKind, environment: item.environment,
    });
  }
  const selected = new Set([
    ...guide.concepts.flatMap(c => [...c.symbolIds, ...c.relatedSymbolIds]),
    ...guide.sources.flatMap(s => s.symbolIds),
    ...guide.grammar.map(r => r.subject),
    ...guide.recipes.flatMap(r => r.steps.map(s => s.subject)),
  ]);
  assert.deepEqual([...selected].filter(id => !ids.has(id)), []);
  for (const c of guide.concepts) {
    for (const id of c.relatedConceptIds) assert(guide.concepts.some(other => other.id === id));
    for (const id of c.ruleIds) assert(guide.grammar.some(r => r.id === id));
    for (const id of c.recipeIds) assert(guide.recipes.some(r => r.id === id));
  }
});

test("paired offline rehearsal uses only the packaged guide and blinds the judge", () => {
  const out = path.join(dir, "freeze");
  const { audit, scores } = rehearse(archive, out);
  assert.equal(audit.archiveSha256, sha256Buffer(archive));
  assert.equal(audit.providerRequests, 0);
  assert.equal(audit.mode, "rehearsal");
  assert.deepEqual(audit, JSON.parse(read(path.join(out, "audit.json"))));
  const requests = {};
  for (const arm of ["off", "on"]) {
    const bytes = read(path.join(out, arm + ".json"));
    assert.equal(sha256Buffer(bytes), audit.arms[arm].requestSha256);
    assert(Buffer.byteLength(bytes) <= audit.maxRequestBytes);
    assert(!bytes.includes("HELD_OUT_"));
    requests[arm] = JSON.parse(bytes);
    requests[arm].input = JSON.parse(requests[arm].input);
  }
  assert(!("guide" in requests.off.input));
  assert.deepEqual(audit.arms.off.ids, []);
  assert.deepEqual(audit.arms.off.evidence, []);
  const { guide } = requests.on.input;
  assert(guide.concepts.length && guide.sources.length && guide.grammar.length && guide.recipes.length);
  const bytes = inspectArchive(archive).get("dist/knowledge.json");
  assert.equal(audit.guideSha256, sha256Buffer(bytes));
  const packaged = JSON.parse(bytes);
  for (const [key, records] of Object.entries(guide)) {
    for (const record of records) assert.deepEqual(record, packaged[key].find(r => r.id === record.id));
  }
  assert.deepEqual(audit.arms.on.ids,
    [...guide.concepts, ...guide.grammar, ...guide.recipes].map(item => item.id));
  assert.deepEqual(audit.arms.on.evidence,
    guide.sources.map(({ id, path, selector, sha256 }) => ({ id, path, selector, sha256 })));
  delete requests.on.input.guide;
  assert.deepEqual(requests.off, requests.on);
  assert.throws(() => freeze(archive, path.join(dir, "false-live")), /reviewed package/);

  // Score the same mock answer with both independent, fresh installations.
  const { off: a, on: b } = scores;
  assert.deepEqual(a, b);
  assert.equal(a.passed, 18, JSON.stringify(a));
  assert.equal(a.failed + a.unexecuted, 0, JSON.stringify(a));
  const stale = scoreTrusted(archive, mock.replace("if (active &&", "if (true &&"));
  assert(stale.failed > 0 && stale.cases.some(c => c.name === "discard late response" && c.result === "failed"));
  const invalid = scoreTrusted(archive, "const bad: number = 'type error'");
  assert.equal(invalid.failed, 1);
  assert.equal(invalid.unexecuted, a.passed - 1);
});

test("a release with unavailable knowledge cannot stand in for the on arm", t => {
  if (JSON.parse(read("dist/knowledge.json")).status === "generated") {
    return t.skip("This checkout has an approved generated guide");
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "knowledge-fallback-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const [pack] = JSON.parse(execFileSync("npm", ["pack", "--offline", "--ignore-scripts", "--json",
    "--pack-destination", dir], { env: { HOME: dir, PATH: process.env.PATH }, timeout: 30000 }));
  const out = path.join(dir, "pair");
  assert.throws(() => freeze(fs.readFileSync(path.join(dir, pack.filename)), out), /generated guide is required/);
  assert(!fs.existsSync(out));
});
