// A completed generation may be followed only by a new, explicitly reviewed
// selection. No previous response is ever an input to responseBody().
import assert from "node:assert/strict";
import { optionsFor } from "../lib/knowledge-behaviors.mjs";
import { qualityOf } from "../lib/knowledge-quality.mjs";
import { mergeDomains } from "../lib/knowledge-snapshot.mjs";
import { contextFor } from "./factory-receipts.mjs";
import { hash } from "./proposal-contract.mjs";

export function parentOf(plan) {
  while (plan.resume) plan = plan.resume.plan;
  return plan.repair;
}

// Resolve exactly one generation's worth of slots and their true origins,
// including repairs and interrupted prefixes, without rewriting any artifact.
export function resolved(plan, responses) {
  const parent = parentOf(plan);
  const all = parent ? resolved(parent.plan, parent.responses) : new Map();
  for (const [i, row] of responses.entries()) {
    let owner = plan;
    while (owner.resume && i < owner.resume.reused) owner = owner.resume.plan;
    all.set(row.domain, { row, owner });
  }
  return all;
}

export function collectionContext(inputs, plan) {
  const parent = parentOf(plan);
  if (!parent) return contextFor(inputs);
  const prior = resolved(parent.plan, parent.responses);
  for (const packet of plan.packets) prior.delete(packet.domain);
  return contextFor(inputs, [...prior.values()].map(v => v.row));
}

export function repairDecision(inputs, parent, decision = "pending") {
  const { plan, responses, candidateSha256 } = parent;
  const all = resolved(plan, responses);
  const context = contextFor(inputs);
  const { data } = mergeDomains(context, [...context.retained, ...[...all.values()].map(v => v.row)]);
  const quality = qualityOf(data);
  const missing = new Set(quality.behaviors.flatMap(b => b.missing));
  const workflows = quality.workflows.filter(w => !w.recipeIds.length);
  const domains = [];
  for (const packet of inputs.packets) {
    const { domain, digest } = packet;
    const { row } = all.get(domain);
    assert(row.digest === digest);
    const questions = optionsFor(packet);
    const gaps = questions.filter(q => missing.has(q.when) && packet.symbols.some(s => s.id === q.subject))
      .map(q => q.when);
    for (const w of workflows)
      if (w.required.every(key => questions.some(q => q.when === key))) gaps.push(w.workflow);
    if (row.quarantine || gaps.length) domains.push({ domain, digest, receiptSha256: hash(row),
      ...(row.quarantine && { rejection: row.quarantine.code }), gaps, decision });
  }
  return { candidateSha256, generationSha256: hash({ plan, responses }), domains };
}
