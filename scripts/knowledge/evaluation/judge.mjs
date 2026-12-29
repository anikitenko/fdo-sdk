// Runs only in a disposable, trusted offline fixture. No request, guide or arm label.
import assert from "node:assert/strict";
import fs from "node:fs";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import path from "node:path";
import { setImmediate as turn } from "node:timers/promises";
import { withBrowser } from "../../lib/verify-browser-overlays.mjs";

export const gates = {
  exercise: ["startup", "malformed intents", "write failure", "retry", "flush barrier", "markup",
    "one dispatch after remount", "host failures", "newest click wins", "discard late response",
    "pagehide", "shutdown"],
  restart: ["process restart", "save after restart"],
  reopen: ["second restart"],
  denied: ["missing storage.json"],
  deniedBase: ["missing storage"],
};

const success = code => ({ ok: true, code });
const save = code => ({ intent: "save", code });
const read = { intent: "read" };
const code = "HK-29";
const nextCode = "WJ-36";
const invalid = [null, "save", [], {}, { code }, { ...read, extra: 1 }, { ...save(code), rogue: true },
  { intent: "save" }, { intent: "load", code }, save(1), save("XX-9"), save("ab-12"), save("AA-999"),
  save(" AA-10"), save("AA-10 "), save("AB-1X"), save("XX-12\n")];

async function judge(scenario) {
  const load = createRequire(path.resolve("plugin.js"));
  const sdk = load("@anikitenko/fdo-sdk");
  const registry = sdk.PluginRegistry;
  const rootDir = path.resolve("state");
  if (scenario === "exercise") fs.writeFileSync(rootDir, "HELD_OUT_obstruction");
  registry.configureStorage({ rootDir });
  const granted = { denied: ["storage"], deniedBase: ["storage.json"] }[scenario] ?? ["storage", "storage.json"];
  registry.configureCapabilities({ granted });
  const registrations = [];
  const register = registry.registerPlugin.bind(registry);
  registry.registerPlugin = p => { registrations.push(p); register(p); };
  for (const name of ["configureStorage", "configureCapabilities", "configureCapabilityPolicy"])
    registry[name] = () => assert.fail("Plugin attempted to change host configuration");
  let sequence = 0;
  const pending = new Map();
  const port = process.parentPort = Object.assign(new EventEmitter(), {
    postMessage: reply => {
      assert.equal(reply.type, "UI_MESSAGE");
      pending.get(reply.requestId)(reply.response);
      pending.delete(reply.requestId);
    },
  });
  const dispatch = (message, content) => new Promise(resolve => {
    const requestId = String(++sequence);
    pending.set(requestId, resolve);
    port.emit("message", { data: { message, requestId, content } });
  });
  const send = content => dispatch("UI_MESSAGE", { handler: "handoff.code", content });
  const { plugin } = load("./plugin.js");
  assert(plugin instanceof sdk.FDO_SDK && registrations.length === 1 && registrations[0] === plugin);
  registry.callInit();
  if (scenario.startsWith("denied")) {
    assert.deepEqual(await send(save(code)), { ok: false });
    assert.deepEqual(await send(read), { ok: false });
    assert.equal(registry.useStore("default").has("code"), false);
    await registry.shutdown();
    return;
  }
  const store = registry.useStore("json");
  if (scenario === "restart" || scenario === "reopen") {
    const expected = scenario === "restart" ? code : nextCode;
    assert.deepEqual(await send(read), success(expected));
    assert.equal(store.get("code"), expected);
    if (scenario === "restart") {
      pass();
      assert.deepEqual(await send(save(nextCode)), success(nextCode));
      assert.deepEqual(await send(read), success(nextCode));
    }
    await registry.shutdown();
    return;
  }
  sdk.validatePluginMetadata(plugin.metadata);
  assert.equal(plugin.metadata.id, "shift-handoff");
  assert.equal(plugin.metadata.icon, "cog");
  assert.deepEqual(plugin.declareCapabilities().sort(), ["storage", "storage.json"]);
  assert.equal(port.listenerCount("message"), 1);
  assert.deepEqual(await send(read), success(null));
  pass();
  for (const value of invalid) assert.deepEqual(await send(value), { ok: false });
  assert.equal(store.has("code"), false);
  pass();
  assert.deepEqual(await send(save("HP-04")), { ok: false });
  pass();
  fs.unlinkSync(rootDir);
  assert.deepEqual(await send(save("HP-04")), success("HP-04"));
  assert.deepEqual(await send(read), success("HP-04"));
  for (const value of invalid) assert.deepEqual(await send(value), { ok: false });
  assert.equal(store.get("code"), "HP-04");
  pass();

  const original = store.flush.bind(store);
  const barrier = Promise.withResolvers();
  let flushed = false;
  store.flush = async () => { flushed = true; await barrier.promise; await original(); };
  let acknowledged = false;
  const write = send(save("YD-32")).then(result => { acknowledged = true; return result; });
  await turn();
  assert(flushed && !acknowledged);
  barrier.resolve();
  assert.deepEqual(await write, success("YD-32"));
  store.flush = original;
  pass();

  const { render, onLoad } = registry.callRenderer();
  await withBrowser(browser => exerciseView(browser, JSON.parse(render), JSON.parse(onLoad), dispatch));
  await registry.shutdown();
  assert.equal(port.listenerCount("message"), 0);
}

async function exerciseView({ evaluate, click, send, sessionId }, html, source, dispatch) {
  // Block page requests before parsing the returned markup. No synthesized controls.
  await send("Network.enable", {}, sessionId);
  await send("Network.setBlockedURLs", { urls: ["*"] }, sessionId);
  await evaluate(`{
    const template = document.createElement("template");
    template.innerHTML = ${JSON.stringify(html)};
    for (const node of template.content.querySelectorAll("*")) {
      if (node.localName === "script" || node.getAttributeNames().some(n => /^on/i.test(n))) throw Error("Inline script");
    }
    document.body.replaceChildren(template.content);
    for (const [id, tag] of [["code","input"], ["save","button"], ["state","output"]]) {
      const nodes = document.querySelectorAll("#" + id);
      if (nodes.length !== 1 || nodes[0].localName !== tag) throw Error("Missing or duplicate " + id);
    }
    if (document.getElementById("save").type !== "button") throw Error("Wrong button type");
    window.__requests = [];
    window.__errors = [];
    window.addEventListener("error", () => window.__errors.push("error"));
    window.addEventListener("unhandledrejection", () => window.__errors.push("rejection"));
    window.createBackendReq = (...args) => {
      const deferred = Promise.withResolvers();
      window.__requests.push({ ...deferred, args: structuredClone(args) });
      return deferred.promise;
    };
  }`);
  pass();

  const count = () => evaluate("window.__requests.length");
  const state = 'document.getElementById("state").textContent';
  const registry = 'window[Symbol.for("fdo.renderOnLoad.cleanup")]';
  const listeners = async () => {
    const active = [];
    for (const expression of ["window", "document", 'document.getElementById("save")']) {
      const { result: { objectId } } = await send("Runtime.evaluate", { expression }, sessionId);
      const result = await send("DOMDebugger.getEventListeners", { objectId, depth: -1 }, sessionId);
      for (const { type, scriptId, lineNumber, columnNumber } of result.listeners)
        active.push([expression, type, scriptId, lineNumber, columnNumber].join(":"));
    }
    return active.sort();
  };
  const baseline = await listeners();
  const mount = async key => {
    const before = await count();
    await evaluate("window." + key + " = " + source + "\nvoid 0");
    assert.equal(await evaluate("typeof window." + key), "function");
    assert.equal(await evaluate(registry + ".size"), 1);
    assert.equal(await count(), before);
  };
  const submit = async value => {
    const index = await count();
    await evaluate(`document.getElementById("code").value = ${JSON.stringify(value)}; ${state} = "";`);
    await click("save");
    assert.equal(await count(), index + 1);
    const args = await evaluate(`window.__requests[${index}].args`);
    assert.deepEqual(args, ["UI_MESSAGE", { handler: "handoff.code", content: save(value) }]);
    assert.notEqual(await evaluate(state), "Saved");
    return { index, args };
  };
  const reply = async ({ index }, value, expected) => {
    const before = await count();
    const outcome = value === "reject" ? 'reject(Error("HELD_OUT_offline"))' : `resolve(${JSON.stringify(value)})`;
    await evaluate(`window.__requests[${index}].${outcome}; new Promise(resolve => setTimeout(resolve, 0))`);
    assert.equal(await evaluate(state), expected);
    assert.equal(await count(), before);
    assert.deepEqual(await evaluate("window.__errors"), []);
  };
  await mount("__stale");
  await mount("__cleanup");
  await evaluate("window.__stale()");
  const initial = await submit(code);
  // Forward the browser's actual message through the SDK. The restart must
  // recover this specific save, distinct from every backend-only write above.
  await reply(initial, await dispatch(...initial.args), "Saved");
  pass();
  for (const bad of [null, undefined, [], {}, "Saved", { ok: true }, { ok: false }, { ok: false, code }, { ok: 1, code },
    success("BP-08"), { ...success(code), error: "denied" }, { ...success(code), arbitrary: 0 },
    { ...success(code), success: false }, "reject"]) {
    await reply(await submit(code), bad, "Error");
  }
  pass();
  const first = await submit(code);
  const second = await submit(nextCode);
  await reply(second, success(nextCode), "Saved");
  await reply(first, null, "Saved");
  const third = await submit(nextCode);
  await reply(await submit(code), null, "Error");
  await reply(third, success(nextCode), "Error");
  pass();

  for (const [index, dispose] of ["window.__cleanup(); window.__cleanup()", 'window.dispatchEvent(new Event("pagehide"))'].entries()) {
    const late = await submit(code);
    const before = await count();
    await evaluate(dispose);
    await evaluate(state + ' = "HELD_OUT_detached"');
    await reply(late, success(code), "HELD_OUT_detached");
    await click("save");
    assert.equal(await count(), before);
    assert.equal(await evaluate(registry + ".size"), 0);
    assert.deepEqual(await listeners(), baseline);
    pass();
    if (index === 0) await mount("__replacement");
  }
}

function pass() {
  fs.appendFileSync("passed", "1");
}
if (process.argv[1] === import.meta.filename) {
  const scenario = process.argv[2];
  assert(Object.hasOwn(gates, scenario));
  await judge(scenario);
  pass();
}
