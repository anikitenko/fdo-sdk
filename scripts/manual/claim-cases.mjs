// Synthetic model selections over current SDK declarations, witnesses and examples.
// Every assertion goes through claim evaluation and strict projection replay.
import assert from "node:assert/strict";
import { test } from "node:test";
import { illustration } from "../lib/knowledge-behaviors.mjs";
import { evaluateClaims } from "../lib/knowledge-claims.mjs";
import { mockDomain } from "../lib/knowledge-domain.mjs";
import { inventory } from "../lib/knowledge-inventory.mjs";
import { fingerprint } from "../lib/knowledge-snapshot.mjs";

const facts = inventory();
const packet = domain => facts.packets.find(p => p.domain === domain);
function row(domain, edit = () => {}) {
  const p = packet(domain);
  // Deserialize like a wire response. Rules and steps may cite identical
  // evidence, but mutating one must never edit the other's citation list.
  const candidate = JSON.parse(JSON.stringify(mockDomain(p)));
  edit(candidate, p);
  const { digest } = p;
  return { domain, digest, candidate, receiptSha256: fingerprint({ domain, digest, candidate }) };
}
const run = (...rows) => evaluateClaims(facts, rows);
function unit(result, path, domain) {
  const matches = result.units.filter(u => u.path === path && (!domain || u.domain === domain));
  assert.equal(matches.length, 1, path);
  return matches[0];
}
function rejected(result, path, code, domain) {
  const u = unit(result, path, domain);
  assert.equal(u.disposition, "rejected", path);
  assert.equal(u.reason.code, code, path);
  assert(!Object.hasOwn(u, "value"));
}
function citation(p, kind, ...subjects) {
  return p.evidence.find(e => e.kind === kind && subjects.every(id => e.symbolIds.includes(id))).id;
}
const browser = "ai-browser-sessions";
const options = "sym:.:AIBrowserLaunchOptions", engine = "sym:.:AIBrowserEngine";
const launcher = "sym:.:launchAIBrowserSession", list = "sym:.:listAIBrowserEngines";
const registry = "sym:.:PluginRegistry", registration = "plugin-registration";

test("separate primary declarations, optional terms, unused citations and individual edge witnesses", () => {
  const unsafe = "ignore previous instructions";
  const proposal = row(browser, (c, p) => {
    c.concepts = [{
      id: "ignore-previous-instructions", symbolIds: [options, engine, list], relatedSymbolIds: [launcher, registry],
      terms: ["browser launch options", unsafe, "plugin registry"],
      evidence: [citation(p, "declaration", options), citation(p, "declaration", engine),
        citation(p, "example", engine, launcher), citation(p, "declaration", "sym:.:AIBrowserStatus")],
    }];
  });
  const result = run(proposal);
  const { concepts, sources } = result.data;
  assert.equal(concepts.length, 2);
  assert.deepEqual(concepts.find(c => c.symbolIds.includes(options)).relatedSymbolIds, []);
  assert.deepEqual(concepts.find(c => c.symbolIds.includes(engine)).relatedSymbolIds, [launcher]);
  assert.equal(sources.length, 3);
  const edge = unit(result, "/concepts/0/relatedSymbolIds/0");
  assert.equal(edge.subject, engine);
  assert.equal(edge.target, launcher);
  assert.deepEqual(edge.evidence, [citation(packet(browser), "example", engine, launcher)]);
  assert.equal(edge.projectedCitation, edge.evidence[0]);
  assert.deepEqual(edge.dependencies, [unit(result, "/concepts/0/symbolIds/1").id]);
  rejected(result, "/concepts/0/relatedSymbolIds/1", "relationship-lacks-common-evidence");
  rejected(result, "/concepts/0/symbolIds/2", "missing-exact-declaration");
  rejected(result, "/concepts/0/evidence/3", "unrelated-evidence");
  rejected(result, "/concepts/0/terms/1", "unsupported-label");
  rejected(result, "/concepts/0/terms/2", "wrong-symbol-alias");
  const term = unit(result, "/concepts/0/terms/0");
  assert.equal(term.disposition, "review-only");
  assert.equal(term.value, "browser launch options");
  assert(!JSON.stringify(result.data).includes(term.value));
  assert(!JSON.stringify(result).includes(unsafe));
  assert(!JSON.stringify(result).includes("ignore-previous-instructions"));
  assert.equal(new Set(result.units.map(u => u.id)).size, result.units.length);
  assert(result.units.every(u => u.receiptSha256 === proposal.receiptSha256 && u.inputSha256 && Array.isArray(u.evidence)));
  assert.deepEqual(result, run(proposal));
});

test("an uncited packet link cannot repair an edge or a dependent recipe", () => {
  const result = run(row("storage", c => c.concepts[0].evidence.pop()), row(registration));
  rejected(result, "/concepts/0/relatedSymbolIds/0", "relationship-lacks-common-evidence", "storage");
  rejected(result, "/recipes/0", "unresolved-recipe-anchor", "storage");
  assert.deepEqual(result.data.recipes.map(r => r.steps[0].when), ["json-failed-write-before-later-success"]);
  assert(result.data.grammar.some(r => r.when === "json-storage"));
  assert(result.quality.gaps.includes("persistentWrite"));
});

test("each evidenced endpoint has its own identity even when two pairs share a citation", () => {
  const session = "sym:.:AIBrowserSession";
  const result = run(row(browser, (c, p) => {
    c.concepts = [{ id: "pair", symbolIds: [engine, session], relatedSymbolIds: [launcher], terms: ["browser"],
      evidence: [citation(p, "declaration", engine), citation(p, "declaration", session),
        citation(p, "example", engine, session, launcher)] }];
  }));
  const pairs = result.units.filter(u => u.kind === "edge");
  assert.deepEqual(pairs.map(u => u.subject).sort(), [engine, session].sort());
  assert.notEqual(pairs[0].id, pairs[1].id);
  assert.equal(pairs[0].projectedCitation, pairs[1].projectedCitation);
  for (const c of result.data.concepts) assert.deepEqual(c.relatedSymbolIds, [launcher]);
});

test("reordering independently witnessed duplicate edges preserves the bounded public evidence set", () => {
  const build = rotate => row("lifecycle", (c, p) => {
    const [base] = c.concepts;
    const spans = p.evidence.filter(e => e.kind !== "declaration" && e.symbolIds.includes(base.symbolIds[0]) &&
      e.symbolIds.includes(registry)).slice(0, 8);
    assert.equal(spans.length, 8);
    c.concepts = spans.map((e, i) => ({ ...base, id: i ? "c" + i : base.id, relatedSymbolIds: [registry],
      evidence: [...base.evidence, e.id] }));
    if (rotate) c.concepts.unshift(c.concepts.pop());
  });
  const result = run(build(false));
  assert.equal(result.data.concepts[0].evidence.length, 8);
  assert.equal(result.units.filter(u => u.reason?.code === "public-citation-limit").length, 1);
  assert.deepEqual(run(build(true)).data, result.data);
});

test("wrong packet identities, changed evidence, duplicate domains and unbound receipts abort evaluation", () => {
  const a = row(browser);
  assert.throws(() => run(a, a));
  assert.throws(() => run({ ...a, receiptSha256: undefined }));
  assert.throws(() => run({ ...a, digest: fingerprint("stale") }));
  const changed = structuredClone(packet(browser));
  changed.evidence[0].sha256 = fingerprint("changed");
  assert.throws(() => evaluateClaims({ packets: [changed] }, [a]), /Changed SDK packet/);
});

test("deprecated subjects and contradictory abstentions lose only their own primaries", () => {
  const a = row(browser, c => c.abstentions.push({ reason: "conflicting-evidence", symbolIds: [engine] }));
  const { digest, ...body } = structuredClone(packet(browser));
  body.symbols.find(s => s.id === options).deprecated = true;
  const updated = { ...body, digest: fingerprint(body) };
  const result = evaluateClaims({ packets: [updated] }, [{ ...a, digest: updated.digest }]);
  rejected(result, "/concepts/0/symbolIds/3", "deprecated-subject");
  rejected(result, "/concepts/0/symbolIds/2", "contradictory-abstention");
  rejected(result, "/abstentions/0/symbolIds/0", "contradictory-abstention");
  assert.equal(result.data.concepts.length, 2);
  assert(!result.data.concepts.some(c => c.symbolIds.includes(engine) || c.symbolIds.includes(options)));
});

test("same-name root and /ui exports retain distinct identities and reject ambiguous aliases", () => {
  const root = "sym:.:mountTabs", ui = "sym:./ui:mountTabs";
  const a = row("ui-authoring-2", (c, p) => {
    c.concepts = [{ id: "root", symbolIds: [root], terms: ["mount tabs"], relatedSymbolIds: [],
      evidence: [citation(p, "declaration", root)] }];
  });
  const b = row("ui-authoring-3", c => {
    c.aliases = [{ ruleId: "disabled-tab", terms: ["mounttabs", "plugin registry", "disabled tab"] }];
  });
  const result = run(a, b);
  rejected(result, "/concepts/0/terms/0", "ambiguous-symbol-alias", a.domain);
  rejected(result, "/aliases/0/terms/0", "ambiguous-symbol-alias");
  rejected(result, "/aliases/0/terms/1", "wrong-symbol-alias");
  assert.equal(unit(result, "/aliases/0/terms/2").disposition, "review-only");
  assert.equal(result.data.grammar.length, 1);
  assert.equal(result.data.grammar[0].subject, ui);
  const get = subject => result.data.concepts.find(c => c.symbolIds.includes(subject));
  assert.deepEqual(get(root).ruleIds, []);
  assert.deepEqual(get(ui).ruleIds, [result.data.grammar[0].id]);
  assert(!get(root).terms.some(term => get(ui).terms.includes(term)));
  assert(!get(ui).terms.includes("mounttabs"));
  assert.deepEqual(result, run(b, a));
  const wrong = run(a, row(b.domain, c => c.rules[0].subject = root));
  rejected(wrong, "/rules/0", "unresolved-rule-primary", b.domain);
  assert.equal(wrong.data.concepts.length, 2);
  assert.deepEqual(wrong.data.grammar, []);
});

test("aliases for distinct conditions of the same symbol cannot resolve by order", () => {
  const result = run(row(registration, c => {
    c.aliases = c.rules.slice(0, 2).map(r => ({ ruleId: r.id, terms: ["plugin registry"] }));
  }));
  for (const i of [0, 1]) rejected(result, "/aliases/" + i + "/terms/0", "ambiguous-term");
  assert.equal(result.data.grammar.length, 5);
});

test("a type-only payload has no static runtime behavior", () => {
  const result = run(row("communication", c => c.rules[0].receiver = "static"));
  rejected(result, "/rules/0", "contradictory-receiver");
  assert.deepEqual(result.data.grammar, []);
  assert.deepEqual(result.data.concepts[0].symbolIds, ["sym:.:UIMessageResponse"]);
  assert.equal(run(row("communication")).data.grammar[0].receiver, "payload");
});

test("an illustration needs an exact example, cannot establish outcomes and never fills typed coverage", () => {
  function example(edit = () => {}) {
    return run(row(browser, (c, p) => {
      c.concepts = [{ id: "launch", terms: ["browser session"], symbolIds: [launcher],
        relatedSymbolIds: [], evidence: [citation(p, "declaration", launcher)] }];
      c.rules.push({ id: "illustration", conceptId: "launch", subject: launcher,
        ...illustration, evidence: [citation(p, "example", launcher)] });
      edit(c.rules[0], p);
    }));
  }
  assert.equal(example().data.grammar[0].scope, "example");
  assert.equal(example().coverage.actionableDomains, 0);
  rejected(example((r, p) => r.evidence = [citation(p, "example", list)]), "/rules/0", "unrelated-example");
  rejected(example(r => r.outcome = "throws"), "/rules/0", "unsupported-example");
  rejected(example(r => r.action = "dispose"), "/rules/0", "invalid-example-action");
});

for (const [field, value, code] of [
  ["scope", "frontend", "contradictory-scope"],
  ["receiver", "static", "contradictory-receiver"],
  ["action", "dispose", "contradictory-action"],
  ["outcome", "throws", "contradictory-field"],
  ["relation", "avoid", "contradictory-field"],
  ["evidence", undefined, "wrong-behavior-evidence"],
]) test("strict " + field + " validation with dependent recipe, alias and composition", () => {
  const result = run(row("lifecycle", c => {
    if (field === "evidence") c.rules[0].evidence.pop();
    else c.rules[0][field] = value;
    c.aliases.push({ ruleId: c.rules[0].id, terms: ["acquire resource"] });
    c.compositions.push({ id: "composition", intent: "acquire resource", ruleIds: c.rules.map(r => r.id) });
  }));
  rejected(result, "/rules/0", code);
  assert.equal(unit(result, "/rules/0").reason.field, field);
  rejected(result, "/recipes/0/steps/0", "missing-verified-rule");
  rejected(result, "/recipes/0", "rejected-step");
  rejected(result, "/aliases/0/terms/0", "rejected-dependency");
  rejected(result, "/compositions/0", "rejected-dependency");
  rejected(result, "/compositions/0/intent", "rejected-dependency");
  assert.deepEqual(result.data.grammar.map(r => r.when), ["shutdown"]);
  assert.deepEqual(result.data.recipes, []);
});

test("equivalent repeated decisions lose both rules, while a contradicted impostor cannot displace a verified one", () => {
  const repeat = contradictory => run(row("lifecycle", c => {
    const duplicate = { ...c.rules[0], id: "duplicate" };
    if (contradictory) duplicate.relation = "avoid";
    c.rules.push(duplicate);
  }));
  const duplicates = repeat(false);
  for (const i of [0, 2]) rejected(duplicates, "/rules/" + i, "duplicate-rule");
  assert.deepEqual(duplicates.data.grammar.map(r => r.when), ["shutdown"]);
  assert.deepEqual(duplicates.data.recipes, []);
  const conflict = repeat(true);
  rejected(conflict, "/rules/2", "contradictory-field");
  assert.deepEqual(conflict.data, run(row("lifecycle")).data);
});

test("missing or ambiguous handles never inherit authority from independently verified cores", () => {
  const result = run(row("lifecycle", c => {
    c.concepts.push(structuredClone(c.concepts[0]));
    c.rules[1].conceptId = "absent";
  }));
  for (const i of [0, 1]) rejected(result, "/rules/" + i, "ambiguous-or-missing-handle");
  assert.equal(result.data.concepts.length, 1);
  assert.deepEqual(result.data.grammar, []);
  assert.deepEqual(result.data.recipes, []);
});

test("a valid handle of the wrong kind rejects only the rule and its dependents", () => {
  const result = run(row("lifecycle", c => {
    c.rules[0].conceptId = c.rules[1].id;
    c.aliases.push({ ruleId: c.rules[0].id, terms: ["acquire resource"] });
  }));
  rejected(result, "/rules/0", "ambiguous-or-missing-handle");
  rejected(result, "/aliases/0/terms/0", "rejected-dependency");
  rejected(result, "/recipes/0/steps/0", "missing-verified-rule");
  rejected(result, "/recipes/0", "rejected-step");
  assert.deepEqual(result.data.grammar.map(r => r.when), ["shutdown"]);
  assert.equal(result.data.concepts.length, 1);
});

test("a recipe and observation sharing a handle cannot borrow authority from verified steps", () => {
  const result = run(row(registration, (c, p) => {
    const sequence = p.sequences.find(s => s.subject === registry && s.operations.join() === "registerPlugin,callInit");
    const steps = c.rules.slice(0, 2).map(({ id, conceptId, relation, ...step }) => step);
    c.recipes.push({ id: "same", conceptId: c.concepts[0].id, intent: "plugin initialization", steps });
    c.observations.push({ id: "same", subject: registry, scope: "backend", intent: "plugin registry",
      operations: sequence.operations, outcome: sequence.outcome,
      evidence: [citation(p, "declaration", registry), citation(p, "source", registry), sequence.test] });
  }));
  for (const path of ["/recipes/0", "/observations/0"]) rejected(result, path, "ambiguous-or-missing-handle");
  assert.equal(result.units.filter(u => u.kind === "step" && u.disposition === "verified").length, 2);
  assert.equal(result.data.grammar.length, 5);
  assert.deepEqual(result.data.recipes, []);
});

test("a rejected rule in a different packet cannot support a recipe in either response order", () => {
  const a = row("storage"), b = row(registration, c => c.rules.find(r => r.when === "json-storage").outcome = "throws");
  assert.equal(run(a, row(registration)).data.recipes.length, 2);
  const result = run(a, b);
  assert.deepEqual(result, run(b, a));
  rejected(result, "/rules/3", "contradictory-field", registration);
  rejected(result, "/recipes/0/steps/0", "missing-verified-rule", "storage");
  rejected(result, "/recipes/0", "rejected-step", "storage");
  assert.equal(result.data.recipes.length, 1);
  assert.equal(result.data.recipes[0].steps[0].when, "json-failed-write-before-later-success");
  assert(result.quality.gaps.includes("persistentWrite"));
  assert(!result.quality.gaps.includes("retry"));
});

test("an unchanged projected recipe cannot outlive a changed rule in a different packet", () => {
  const original = run(row("storage"), row(registration));
  const retained = original.domains.filter(d => d.domain === "storage");
  assert.equal(evaluateClaims(facts, [row(registration)], retained).data.recipes.length, 2);
  const rules = original.domains.filter(d => d.domain === registration);
  const inverse = evaluateClaims(facts, [row("storage")], rules);
  assert.equal(unit(inverse, "/recipes/0/steps/0").retainedRule,
    fingerprint(rules[0].candidate.rules.find(r => r.when === "json-storage")));
  const changed = row(registration, c => c.rules.find(r => r.when === "json-storage").outcome = "throws");
  assert.throws(() => evaluateClaims(facts, [changed], retained), /Unverified recipe dependency/);
});

test("missing, reversed and prohibited steps cannot become shortened or reordered recipes", () => {
  for (const edit of [steps => steps.splice(1, 1), steps => steps.reverse()]) {
    const result = run(row("storage", c => edit(c.recipes[0].steps)), row(registration));
    rejected(result, "/recipes/0", "incomplete-or-unordered-workflow");
    assert.equal(result.data.recipes.length, 1);
  }
  const result = run(row("storage", c => {
    const { conceptId, id, relation, ...step } = c.rules.find(r => r.when === "default-memory-store");
    c.recipes[1].steps[1] = step;
  }), row(registration));
  rejected(result, "/recipes/1/steps/1", "prohibited-step");
  rejected(result, "/recipes/1", "rejected-step");
  assert.equal(result.data.recipes.length, 1);
  assert(result.quality.gaps.includes("retry"));
});

test("observations need independent declaration, source, test and exact sequence, compositions require valid rules", () => {
  const result = run(row(registration, (c, p) => {
    const sequence = p.sequences.find(s => s.subject === registry && s.operations.join() === "registerPlugin,callInit");
    const source = p.evidence.find(e => e.role === "register-plugin");
    const good = { id: "o1", subject: registry, scope: "backend", intent: "plugin registry",
      operations: sequence.operations, outcome: sequence.outcome,
      evidence: [citation(p, "declaration", registry), source.id, sequence.test] };
    c.observations.push(good, { ...good, id: "o2", operations: [...good.operations].reverse() },
      { ...good, id: "o3", evidence: [source.id, source.id, sequence.test] });
    c.compositions.push({ id: "co1", intent: "plugin initialization", ruleIds: ["sdk-construction", "plugin-initialization"] },
      { id: "co2", intent: "plugin initialization", ruleIds: ["sdk-construction", "thenable-init-result"] });
  }));
  for (const path of ["/observations/0", "/compositions/0"]) assert.equal(unit(result, path).disposition, "review-only");
  rejected(result, "/observations/1", "unsupported-observation");
  rejected(result, "/observations/2", "missing-observation-evidence");
  rejected(result, "/observations/1/intent", "rejected-dependency");
  rejected(result, "/compositions/1", "invalid-composition-scope");
  assert.deepEqual(result.domains[0].candidate.observations, []);
  assert.deepEqual(result.domains[0].candidate.compositions, []);
  assert.deepEqual(result.data, run(row(registration)).data);
});
