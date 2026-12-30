// Independently reviewable minimum for the initial feature release. Presence
// of a concept, HTTP success, or an abstention satisfies no requirement.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { matchesWitness, typedQuestion } from "./knowledge-behaviors.mjs";

const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const requirements = {
  registration: ["sdk-construction", "plugin-initialization", "thenable-init-result"],
  configuration: ["json-storage", "json-acquisition"],
  lifecycle: ["acquire-resource", "shutdown"],
  boundary: ["named-handler", "mounted-bindings"],
  persistence: ["default-memory-store", "json-mutation", "json-successful-write"],
  recovery: ["json-failed-write-before-later-success", "json-retry-same-value-after-failed-flush"],
  communication: ["named-handler"],
  ui: ["disabled-tab"],
  teardown: ["view-teardown", "mounted-bindings"],
};
export const compositions = {
  persistentWrite: ["json-storage", "json-mutation", "json-successful-write"],
  retry: ["json-failed-write-before-later-success", "json-retry-same-value-after-failed-flush", "json-successful-write"],
  resourceLifetime: ["acquire-resource", "shutdown"],
};
function ordered(steps, keys) {
  let i = 0;
  for (const step of steps) if (step.when === keys[i]) i++;
  return i === keys.length;
}

export function qualityOf(data) {
  const { concepts, grammar, recipes, sources } = data;
  const refs = new Map(sources.map(e => [e.id, e]));
  function anchored(row) {
    const question = typedQuestion(row);
    if (!question) return false;
    const spans = row.evidence.map(id => refs.get(id));
    return spans.length === question.roles.length &&
      question.roles.every(role => spans.some(e => e && matchesWitness(e, role)));
  }
  const rules = grammar.filter(r => anchored(r) &&
    concepts.some(c => c.ruleIds.includes(r.id) && c.symbolIds.includes(r.subject)));
  const linked = recipes.filter(r => concepts.some(c => c.recipeIds.includes(r.id) &&
    r.steps.some(s => c.symbolIds.includes(s.subject)) &&
    r.steps.every(s => [...c.symbolIds, ...c.relatedSymbolIds].includes(s.subject) && anchored(s))));
  const behaviors = Object.entries(requirements).map(([behavior, required]) => ({
    behavior, required, missing: required.filter(key => !rules.some(r => r.when === key)),
    ruleIds: rules.filter(r => required.includes(r.when)).map(r => r.id),
  }));
  const workflows = Object.entries(compositions).map(([workflow, required]) => ({
    workflow, required, recipeIds: linked.filter(r => ordered(r.steps, required)).map(r => r.id),
  }));
  const gaps = [...behaviors.filter(b => b.missing.length).map(b => b.behavior),
    ...workflows.filter(w => !w.recipeIds.length).map(w => w.workflow)];
  return { policy: "essential-v1", behaviors, workflows, gaps, ready: gaps.length === 0 };
}

// Changing a concept, its evidence, a link, or a recipe step changes the
// review decision. The reviewer must consider the entire merged graph.
export function decisionsFor(data, decision = "pending") {
  return ["concepts", "grammar", "recipes"].flatMap(kind => data[kind].map(item => ({
    kind, id: item.id, claimSha256: hash(item), decision,
  })));
}
export const decisionHash = (data, candidateSha256) => hash({ candidateSha256, decisions: decisionsFor(data, "accept") });

// The full source seal requires the checkout. This second checksum lets an
// installed reader detect drift in the public receipt and evidence index.
export function publicDigest(guide) {
  const { publicSha256, ...receipt } = guide.snapshot;
  return hash({ receipt, sources: guide.sources });
}

export function assertReady(guide) {
  assert.equal(guide.status, "generated", "A generated guide is required");
  assert(guide.snapshot && guide.grammar?.length && guide.recipes?.length, "Reviewed coverage required");
  const quality = qualityOf(guide);
  assert(quality.ready, "Missing essential coverage " + quality.gaps.join(", "));
  assert.equal(guide.snapshot.decisionsSha256, decisionHash(guide, guide.snapshot.candidateSha256), "Missing claim approvals");
  assert.equal(guide.snapshot.publicSha256, publicDigest(guide), "Altered public snapshot identity");
  return quality;
}
