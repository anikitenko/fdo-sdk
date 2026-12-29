import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { sha256Buffer } from "../lib/authoring-api-lib.mjs";
import { inventory } from "../lib/knowledge-inventory.mjs";

const api = JSON.parse(fs.readFileSync("dist/authoring-api.json"));
const sdk = inventory();
const byDomain = name => sdk.packets.find(p => p.domain === name);

test("inventory reconciles both public entrypoints, aliases and type-only exports deterministically", () => {
  assert.deepEqual(inventory(), sdk);
  const ids = sdk.packets.flatMap(p => p.symbols.map(s => s.id));
  assert.deepEqual(ids.sort(), api.symbols.map(s => s.id).sort());
  assert(ids.includes("sym:.:DOM") && ids.includes("sym:./ui:DOM"));
  for (const name of ["lifecycle", "storage", "communication", "plugin-registration", "configuration",
    "metadata", "capabilities", "errors", "preview", "dom", "ui"]) assert(byDomain(name), name);
  assert.equal(new Set(sdk.packets.map(p => p.domain)).size, sdk.packets.length);
  assert.equal(sdk.versions.sdkApi, api.package.sdkApiVersion);
  assert.equal(sdk.versions.capabilities, "1.1.0");
  assert.equal(sdk.versions.handshake, "1.0.0");
  assert.equal(sdk.versions.components, "1.2.0");
  assert.equal(sdk.versions.previews, "1.0.0");
  assert.equal(sdk.versions.dom, "1.0.0");
});

test("each bounded packet has canonical symbol and byte-exact evidence identities", () => {
  const evidenceById = new Map();
  for (const packet of sdk.packets) {
    assert.match(packet.domain, /^[a-z][a-z0-9-]{0,47}$/);
    assert(Buffer.byteLength(JSON.stringify(packet)) <= 32768);
    const locals = new Set(packet.symbols.map(s => s.id));
    const all = new Set([...locals, ...packet.references.map(s => s.id)]);
    for (const symbol of packet.symbols) {
      assert.equal(symbol.importKind, api.symbols.find(s => s.id === symbol.id).importKind);
      assert(packet.evidence.some(e => e.kind === "declaration" && e.symbolIds.includes(symbol.id)), symbol.id);
    }
    for (const e of packet.evidence) {
      assert.match(e.id, /^ev-[0-9a-f]{24}$/);
      const { id, excerpt, ...identity } = e;
      assert.equal(id, "ev-" + sha256Buffer(JSON.stringify(identity)).slice(0, 24));
      if (evidenceById.has(e.id)) assert.deepEqual(evidenceById.get(e.id), e);
      evidenceById.set(e.id, e);
      assert(e.symbolIds.some(id => locals.has(id)));
      assert(e.symbolIds.every(id => all.has(id)));
      assert.equal(sha256Buffer(e.excerpt), e.sha256);
      const [, first, end] = /^bytes:(\d+)-(\d+)$/.exec(e.selector);
      assert.equal(fs.readFileSync(e.path).subarray(+first, +end).toString("utf8"), e.excerpt);
    }
  }
  assert([...evidenceById.values()].some(e => e.kind === "test" && /expect\(/.test(e.excerpt)));
  assert([...evidenceById.values()].some(e => e.kind === "example" && e.symbolIds.includes("sym:./ui:createDialog")));
  assert(byDomain("storage").evidence.some(e => e.path === "src/StoreJson.ts" && e.role === "json-write"));
  assert(byDomain("communication").evidence.some(e => e.path === "src/Communicator.ts"));
  assert(byDomain("lifecycle").evidence.some(e => e.path === "src/index.ts" && e.excerpt.includes("dispose")));
});

test("source-only changes invalidate affected domains, preserving unrelated reviewed identities", t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "knowledge-src-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  for (const dir of ["src", "tests"]) fs.cpSync(dir, path.join(temp, dir), { recursive: true });
  const file = path.join(temp, "src/StoreJson.ts");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("JSON storage write failed", "Storage commit failed"));
  const next = inventory(process.cwd(), temp);
  assert.notEqual(next.sourceSha256, sdk.sourceSha256);
  const changed = next.packets.filter(p => p.digest !== byDomain(p.domain)?.digest);
  assert(changed.some(p => p.domain === "storage"));
  assert(!changed.some(p => p.domain === "preview"));
});

test("inventory fails closed on false declaration identities or a stale verified example", t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "knowledge-contract-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  for (const dir of ["dist", "package.json", "examples"]) fs.cpSync(dir, path.join(temp, dir), { recursive: true });
  const file = path.join(temp, "dist/authoring-api.json");
  const changed = structuredClone(api);
  changed.symbols.find(s => s.id === "sym:./ui:DOM").declarationPath = "dist/@types/ui/index.d.ts";
  fs.writeFileSync(file, JSON.stringify(changed));
  assert.throws(() => inventory(temp), /declaration|identity/i);
  fs.writeFileSync(file, JSON.stringify(api));
  fs.appendFileSync(path.join(temp, api.examples[0].path), "// changed\n");
  assert.throws(() => inventory(temp), /example/i);
});

test("storage, lifecycle and registration contain linked behavior, usage and public implementation", () => {
  const storage = byDomain("storage");
  assert(storage.evidence.some(e => e.path === "tests/StoreJson.lifecycle.test.ts" && e.excerpt.includes("failure") &&
    e.symbolIds.includes("sym:.:StoreWithLifecycle")));
  assert(storage.evidence.some(e => e.path === "src/PluginRegistry.ts" && e.excerpt.includes("useStore") &&
    e.symbolIds.includes("sym:.:StoreWithLifecycle") && e.symbolIds.includes("sym:.:PluginRegistry")));
  assert(byDomain("lifecycle").evidence.some(e => e.path === "tests/PluginLifecycle.test.ts" && e.excerpt.includes("shutdown")));
  assert(byDomain("plugin-registration").evidence.some(e => e.path === "src/index.ts" && e.excerpt.includes("registerPlugin")));
});

test("alias usage is scoped to the correct public subpath and excludes shadowed locals", t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "knowledge-alias-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  for (const dir of ["src", "tests"]) fs.cpSync(dir, path.join(temp, dir), { recursive: true });
  const file = "tests/alias.test.ts";
  fs.writeFileSync(path.join(temp, file), [
    'import {createComponentGallery as Builder} from "@anikitenko/fdo-sdk/ui";',
    'test("actual usage", () => { expect(typeof Builder).toBeDefined() });',
    'test("shadowed", () => { const Builder = 0; expect(Builder).toBe(0) });',
  ].join("\n"));
  const next = inventory(process.cwd(), temp);
  const usage = next.packets.flatMap(p => p.evidence.filter(e => e.path === file));
  assert.equal(usage.length, 1);
  assert.deepEqual(usage[0].symbolIds, ["sym:./ui:createComponentGallery"]);
  assert.match(usage[0].excerpt, /actual usage/);
});

test("versions rebind the package without changing the SDK evidence plan", t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "knowledge-bump-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  for (const dir of ["dist", "package.json", "examples"]) fs.cpSync(dir, path.join(temp, dir), { recursive: true });
  const before = api.package.version;
  for (const file of ["package.json", "dist/authoring-api.json", "dist/fdo-sdk.bundle.js", "dist/ui-components.json",
    "dist/dom-authoring-contract.json"]) {
    const filename = path.join(temp, file);
    fs.writeFileSync(filename, fs.readFileSync(filename, "utf8").replaceAll(before, "99.99.99"));
  }
  const after = inventory(temp);
  assert.equal(after.contractSha256, sdk.contractSha256);
  assert.equal(after.sourceSha256, sdk.sourceSha256);
});

test("an implementation helper change invalidates the linked module only where relevant", t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "knowledge-helper-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  for (const dir of ["src", "tests"]) fs.cpSync(dir, path.join(temp, dir), { recursive: true });
  const file = path.join(temp, "src/ui/feedback-shared.ts");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8") + "\nexport const disabled = true;\n");
  const next = inventory(process.cwd(), temp);
  const changed = next.packets.filter(p => p.digest !== byDomain(p.domain)?.digest);
  assert(changed.some(p => p.domain === "ui-feedback"));
  assert(!changed.some(p => p.domain === "lifecycle"));
});

test("canonical renamed exports resolve their real declaration owner and reject a mismatched file", async t => {
  const { verifySdkIdentity } = await import("../lib/verify-sdk-identity.mjs");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "knowledge-renamed-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  for (const dir of ["dist", "package.json"]) fs.cpSync(dir, path.join(temp, dir), { recursive: true });
  fs.appendFileSync(path.join(temp, "dist/@types/ui/index.d.ts"), '\nexport type { DOMOptions as MarkupOptions } from "../DOM";\n');
  const next = structuredClone(api);
  const original = next.symbols.find(s => s.id === "sym:./ui:DOMOptions");
  const alias = { ...original, id: "sym:./ui:MarkupOptions", name: "MarkupOptions" };
  next.symbols.push(alias);
  assert(verifySdkIdentity(temp, next).has(alias.id));
  alias.declarationPath = "dist/@types/ui/types.d.ts";
  assert.throws(() => verifySdkIdentity(temp, next), /identity/i);
});

test("implementation-only changes to a referenced subpath invalidate cross-domain recipes", t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "knowledge-linked-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  for (const dir of ["src", "tests"]) fs.cpSync(dir, path.join(temp, dir), { recursive: true });
  const file = path.join(temp, "src/ui/markup.ts");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8")
    .replace(/(export function createDialog.*?\{)/, '$1\n    if (!options) throw new Error("Invalid dialog");'));
  assert(byDomain("dom").references.some(ref => ref.id === "sym:./ui:createDialog"));
  const next = inventory(process.cwd(), temp);
  const changed = next.packets.filter(p => p.digest !== byDomain(p.domain)?.digest);
  assert(changed.some(p => p.domain === "dom"));
  assert(!changed.some(p => p.domain === "storage"));
});

test("relevant authoring semantics constrain packets and invalidate only linked guidance", t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "knowledge-authority-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  for (const dir of ["dist", "package.json", "examples"]) fs.cpSync(dir, path.join(temp, dir), { recursive: true });
  const changed = structuredClone(api);
  changed.semantics.serialization.rules.push("Synthetic new markup constraint");
  fs.writeFileSync(path.join(temp, "dist/authoring-api.json"), JSON.stringify(changed));
  const next = inventory(temp);
  const preview = next.packets.find(p => p.domain === "preview");
  assert.notEqual(preview.digest, byDomain("preview").digest);
  assert.deepEqual(preview.authority.serialization, changed.semantics.serialization);
  assert.equal(next.packets.find(p => p.domain === "storage").digest, byDomain("storage").digest);
  assert.deepEqual(byDomain("lifecycle").authority.lifecycle, api.semantics.lifecycle);
  assert.deepEqual(byDomain("capabilities").authority.permissions, api.semantics.permissions);
});

// Assert evidence content independently of its category, not just occupancy.
const cited = (domain, role, symbol, ...patterns) => {
  const packet = sdk.packets.find(p => p.domain.startsWith(domain) && p.evidence.some(e => e.role === role &&
    e.symbolIds.includes(symbol)));
  assert(packet, domain + " lacks " + role + " for " + symbol);
  const matches = packet.evidence.filter(e => e.role === role && e.symbolIds.includes(symbol));
  assert.equal(matches.length, 1, role);
  for (const pattern of patterns) assert.match(matches[0].excerpt, pattern);
  return matches[0];
};

test("storage exposes the actual instance mutation, barrier, failure, retry and memory outcomes", () => {
  const store = "sym:.:StoreWithLifecycle";
  cited("storage", "json-set", "sym:.:StoreType", /set\(key, value\)/, /this\._store\[key\] = value/);
  cited("storage", "json-save", store, /JSON\.stringify/, /revision/, /Promise/);
  cited("storage", "json-flush", "sym:.:StoreLifecycle", /Promise\.reject/, /barriers.add/, /flush\(\)/);
  cited("storage", "json-write", store, /atomicWriteFile/, /barrier.reject/, /barrier.resolve/);
  cited("storage", "json-capabilities", store, /persistent: true/);
  cited("storage", "json-failure-test", store, /rejects\.toThrow/, /resolves\.toBeUndefined/);
  cited("storage", "json-overlap-test", store, /pendingWrites/, /toHaveBeenCalledTimes/);
  cited("storage", "memory-store", store, /persistent: false/, /Promise\.resolve/);
  cited("storage", "memory-test", store, /persistent/, /toBe\(false\)/, /flush/);
});

test("both JSON grant checks, prefix, enforcement site and denials are available together", () => {
  const reg = "sym:.:PluginRegistry";
  const check = "sym:.:requireStorageBackendCapability";
  for (const domain of ["plugin-registration", "storage", "capabilities"]) {
    cited(domain, "use-store", reg, /requireStorageBackendCapability\("json"/);
    cited(domain, "storage-grants", check, /requireCapability\("storage"/, /requireCapability\(`\$\{/);
    cited(domain, "storage-prefix", check, /"storage\."/);
    cited(domain, "storage-base-test", reg, /granted: \[\]/, /Capability "storage"/);
    cited(domain, "storage-leaf-test", reg, /granted: \["storage"\]/, /Capability "storage.json"/);
  }
});

test("plugin registration, rejection of async init, messaging and resource cleanup retain both sides", () => {
  const reg = "sym:.:PluginRegistry", base = "sym:.:FDO_SDK";
  cited("plugin-registration", "call-init", reg, /pluginInstance\?\.init\(/);
  cited("plugin-registration", "sync-init", reg, /then/, /throw new Error/, /must be synchronous/);
  cited("plugin-registration", "async-init-test", reg, /Promise.reject/, /must be synchronous/);
  cited("plugin-registration", "register-plugin", reg, /registerPlugin/);
  cited("plugin-registration", "register-test", reg, /registerPlugin/, /callInit/);
  cited("plugin-registration", "register-handler", reg, /registerHandler/);
  cited("lifecycle", "constructor", base, /registerPlugin/);
  cited("lifecycle", "track-resource", base, /lifecycle.use/);
  cited("lifecycle", "dispose", base, /lifecycle.dispose/);
  cited("lifecycle", "cleanup-test", base, /trackResource/, /aborted/, /toHaveBeenCalledOnce/);
  cited("communication", "message-dispatch", "sym:.:UIMessageResponse", /callHandler/, /payload.content/);
  cited("communication", "message-test", reg, /UI_MESSAGE/, /callHandler/, /toHaveBeenCalledWith/);
});

test("render and subpath frontend controllers retain cleanup and disabled-selection evidence", () => {
  const onLoad = "sym:.:createRenderOnLoadActionsSource";
  cited("render-on-load", "pagehide", onLoad, /addEventListener\("pagehide"/, /removeEventListener/);
  cited("render-on-load", "pagehide-test", onLoad, /new Event\('pagehide'\)/, /expect\(/);
  cited("render-on-load", "define-actions", "sym:.:defineRenderOnLoadActions", /createRenderOnLoadActionsSource/);
  cited("ui-authoring", "tabs-controller", "sym:./ui:mountTabs", /!button.disabled/, /if \(!target\)/, /destroy\(\)/);
  cited("ui-authoring", "disabled-tabs-test", "sym:./ui:mountTabs", /select\('two'\)/, /toThrow\(/);
  cited("ui", "dialog-controller", "sym:./ui:mountDialog", /listeners.splice/, /destroyed: true/);
  cited("ui", "dialog-destroy-test", "sym:./ui:mountDialog", /controller.destroy\(\)/, /UI_DESTROYED/);
});

test("private queue helper rename stales reviewed evidence and falls back without breaking compilation", async t => {
  const { rehearsalSource } = await import("./rehearsal.mjs");
  const { publishedData, selectPackets } = await import("../lib/knowledge-snapshot.mjs");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "knowledge-private-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  for (const dir of ["src", "tests"]) fs.cpSync(dir, path.join(temp, dir), { recursive: true });
  const file = path.join(temp, "src/StoreJson.ts");
  const writer = byDomain("storage").evidence.find(e => e.role === "json-write");
  const helper = /^([\w$]+)\s*=/.exec(writer.excerpt)[1];
  const renamed = helper === "drainQueue" ? "nextQueue" : "drainQueue";
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replaceAll(helper, renamed));
  const next = inventory(process.cwd(), temp);
  assert.equal(next.contractSha256, sdk.contractSha256);
  assert.notEqual(next.sourceSha256, sdk.sourceSha256);
  const source = rehearsalSource();
  const current = publishedData(source, sdk);
  assert.equal(current.status, "generated");
  const fallback = publishedData(source, next);
  assert.equal(fallback.status, "stale");
  assert.deepEqual(fallback.concepts, []);
  const affected = selectPackets(next, source, "incremental").map(p => p.domain);
  assert(affected.includes("storage"));
  assert(!affected.includes("preview"));
  assert(!affected.includes("ui-authoring"));
  assert(!affected.includes("ai-browser-sessions"));
  assert(!affected.includes("metadata"));
  const changed = next.packets.find(p => p.domain === "storage").evidence.find(e => e.role === "json-write");
  assert(changed.excerpt.startsWith(renamed));
  // An ordinary rename must also leave the credential-free CI rehearsal
  // usable. Regeneration still needs the changed bytes and a fresh review.
  const { optionsFor } = await import("../lib/knowledge-behaviors.mjs");
  const before = optionsFor(byDomain("storage"));
  const after = optionsFor(next.packets.find(p => p.domain === "storage"));
  assert.deepEqual(after.map(q => q.when), before.map(q => q.when));
  assert.notDeepEqual(after.find(q => q.when === "json-successful-write").evidence,
    before.find(q => q.when === "json-successful-write").evidence);
});

test("each requested outcome selects a unique behavioral test, including same-value retry", () => {
  const retry = cited("storage", "json-retry-test", "sym:.:StoreWithLifecycle", /rejects.toThrow/, /resolves.toBeUndefined/);
  const writes = retry.excerpt.match(/store\.set\([^)]+\)/g);
  assert.equal(writes.length, 2);
  assert.equal(writes[0], writes[1]);
  cited("render-on-load", "define-pagehide-test", "sym:.:defineRenderOnLoadActions", /new Event\('pagehide'\)/);
  for (const packet of sdk.packets) {
    const roles = packet.evidence.filter(e => e.role).map(e => e.role);
    assert.equal(roles.length, new Set(roles).size, packet.domain);
  }
});

test("a disabled-tab test fixture change invalidates its support without changing storage evidence", t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "knowledge-fixture-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  for (const dir of ["src", "tests"]) fs.cpSync(dir, path.join(temp, dir), { recursive: true });
  const file = path.join(temp, "tests/helpers/ui-elements.ts");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("button.disabled = true", "button.disabled = false"));
  const next = inventory(process.cwd(), temp);
  for (const packet of next.packets.filter(p => p.evidence.some(e => e.role === "disabled-tabs-test")))
    assert.notEqual(packet.digest, byDomain(packet.domain).digest);
  assert.equal(next.packets.find(p => p.domain === "storage").digest, byDomain("storage").digest);
});

test("storage root requirement is paired with missing-root rejection and successful acquisition", () => {
  const reg = "sym:.:PluginRegistry";
  for (const domain of ["plugin-registration", "storage"]) {
    cited(domain, "storage-root", reg, /if \(!context.storageRoot\)/, /throw new Error/);
    cited(domain, "storage-root-test", reg, /granted: \["storage", "storage.json"\]/, /toThrow/);
    cited(domain, "storage-success-test", reg, /granted: \["storage", "storage.json"\]/, /configureStorage/, /_filePath/);
  }
});

test("a silent disabled selection invalidates the reviewed throw even with the original assertion", async t => {
  const { optionsFor } = await import("../lib/knowledge-behaviors.mjs");
  const { execFileSync } = await import("node:child_process");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "tabs-evidence-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  for (const dir of ["src", "tests", "vitest.config.ts", "tsconfig.json", "package.json"])
    fs.cpSync(dir, path.join(temp, dir), { recursive: true });
  fs.symlinkSync(path.resolve("node_modules"), path.join(temp, "node_modules"), "dir");
  const verify = () => execFileSync(process.execPath,
    [path.resolve("node_modules/vitest/vitest.mjs"), "run", "tests/ui.authoring.test.ts"], { cwd: temp, stdio: "pipe" });
  const change = (file, from, to) => {
    const target = path.join(temp, file);
    const before = fs.readFileSync(target, "utf8");
    const after = before.replace(from, to);
    assert.notEqual(after, before);
    fs.writeFileSync(target, after);
  };
  const tab = facts => facts.packets.flatMap(optionsFor).find(q => q.when === "disabled-tab");
  assert.equal(tab(sdk).outcome, "throws");
  verify();
  change("src/ui/authoring-mount.ts", /if \(!target\) uiFailure\('UI_TAB_INVALID', [^;]+;/, "if (!target) return;");
  assert.throws(verify, /expected.*throw/is);
  const silent = inventory(process.cwd(), temp);
  assert.equal(tab(silent), undefined);
  change("tests/ui.authoring.test.ts", "expect(() => first.select('two')).toThrow();",
    "first.select('two'); expect(first.getState().activeKey).toBe('one');");
  verify();
  const updated = inventory(process.cwd(), temp);
  assert.notEqual(updated.sourceSha256, silent.sourceSha256);
  assert.equal(tab(updated), undefined, "a changed contract still needs a new reviewed outcome");
  const controller = updated.packets.find(p => p.domain === "ui-authoring-2");
  const sequence = controller.sequences.find(s => s.operations.join(".") === "select.getState");
  assert.equal(sequence.outcome, "state-unchanged");
  // Review the new observation independently. The former answer cannot
  // satisfy the old release requirement using refreshed citations.
  const { mockDomain } = await import("../lib/knowledge-domain.mjs");
  const { mergeDomains } = await import("../lib/knowledge-snapshot.mjs");
  const { qualityOf } = await import("../lib/knowledge-quality.mjs");
  const responses = updated.packets.map(p => ({ domain: p.domain, digest: p.digest, candidate: mockDomain(p) }));
  const evidence = controller.evidence.filter(e => e.symbolIds.includes(sequence.subject) &&
    (e.kind === "declaration" || e.role === "unreviewed-tabs-controller" || e.id === sequence.test));
  responses.find(r => r.domain === controller.domain).candidate.observations.push({
    id: "selection", intent: "disabled selection", scope: "frontend", subject: sequence.subject,
    operations: sequence.operations, outcome: sequence.outcome, evidence: evidence.map(e => e.id),
  });
  const merged = mergeDomains(updated, responses);
  assert.deepEqual(merged.rejected, []);
  assert.equal(merged.discoveries[0].verification, "unverified");
  assert(qualityOf(merged.data).gaps.includes("ui"));
});
