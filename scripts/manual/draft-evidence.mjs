// Offline only. The topic catalog fixes the paths, selectors and tests before
// inference. No model field can reach a file lookup or a test runner.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { sha256Buffer } from "../lib/authoring-api-lib.mjs";
import { draftKind } from "./draft-schema.mjs";

const example = "examples/fixtures/storage-plugin.fixture.ts";
const catalog = {
  "frontend-lifecycle": {
    scope: "legacy-example-same-key",
    concept: "frontend",
    limitations: [
      "This helper is for legacy examples. Prefer declarative bindings for new views.",
      "A synthetic event target and fake timers exercise one same-key replacement and explicit disposal.",
      "Rejection handling does not show that the host waits for asynchronous cleanup before remount.",
    ],
    symbols: ["defineRenderOnLoadActions", "disposeRenderOnLoadActions"],
    test: "example setup replaces owned listeners and clears pending work on teardown",
    required: ["legacy-owner", "listener-test"],
    selectors: [
      ["legacy-owner", "helper", "examples/shared/frontend-lifecycle.ts", "export function defineExampleSetup"],
      ["listener-test", "test", "tests/examples.frontend-lifecycle.test.ts", "test('example setup"],
      ["same-key", "source", "src/utils/renderOnLoad.ts", "const __fdoPrevious =", "const __fdoAcceptCleanup ="],
      ["frontend-contract", "contract", "docs/SDK_KNOWLEDGE.md", "- Serialized setup takes", "- Invoke a function initializer", true],
      ["setup-example", "example", example, "renderOnLoad() {", "listen(saveThemeButton,"],
    ],
  },
  persistence: {
    scope: "json-store-flush",
    concept: "persistence",
    limitations: [
      "The test mocks the atomic writer. It does not simulate crashes or demonstrate disk durability.",
      "The example demonstrates acquisition only. Memory fallback and a resolving flush alone cannot establish persistence.",
    ],
    symbols: ["StoreLifecycle"],
    test: "preserves a flush outcome when a later snapshot succeeds after failure",
    required: ["write-pump", "failure-test"],
    selectors: [
      ["write-pump", "source", "src/StoreJson.ts", "const pump = async", "const logger = options.logger"],
      ["failure-test", "test", "tests/StoreJson.lifecycle.test.ts", "it('preserves a flush outcome", "it('does not let a later failure"],
      ["mock-writer", "test-setup", "tests/StoreJson.lifecycle.test.ts", "vi.mock('../src/utils/atomic", "it('coalesces bursts"],
      ["flush-contract", "contract", "docs/SAFE_PLUGIN_AUTHORING.md", "## Persistent Storage Lifecycle", "`beginShutdown()` stops"],
      ["storage-example", "example", example, "declareCapabilities():", "if (this.persistentStore) {"],
    ],
  },
};

// Anchors must resolve uniquely. Keep the literal lines and two hashes so a
// reviewer can distinguish an excerpt change from other changes in the file.
function excerpt(text, [id, role, file, from, until, inclusive]) {
  const lines = text.split("\n");
  function locate(prefix) {
    const matches = lines.flatMap((line, i) => line.trimStart().startsWith(prefix) ? [i] : []);
    assert.equal(matches.length, 1, "Missing or ambiguous selector " + id);
    return matches[0];
  }
  const first = locate(from);
  const end = until ? locate(until) + Number(Boolean(inclusive)) : lines.length - Number(text.endsWith("\n"));
  assert(end > first);
  const snippet = lines.slice(first, end).join("\n");
  assert(Buffer.byteLength(snippet) <= 5000);
  return { id, role, file, selector: "L" + (first + 1) + "-L" + end,
    sha256: sha256Buffer(text), snippetSha256: sha256Buffer(snippet), snippet };
}

function verifyTest(record, title) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "sdk-evidence-"));
  try {
    const report = path.join(temp, "results.json");
    execFileSync(process.execPath, ["node_modules/vitest/vitest.mjs", "run", record.file,
      "--reporter=json", "--outputFile=" + report], { timeout: 60000, stdio: "pipe" });
    const result = JSON.parse(fs.readFileSync(report));
    assert(result.success && result.testResults.length === 1);
    const [suite] = result.testResults;
    assert.equal(fs.realpathSync(suite.name), fs.realpathSync(record.file));
    const matches = suite.assertionResults.filter(r => r.title === title);
    assert(matches.length === 1 && matches[0].status === "passed" && record.snippet.includes(title));
    return { id: record.id, title, passed: true };
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

export function draftPacket(topic, revision, bundle, api, tracked, read) {
  assert(Object.hasOwn(catalog, topic));
  const spec = catalog[topic];
  const evidence = spec.selectors.map(selector => excerpt(tracked(selector[2]), selector));
  const fixture = evidence.find(e => e.role === "example");
  const ex = api.examples.find(e => e.id === "ex:storage-fixture");
  assert(ex.path === fixture.file && ex.sha256 === fixture.sha256 && ex.verification.passed === true &&
    ex.verification.method === "typescript-typecheck");
  const symbols = spec.symbols.map(name => {
    const symbol = api.symbols.find(s => s.id === "sym:.:" + name);
    assert(symbol && !symbol.deprecated && symbol.entrypoint === bundle.sdk.name);
    const file = symbol.declarationPath;
    const storage = name === "StoreLifecycle";
    assert.equal(file, storage ? "dist/@types/types.d.ts" : "dist/@types/utils/renderOnLoad.d.ts");
    const start = storage ? "export interface StoreLifecycle {" : "export declare function " + name + "(";
    const declaration = excerpt(read(file), [symbol.id, "declaration", file, start,
      storage ? "export type StoreWithLifecycle =" : start, !storage]);
    return { ...declaration, kind: symbol.kind, importKind: symbol.importKind };
  });
  const concept = bundle.concepts.find(c => c.id === spec.concept);
  const test = verifyTest(evidence.find(e => e.role === "test"), spec.test);
  return {
    version: draftKind, topic, revision, sdk: bundle.sdk, scope: spec.scope, limitations: spec.limitations,
    symbols, evidence, requiredEvidenceIds: spec.required, test,
    example: { id: ex.id, evidenceId: fixture.id, verification: ex.verification.method },
    current: { concept, rules: bundle.grammar.filter(r => concept.ruleIds.includes(r.id)).map(({ id, text }) => ({ id, text })) },
  };
}
