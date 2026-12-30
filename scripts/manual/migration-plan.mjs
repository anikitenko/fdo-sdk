// Dependency-free checks used on both sides of the protected job boundary.
// This hash pins the exact normalized two-run ancestry inside the second
// domain-responses artifact. Full historical replay runs separately, keyless.
import assert from "node:assert/strict";
import fs from "node:fs";
import { hash } from "./proposal-contract.mjs";

const envelope = "153e4e0d5d1c80ab9efed050af2c3cbb597aefdd29bde7dc7f9310773c089b4f";
const implementation = [
  "lib/knowledge-labels", "lib/authoring-api-lib", "lib/package-path", "lib/knowledge-behaviors",
  "lib/knowledge-claims", "lib/knowledge-domain", "lib/knowledge-inventory",
  "lib/knowledge-projection", "lib/knowledge-quality", "lib/knowledge-snapshot", "lib/knowledge-witnesses",
  "lib/verify-knowledge-behavior", "lib/verify-sdk-identity", "lib/knowledge",
  "manual/factory-preservation", "manual/factory-receipts", "manual/factory-repair", "manual/factory-residual",
  "manual/factory-validate", "manual/factory-debug", "manual/factory-inference", "manual/factory-plan",
  "manual/hosted-history", "manual/hosted-history-worker", "manual/migration-plan", "manual/migration",
  "manual/proposal-contract", "manual/proposal-transport", "manual/review", "manual/decisions",
  "manual/factory", "manual/promote", "manual/recover",
];

export function migrationPlan(inputs, migration) {
  assert.equal(hash(migration), envelope, "Unrecognized historical receipts");
  const { revision, runId, mode, profile: { model }, sourceSha256, contractSha256, previousSha256,
    inventorySha256 } = migration.plan;
  assert.equal(hash([inputs.packets, inputs.retained]), inventorySha256, "Changed migration inventory");
  assert(inputs.sourceSha256 === sourceSha256 && inputs.contractSha256 === contractSha256 &&
    inputs.previousSha256 === previousSha256, "Changed migration baseline");
  // Bind reviewed implementation bytes instead of inventing an owning commit
  // for the migration. The child dispatch always binds the actual current main.
  const compilerSha256 = hash(implementation.map(name =>
    [name, hash(fs.readFileSync(new URL("../" + name + ".mjs", import.meta.url), "utf8"))]));
  return { version: "factory-v6", revision, runId, mode, profile: { mode: "live", model },
    sourceSha256, contractSha256, previousSha256, inventorySha256,
    packets: [], totals: { requests: 0, inputTokens: 0, outputTokens: 0, boundMicroUsd: 0 },
    compilerSha256, migration };
}

export function verifyMigrationPlan(inputs, plan) {
  assert.deepEqual(plan, migrationPlan(inputs, plan.migration), "Altered migration plan");
}
