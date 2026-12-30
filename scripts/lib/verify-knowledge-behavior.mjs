// Trusted checkout only. The model cannot specify files, filters or commands.
// Test execution is deliberately outside ordinary deterministic compilation.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { regularFile } from "./package-path.mjs";
import { sha256Buffer } from "./authoring-api-lib.mjs";
import { inventory } from "./knowledge-inventory.mjs";
import { matchesWitness } from "./knowledge-behaviors.mjs";

export function verifyBehavior(data, sourceSha256) {
  const facts = inventory();
  assert.equal(facts.sourceSha256, sourceSha256, "Behavior verification requires the current tree");
  const current = new Map(facts.packets.flatMap(p => p.evidence).map(e => [e.id, e]));
  const tests = [];
  const behavioral = new Set([...data.grammar, ...data.recipes.flatMap(r => r.steps)]
    .filter(r => r.when !== "example").flatMap(r => r.evidence));
  for (const ref of data.sources) {
    const { excerpt, ...citation } = current.get(ref.id);
    assert.deepEqual(citation, ref, "Stale citation");
    if (ref.kind !== "test") continue;
    // An ordinary test span can witness co-occurrence without proving a
    // typed outcome. Still check its exact bytes and execute the test below.
    if (behavioral.has(ref.id)) assert(ref.role && matchesWitness(ref, ref.role));
    const file = regularFile(process.cwd(), ref.path);
    const bytes = fs.readFileSync(file);
    const [, start, end] = /^bytes:(\d+)-(\d+)$/.exec(ref.selector);
    assert.equal(sha256Buffer(bytes.subarray(+start, +end)), ref.sha256);
    const prefix = bytes.subarray(0, +start).toString().split("\n");
    tests.push({ file, line: prefix.length, column: prefix.at(-1).length + 1 });
  }
  assert(tests.length);
  const files = [...new Set(tests.map(t => t.file))];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sdk-witness-"));
  let result;
  try {
    const out = path.join(dir, "results.json");
    execFileSync(process.execPath, [path.resolve("node_modules/vitest/vitest.mjs"),
      "run", "--reporter=json", "--includeTaskLocation", "--outputFile=" + out, ...files], {
      timeout: 90000, stdio: "pipe", env: { PATH: process.env.PATH, CI: "true" },
    });
    result = JSON.parse(fs.readFileSync(out, "utf8"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert(result.success);
  for (const { file, line, column } of tests) {
    const suite = result.testResults.find(s => s.name === file);
    assert(suite?.assertionResults.some(r => r.status === "passed" && r.location?.line === line &&
      r.location.column === column), "Missing current passing assertion " + file + " line " + line);
  }
}
