// This file runs in a separate process, with a freshly built, pinned Git tree
// as its working directory. All SDK, plan, receipt and compiler code comes
// from that tree. Only the two already authenticated envelopes cross stdin.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

async function replay() {
  const load = file => import(pathToFileURL(path.resolve("scripts/manual", file + ".mjs")));
  const { generationInputs } = await load("review");
  const { candidateFor } = await load("factory-validate");
  const { ledgerFor } = await load("factory-plan");
  const { receiptEntry } = await load("factory-receipts");
  const { hash } = await load("proposal-contract");
  const inputs = generationInputs("full");
  const result = JSON.parse(fs.readFileSync(0)).map(({ plan, responses }) => {
    // candidateFor rebuilds the request bodies, checks every slot against
    // the original schema and budget, re-meters usage and replays the graph.
    const candidate = candidateFor(inputs, plan, responses);
    const entries = responses.map((row, i) => ({
      domain: row.domain, requestSha256: plan.packets[i].requestSha256,
      // The attempted slot reserves these fields before recording its result.
      status: "attempted", usage: row.usage, estimatedMicroUsd: row.estimatedMicroUsd, ...receiptEntry(row),
    }));
    const ledger = ledgerFor(plan, entries, "received");
    assert(!ledger.pending.length && ledger.accounting.unknownCost === 0);
    assert(ledger.accounting.attempts === responses.length && ledger.accounting.reported === responses.length);
    const inputsSha256 = hash({ ...inputs, ...(plan.repair && { repair: plan.repair }) });
    return { candidate, ledgerSha256: hash(ledger), inputsSha256 };
  });
  process.stdout.write(JSON.stringify(result));
}

if (import.meta.main) await replay();
