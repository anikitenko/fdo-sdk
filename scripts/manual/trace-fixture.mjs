// Synthetic test data only. Exercise the complete v4 hosted protocol with the
// in-memory transport and a new, disposable test recipient key pair.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { approved, fixture, inputs, live } from "./factory-fixture.mjs";
import { candidateFor } from "./factory-validate.mjs";
import { hash } from "./proposal-contract.mjs";

export function captureDigest(directory) {
  const read = name => hash(JSON.parse(fs.readFileSync(path.join(directory, name + ".json"))));
  return hash([read("context"), ...inputs.packets.map((_, i) => read(String(i).padStart(3, "0")))]);
}

// Returns the decoded directory, independently computed pins and original
// v4 plan and receipt rows. The test owns the directory until t.after().
export async function traceFixture(t, edit = () => {}) {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 3072 });
  const config = { ...live, KNOWLEDGE_DEBUG: "true",
    KNOWLEDGE_DEBUG_PUBLIC_KEY: publicKey.export({ format: "der", type: "spki" }).toString("base64") };
  const run = fixture(t, { mutate(data, n, packet) {
    const item = data.output[0].content[0];
    const candidate = JSON.parse(item.text);
    edit(candidate, packet, n - 1);
    item.text = JSON.stringify(candidate);
  } });
  const log = t.mock.method(console, "log", () => {});
  const { plan, responses } = await run.run(approved(inputs, config), inputs);
  log.mock.restore();
  assert.equal(plan.version, "factory-v4");
  assert.equal(run.calls.length, inputs.packets.length);
  const key = path.join(run.directory, "test-only.pem");
  const directory = path.join(run.directory, "decoded");
  fs.writeFileSync(key, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  execFileSync(process.execPath, ["scripts/manual/factory-debug.mjs", "decrypt", path.join(run.directory, "debug"), key, directory],
    { env: {}, stdio: "pipe" });
  const ledger = JSON.parse(fs.readFileSync(path.join(run.directory, "ledger.json")));
  const pins = { sdkVersion: JSON.parse(fs.readFileSync("package.json")).version, sdkApiVersion: inputs.packets[0].versions.sdkApi, runId: plan.runId, revision: plan.revision, model: plan.profile.model, planSha256: hash(plan),
    ledgerSha256: hash(ledger), candidateSha256: hash(candidateFor(inputs, plan, responses)),
    captureSha256: captureDigest(directory), debugRecipientSha256: plan.debug };
  return { directory, pins, plan, responses };
}
