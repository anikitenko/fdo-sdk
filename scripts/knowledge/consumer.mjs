import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { Ajv2020 } from "ajv/dist/2020.js";
import { regularFile } from "../lib/package-path.mjs";
import { binding } from "../lib/knowledge.mjs";
import { assertReady } from "../lib/knowledge-quality.mjs";
import { sha256Buffer, sha256File } from "../lib/authoring-api-lib.mjs";
import { execFileSync } from "node:child_process";

// Validate the installed exports without needing the original checkout's
// generated source or its tests. Trust in the distribution still requires
// the caller to verify the archive. Digests alone cannot authenticate a PR.
function graph(bundle, facts) {
  const { sources, concepts, grammar, recipes } = bundle;
  const symbols = new Map(facts.symbols.map(s => [s.id, s]));
  const index = items => {
    const map = new Map(items.map(r => [r.id, r]));
    assert.equal(items.length, map.size);
    return map;
  };
  index([...concepts, ...grammar, ...recipes]);
  const refs = index(sources), rules = index(grammar), flows = index(recipes);
  const used = new Set();
  function symbol(id) {
    const s = symbols.get(id);
    assert(s && s.id === "sym:" + s.exportKey + ":" + s.name);
    return s;
  }
  for (const { id, kind, role, path, selector, sha256, symbolIds } of sources) {
    for (const name of symbolIds) symbol(name);
    const data = { kind, ...role ? { role } : {}, path, selector, sha256, symbolIds };
    assert.equal(id, "ev-" + sha256Buffer(JSON.stringify(data)).slice(0, 24));
  }
  const citations = row => row.evidence.map(id => {
    assert(refs.has(id));
    used.add(id);
    return refs.get(id);
  });
  function step(row, allowed) {
    assert(allowed.includes(row.subject));
    const target = symbol(row.subject);
    if (target.importKind === "type-only") assert(["instance", "payload", "reference"].includes(row.receiver));
    assert(citations(row).some(e => e.symbolIds.includes(row.subject)));
  }
  for (const c of concepts) {
    const ids = [...c.symbolIds, ...c.relatedSymbolIds];
    assert.equal(new Set(ids).size, ids.length);
    const evidence = citations(c);
    for (const id of ids) assert(!symbol(id).deprecated);
    for (const id of c.symbolIds)
      assert(evidence.some(e => e.kind === "declaration" && e.path === symbol(id).declarationPath && e.symbolIds.includes(id)));
    for (const id of c.relatedSymbolIds)
      assert(evidence.some(e => e.kind !== "declaration" && e.symbolIds.includes(id) &&
        c.symbolIds.some(p => e.symbolIds.includes(p))));
    assert.deepEqual(c.relatedConceptIds, concepts.filter(link =>
      link.symbolIds.some(s => c.relatedSymbolIds.includes(s))).map(link => link.id).sort());
    for (const id of c.ruleIds) {
      const row = rules.get(id);
      assert(row && row.domain === c.domain);
      step(row, c.symbolIds);
      rules.delete(id);
    }
    for (const id of c.recipeIds) {
      const row = flows.get(id);
      assert(row && row.domain === c.domain && row.steps.some(s => c.symbolIds.includes(s.subject)));
      for (const s of row.steps) step(s, ids);
      flows.delete(id);
    }
  }
  assert(!rules.size && !flows.size && refs.size === used.size);
}

export function optionalGuide(load) {
  const sdk = "@anikitenko/fdo-sdk/";
  const facts = load(sdk + "authoring-api.json");
  try {
    const root = path.dirname(load.resolve(sdk + "package.json"));
    const file = name => {
      const expected = regularFile(root, "dist/" + name);
      assert.equal(load.resolve(sdk + name), expected);
      return expected;
    };
    const bytes = name => fs.readFileSync(file(name));
    if (fs.statSync(file("knowledge.json")).size > 4 * 1024 * 1024) throw Error();
    const bundle = load(sdk + "knowledge.json");
    assert.equal(bundle.status, "generated");
    assert.deepEqual(bundle, JSON.parse(bytes("knowledge.json")));
    assert.deepEqual(facts, JSON.parse(bytes("authoring-api.json")));
    const schema = bytes("knowledge.schema.json");
    assert.equal(sha256Buffer(schema), sha256File(new URL("../knowledge.schema.json", import.meta.url)));
    assert.equal(bundle.schemaSha256, sha256Buffer(schema));
    const ajv = new Ajv2020({ strict: true });
    assert(ajv.validate(JSON.parse(schema), bundle));
    assert.deepEqual(bundle.sdk, binding(root, facts));
    assert(ajv.validate(JSON.parse(bytes("authoring-api.schema.json")), facts));
    graph(bundle, facts);
    assertReady(bundle);
    return { facts, guidance: bundle };
  } catch {
    return { facts, guidance: null };
  }
}

export function prepareRecipes(fixture, load) {
  // Load optional guidance as inert data. Only compile the historical local fixtures.
  const bundle = load("@anikitenko/fdo-sdk/knowledge.json");
  const schema = load("@anikitenko/fdo-sdk/knowledge.schema.json");
  const validate = new Ajv2020({ strict: true }).compile(schema);
  assert(validate(bundle), JSON.stringify(validate.errors));
  assert.equal(bundle.sdk.sdkApiVersion, load("@anikitenko/fdo-sdk").FDO_SDK.API_VERSION);
  const { facts, guidance } = optionalGuide(load);
  assert.equal(bundle.sdk.contentsSha256, facts.package.contentsSha256);
  assert.equal(bundle.sdk.version, load("@anikitenko/fdo-sdk/package.json").version);
  assert.equal(Boolean(guidance), bundle.status === "generated");
  if (!guidance) {
    assert.equal(bundle.concepts.length + bundle.grammar.length + bundle.recipes.length, 0);
    assert(facts.symbols.some(s => s.id === "sym:.:PluginRegistry"));
  }
  console.log("Installed knowledge", bundle.status, "and authoritative API", facts.symbols.length, "symbols");
  const dir = path.join(fixture, "recipes");
  fs.mkdirSync(dir);
  for (const id of ["bridge", "flush", "lifecycle", "setup"]) {
    fs.copyFileSync(new URL("./recipes/" + id + ".ts", import.meta.url), path.join(dir, id + ".ts"));
  }
}

async function checkBridge(load, registry, port, replies) {
  const { requestEcho } = load("./compiled/recipes/bridge.js");
  const send = async content => {
    const requestId = "probe-" + replies.length;
    port.emit("message", { data: { message: "UI_MESSAGE", requestId, content } });
    await new Promise(resolve => setImmediate(resolve));
    const reply = replies.at(-1);
    assert.equal(reply.requestId, requestId);
    assert.equal(reply.type, "UI_MESSAGE");
    return reply.response;
  };
  const host = {
    createBackendReq(type, envelope) {
      assert.equal(type, "UI_MESSAGE");
      assert.deepEqual(envelope, { handler: "example.echo", content: { intent: "echo", value: "hi" } });
      return send(envelope);
    },
  };
  assert.equal(await requestEcho(host, "hi"), "hi");
  await assert.rejects(requestEcho(host, " "), /Nonempty/);
  for (const content of [undefined, null, "hi", {}, { value: "hi" }, { intent: "", value: "hi" },
    { intent: "echo", value: "" }, { intent: "other", value: "hi" }]) {
    assert.deepEqual(await send({ handler: "example.echo", content }), { ok: false });
  }
  assert.equal(await send({ handler: "absent", content: null }), null);
  registry.registerHandler("example.throw", () => { throw Error("fixture"); });
  assert.equal(await send({ handler: "example.throw", content: null }), null);
  assert.match((await send({ handler: 1 })).error, /string/);
  // These are observed dispatch edge cases, never names chosen by the recipe.
  registry.registerHandler("defaultHandler", value => value);
  assert.equal(await send({ content: "implicit" }), "implicit");
  const inherited = await send({ handler: "toString", content: null });
  for (const response of [null, undefined, inherited, {}, [], "ok", { ok: false }, { ok: true },
    { ok: true, value: "wrong" }, { success: false, error: "disposed" }, { error: "denied" },
    { ok: true, value: "hi", error: "conflict" }]) {
    await assert.rejects(requestEcho({ createBackendReq: async () => response }, "hi"), /Unexpected/);
  }
  await assert.rejects(requestEcho({ createBackendReq: async () => { throw Error("offline"); } }, "hi"), /offline/);
}

export async function exerciseRecipes(fixture, load, sdk) {
  const replies = [];
  const port = process.parentPort = Object.assign(new EventEmitter(), { postMessage: r => replies.push(r) });
  const { plugin, Greeting } = load("./compiled/recipes/lifecycle.js");
  const { registerEcho } = load("./compiled/recipes/bridge.js");
  const { bindRefresh } = load("./compiled/recipes/setup.js");
  const { saveTheme } = load("./compiled/recipes/flush.js");
  const R = sdk.PluginRegistry;
  const rootDir = path.join(fixture, "storage");
  R.configureStorage({ rootDir });
  R.configureCapabilities({ granted: ["storage"] });
  sdk.validatePluginMetadata(plugin.metadata);
  assert.equal(port.listenerCount("message"), 1);
  plugin.init = registerEcho;
  R.callInit();
  assert.equal(JSON.parse(R.callRenderer().render), "<p>Hello</p>");
  assert.throws(() => R.useStore("json"), /storage.json/);
  await checkBridge(load, R, port, replies);

  const memory = R.useStore("default");
  assert.equal(memory.capabilities.persistent, false);
  assert.equal(typeof memory.flush, "function");
  await memory.flush();
  await Promise.all(["first", "last"].map(theme => assert.rejects(saveTheme(memory, theme), /Persistent/)));
  assert.equal(memory.get("theme"), undefined);
  for (const bad of [{ flush() {} }, { capabilities: { persistent: true }, flush: true }]) {
    await assert.rejects(saveTheme(bad, "dark"), /Persistent/);
  }
  await R.shutdown();
  assert.equal(port.listenerCount("message"), 0);

  // Obstruct a real queued write, then repair and retry the same intent.
  fs.writeFileSync(rootDir, "blocked");
  R.configureCapabilities({ granted: ["storage", "storage.json"] });
  new Greeting();
  R.callInit();
  const db = R.useStore("json");
  const disk = () => JSON.parse(fs.readFileSync(db._filePath, "utf8")).theme;
  await assert.rejects(saveTheme(db, "dark"), /JSON storage write failed/);
  assert.equal(db.get("theme"), "dark");
  assert(!fs.existsSync(db._filePath));
  fs.unlinkSync(rootDir);
  assert.equal(await saveTheme(db, "dark"), "saved");
  assert.equal(disk(), "dark");
  const results = await Promise.all([saveTheme(db, "first"), saveTheme(db, "last")]);
  assert.deepEqual(results, ["superseded", "saved"]);
  assert.equal(disk(), "last");
  await R.shutdown();

  // A fresh process owns a new registry, with no shared store or module cache.
  execFileSync(process.execPath, ["-e", `
    const assert = require("node:assert/strict");
    process.parentPort = Object.assign(new (require("node:events").EventEmitter)(), { postMessage() {} });
    const R = require("@anikitenko/fdo-sdk").PluginRegistry;
    R.configureStorage({ rootDir: process.argv[1] });
    R.configureCapabilities({ granted: ["storage", "storage.json"] });
    require("./compiled/recipes/lifecycle.js");
    R.callInit();
    assert.equal(R.useStore("json").get("theme"), "last");
    assert.equal(R.useStore("default").get("theme"), undefined);
    R.shutdown().catch(error => { console.error(error); process.exitCode = 1; });
  `, rootDir], { cwd: fixture, timeout: 15000 });

  let release;
  const barrier = new Promise(resolve => { release = resolve; });
  let saved = false;
  const pending = saveTheme({
    capabilities: { persistent: true }, set() {}, get: () => "x", flush: () => barrier,
  }, "x").then(result => { saved = result === "saved"; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(saved, false);
  release();
  await pending;
  assert.equal(saved, true);
  console.log("Historical recipe fixtures against installed SDK passed lifecycle, Communicator, memory denial, overlapping saves, retry and process restart.");
  const js = sdk.resolveRenderOnLoadSource(bindRefresh());
  return async ({ evaluate, check, click }) => {
    await evaluate(`
      window.makeButton = () => {
        const b = document.createElement("button");
        b.type = "button"; b.id = "refresh"; b.writes = 0;
        const text = Object.getOwnPropertyDescriptor(Node.prototype, "textContent");
        Object.defineProperty(b, "textContent", {
          get() { return text.get.call(this); },
          set(value) { this.writes++; text.set.call(this, value); }
        });
        document.body.replaceChildren(b);
        return b;
      };
      window.firstButton = makeButton();
    `);
    // The generated script is already an invocation. Capture its result once.
    const mount = key => evaluate("window." + key + " = " + js + "\nvoid 0");
    await mount("oldCleanup");
    await mount("liveCleanup");
    await evaluate("oldCleanup()");
    await click("refresh");
    await check("firstButton.writes === 1 && firstButton.textContent === 'Ready' && firstButton.dataset.bound === 'true'",
      "exactly one live callback after remount and stale cleanup");
    await evaluate("liveCleanup(); firstButton.click()");
    await check("firstButton.writes === 1 && !firstButton.dataset.bound", "host cleanup detaches action and setup");
    await evaluate("window.nextButton = makeButton(); void 0");
    await mount("replacementCleanup");
    await evaluate("firstButton.click()");
    await click("refresh");
    await check("firstButton.writes === 1 && nextButton.writes === 1 && nextButton.dataset.bound === 'true'",
      "replacement owns exactly one action");
    await evaluate("window.dispatchEvent(new Event('pagehide')); nextButton.click()");
    await check("nextButton.writes === 1 && !nextButton.dataset.bound", "pagehide detaches replacement");
  };
}
