// Untrusted discovery -> independently cited projection -> ordinary graph replay.
// Input corruption/programming faults are fatal. Only explicit predicates reject a unit.
import assert from "node:assert/strict";
import { checkDomainShape, domainSchema } from "./knowledge-domain.mjs";
import { checkClaim } from "./knowledge-behaviors.mjs";
import { accumulatedProjection, accumulationContract, canonicalTerms, grounded, handle, normalize,
  projection, sameStep, workflow } from "./knowledge-projection.mjs";
import { qualityOf } from "./knowledge-quality.mjs";
import { fingerprint, mergeDomains, verifyDependencies } from "./knowledge-snapshot.mjs";

export const contract = "claim-v1";
export { accumulationContract };
const unique = xs => [...new Set(xs)].sort();
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const byId = (a, b) => compare(a.id, b.id);
function group(rows, key) {
  const index = new Map();
  for (const row of rows) {
    const id = key(row);
    if (!index.has(id)) index.set(id, []);
    index.get(id).push(row);
  }
  return index;
}

function reject(unit, code, field) {
  unit.disposition = "rejected";
  unit.reason = { code, ...(field && { field }) };
  delete unit.value;
}
function review(unit, value) {
  unit.disposition = "review-only";
  unit.value = value;
}
const valid = u => u?.disposition === "verified";
const ambiguous = (rows, k) => rows.filter(r => r.id === k).length !== 1;
const named = id => normalize(id.split(":").at(-1));
function verifyAction(unit, step, packet, recipe) {
  const problems = [];
  checkClaim(step, packet, recipe,
    (_, code, field) => problems.push([code, field]),
    (reason, field, code) => problems.push([code ?? reason.replaceAll(" ", "-"), field]));
  if (problems.length) reject(unit, ...problems[0]);
}

function meaning({ subject, scope, receiver, action, when, outcome, relation }) {
  return { ...(relation && { relation }), subject, scope, receiver, action, when, outcome };
}

function corroborate(items, byProof) {
  const [primary, ...others] = items.sort((a, b) => byProof(a.u, b.u));
  for (const { u } of others) {
    u.corroborates = primary.u.id;
    // The public recipe belongs only to the selected anchor's domain.
    if (u.domain !== primary.u.domain) delete u.projectedId;
  }
}

// Spend one public citation per supported pair. All alternative citations
// remain in their own proof units. Older verified links keep their slots.
function combineEdges(links, cores, generation) {
  const age = u => generation.get(u.receiptSha256);
  for (const [subject, edges] of links) {
    const core = cores.get(subject);
    const ordered = edges.sort((a, b) => age(a) - age(b) || compare(a.target, b.target) ||
      compare(a.evidence.join(), b.evidence.join()) || byId(a, b));
    for (const [target, matching] of group(ordered, u => u.target)) {
      if (core.relatedSymbolIds.length === 4) {
        for (const u of matching) {
          u.disposition = "review-only";
          u.reason = { code: "public-edge-limit" };
        }
        continue;
      }
      const [proof, ...others] = matching;
      proof.projectedCitation = proof.evidence[0];
      core.relatedSymbolIds.push(target);
      core.evidence = unique([...core.evidence, proof.projectedCitation]);
      for (const u of others) u.corroborates = proof.id;
    }
    core.relatedSymbolIds.sort();
  }
}

// An abstention describes one attempt. It never withdraws a separate proof.
function combineAbstentions(abstentions, cores, candidate) {
  const resolved = new Set([...cores.values()].flatMap(c => [...c.symbolIds, ...c.relatedSymbolIds]));
  const remaining = new Map();
  for (const { u, reason } of abstentions) {
    if (resolved.has(u.subject) || remaining.has(u.subject)) {
      u.disposition = "review-only";
      u.reason = { code: resolved.has(u.subject) ? "superseded-abstention" : "additional-abstention" };
    } else remaining.set(u.subject, reason);
  }
  for (const reason of unique(remaining.values()))
    candidate.abstentions.push({ reason, symbolIds: [...remaining.keys()].filter(id => remaining.get(id) === reason).sort() });
}

export function evaluateClaims(facts, rows, retained = []) {
  return compile(facts, rows, retained, false);
}

// Callers authenticate each receipt and derive its generation from the
// sealed ancestry. Delivery order is never a tie-breaker. A replayed receipt
// is a set member, while two independently paid proofs remain two units.
export function accumulateClaims(facts, rows, retained = []) {
  const receipts = new Map();
  assert(Array.isArray(rows) && rows.length > 0 && rows.length <= 1024, "Invalid receipt count");
  for (const row of rows) {
    const { receiptSha256, generation = 0, candidate, quarantine } = row;
    assert(Number.isSafeInteger(generation) && generation >= 0, "Invalid receipt generation");
    assert(Boolean(candidate) !== Boolean(quarantine), "Missing or ambiguous selection");
    const prior = receipts.get(receiptSha256);
    if (prior) assert.deepEqual(row, prior, "Conflicting receipt identity");
    else receipts.set(receiptSha256, row);
  }
  const ordered = [...receipts.values()].sort((a, b) =>
    (a.generation ?? 0) - (b.generation ?? 0) || compare(a.receiptSha256, b.receiptSha256));
  return compile(facts, ordered, retained, true);
}

function compile(facts, rows, retained, accumulate) {
  const units = [], rules = [], flows = [], labels = [], observations = [];
  const all = facts.packets.flatMap(p => p.symbols);
  const names = group(all.map(s => s.id), named);
  const owners = new Map();
  const byDomain = group(rows, r => r.domain);
  assert(accumulate || (rows.length === byDomain.size && rows.length > 0));
  const selected = facts.packets.filter(p => byDomain.has(p.domain));
  assert(selected.length === byDomain.size);
  assert(!retained.some(row => byDomain.has(row.domain)), "Overlapping retained domain");
  const batches = selected.map(packet => {
    const { domain } = packet;
    const { digest, ...body } = packet;
    assert.equal(fingerprint(body), digest, "Changed SDK packet");
    const candidate = { version: accumulate ? accumulatedProjection : projection,
      domain, concepts: [], rules: [], recipes: [], aliases: [], observations: [], compositions: [], abstentions: [] };
    return { domain, digest, packet, candidate, cores: new Map(), links: new Map(), abstentions: [] };
  });
  const generation = new Map(rows.map(r => [r.receiptSha256, r.generation ?? 0]));
  const byProof = (a, b) => generation.get(a.receiptSha256) - generation.get(b.receiptSha256) ||
    compare(a.domain, b.domain) || compare(a.subject, b.subject) || compare(a.evidence.join(), b.evidence.join()) ||
    byId(a, b);
  for (const packet of facts.packets) for (const e of packet.evidence) if (e.kind === "declaration") {
    for (const id of e.symbolIds) {
      const owner = fingerprint([e.path, e.selector, e.sha256]);
      assert(!owners.has(id) || owners.get(id) === owner, "Conflicting SDK declaration identity");
      owners.set(id, owner);
    }
  }
  const contexts = [];
  for (const batch of batches) for (const row of byDomain.get(batch.domain)) {
    const { domain, digest, packet, candidate, links, cores } = batch;
    assert(row.digest === digest && /^[a-f0-9]{64}$/.test(row.receiptSha256));
    if (accumulate && row.quarantine) {
      reject(unit("receipt", "", row.quarantine, []), row.quarantine.code);
      continue;
    }
    const c = checkDomainShape(domainSchema(packet), row.candidate);
    // Empty lists satisfy the wire schema. The paid receipt still needs an
    // explicit exclusion even when an older claim keeps this domain indexed.
    if (accumulate && !Object.values(c).some(v => Array.isArray(v) && v.length)) {
      reject(unit("receipt", "", c, []), "silent-empty-response");
      continue;
    }
    if (accumulate && !c.concepts.length && !c.abstentions.length)
      reject(unit("receipt", "", c, []), "silent-empty-response");
    const symbols = new Map([...packet.symbols, ...packet.references ?? []].map(s => [s.id, s]));
    const refs = new Map(packet.evidence.map(e => [e.id, e]));
    const declined = c.abstentions.flatMap(a => a.symbolIds);
    const ids = [...c.concepts, ...c.rules, ...c.recipes, ...c.observations, ...c.compositions];
    const proposals = new Map();
    function unit(kind, path, input, evidence, fields = {}) {
      const inputSha256 = fingerprint(input), receiptSha256 = row.receiptSha256;
      const id = fingerprint([accumulate ? accumulationContract : contract, domain, digest, receiptSha256, path, inputSha256]);
      const result = { id, kind, domain, receiptSha256, path, inputSha256, evidence: unique(evidence),
        ...fields, disposition: "verified" };
      units.push(result);
      return result;
    }
    // Only supported, uniquely bound terms are retained as inert review suggestions.
    function label(path, text, deps, subjects, conditions = [], kind = "label") {
      const u = unit(kind, path, text, deps.flatMap(d => d.evidence), { dependencies: deps.map(d => d.id) });
      const aliases = names.get(normalize(text));
      if (!deps.length || deps.some(d => d.disposition === "rejected")) reject(u, "rejected-dependency");
      else if (aliases?.length > 1) reject(u, "ambiguous-symbol-alias");
      else if (aliases && !subjects.includes(aliases[0])) reject(u, "wrong-symbol-alias");
      else if (!grounded(text, subjects, conditions)) reject(u, "unsupported-label");
      else {
        review(u, text);
        labels.push({ u, text, subjects: unique(subjects) });
      }
      return u;
    }
    for (const [i, a] of c.abstentions.entries()) {
      const symbolIds = [];
      for (const [j, subject] of a.symbolIds.entries()) {
        const u = unit("abstention", `/abstentions/${i}/symbolIds/${j}`, a, [], { subject });
        if (declined.filter(id => id === subject).length !== 1) reject(u, "ambiguous-abstention");
        else if (c.concepts.some(g => g.symbolIds.includes(subject))) reject(u, "contradictory-abstention");
        else if (accumulate) batch.abstentions.push({ u, reason: a.reason });
        else symbolIds.push(subject);
      }
      if (symbolIds.length) candidate.abstentions.push({ reason: a.reason, symbolIds: symbolIds.sort() });
    }
    for (const [i, g] of c.concepts.entries()) {
      const path = "/concepts/" + i, cited = g.evidence.map(id => refs.get(id));
      const local = new Map(), edges = [], attempts = [];
      if (!ambiguous(ids, g.id)) proposals.set(g.id, { local, edges, attempts });
      for (const [j, e] of cited.entries()) {
        if (!e.symbolIds.some(id => [...g.symbolIds, ...g.relatedSymbolIds].includes(id)) ||
            g.evidence.indexOf(e.id) !== j) {
          const citation = unit("citation", path + "/evidence/" + j, e.id, [e.id]);
          reject(citation, g.evidence.indexOf(e.id) !== j ? "duplicate-citation" : "unrelated-evidence");
        }
      }
      for (const [j, subject] of g.symbolIds.entries()) {
        const decl = cited.filter(e => e.kind === "declaration" && e.symbolIds.includes(subject));
        const id = handle("c", subject);
        const u = unit("core", path + "/symbolIds/" + j, g, decl.map(e => e.id),
          { subject, projectedId: id, cited: unique(g.evidence) });
        attempts.push(u);
        if (symbols.get(subject).deprecated) reject(u, "deprecated-subject");
        else if (declined.includes(subject)) reject(u, "contradictory-abstention");
        else if (!decl.length) reject(u, "missing-exact-declaration");
        else if (u.evidence.length !== 1) reject(u, "ambiguous-declaration");
        else {
          // An identical declaration selected by several groups has one core.
          if (!cores.has(subject)) cores.set(subject, { id, terms: [], symbolIds: [subject],
            relatedSymbolIds: [], evidence: [...u.evidence] });
          local.set(subject, u);
        }
      }
      for (const [j, target] of g.relatedSymbolIds.entries()) {
        const witnesses = [...local.keys()].flatMap(subject => cited.filter(e =>
          e.kind !== "declaration" && e.symbolIds.includes(subject) && e.symbolIds.includes(target))
          .map(e => ({ subject, citation: e.id })));
        const endpoints = unique(witnesses.map(w => w.subject));
        // A related target can have more than one independently witnessed
        // endpoint. Each pair has its own identity and capacity decision.
        for (const subject of endpoints.length ? endpoints : [null]) {
          const proof = witnesses.filter(w => w.subject === subject).map(w => w.citation);
          const u = unit("edge", path + "/relatedSymbolIds/" + j, [g, subject], proof,
            { subject, target, cited: unique(g.evidence) });
          if (symbols.get(target).deprecated) reject(u, "deprecated-subject");
          else if (g.symbolIds.includes(target)) reject(u, "self-or-primary-reference");
          else if (declined.includes(target)) reject(u, "contradictory-abstention");
          else if (!local.size) reject(u, "rejected-primary");
          else if (!subject) reject(u, "relationship-lacks-common-evidence");
          else {
            u.dependencies = [local.get(subject).id];
            edges.push(u);
            if (!links.has(subject)) links.set(subject, []);
            links.get(subject).push(u);
          }
        }
      }
      g.terms.forEach((term, j) => label(path + "/terms/" + j, term, [...local.values()], [...local.keys()]));
    }
    const ctx = { c, packet, candidate, ids, proposals, unit, label, refs, symbols, declined, rules: new Map() };
    for (const [i, rule] of c.rules.entries()) {
      const { subject, when, conceptId, evidence } = rule;
      // A globally unique handle can still name a rule, recipe or observation.
      // Only the unambiguous concept table may resolve this reference.
      const proposal = proposals.get(conceptId);
      const core = proposal?.local.get(subject);
      const u = unit("rule", "/rules/" + i, rule, evidence, { subject, when, dependencies: core ? [core.id] : [] });
      verifyAction(u, rule, packet, false);
      if (ambiguous(ids, rule.id) || !proposal) reject(u, "ambiguous-or-missing-handle");
      else if (!core) {
        u.dependencies = proposal.attempts.map(d => d.id);
        if (u.reason) u.behaviorFailure = u.reason;
        reject(u, "unresolved-rule-primary");
      }
      const item = { ctx, rule, u };
      rules.push(item);
      if (!ambiguous(ids, rule.id)) ctx.rules.set(rule.id, item);
    }
    contexts.push(ctx);
  }

  for (const { links, cores, candidate, abstentions } of batches) {
    if (accumulate) {
      combineEdges(links, cores, generation);
      combineAbstentions(abstentions, cores, candidate);
      continue;
    }
    // A repeated primary can supply more than four targets. Project by
    // canonical ID, keeping excess pairs and all citations visible to review.
    for (const [subject, edges] of links) {
      const core = cores.get(subject);
      for (const target of unique(edges.map(u => u.target))) {
        const matching = edges.filter(u => u.target === target);
        if (core.relatedSymbolIds.length === 4) {
          for (const u of matching) {
            u.disposition = "review-only";
            u.reason = { code: "public-edge-limit" };
          }
          continue;
        }
        core.relatedSymbolIds.push(target);
        for (const u of matching.sort((a, b) => compare(a.evidence.join(), b.evidence.join()))) {
          const witness = u.evidence.find(id => core.evidence.includes(id)) ?? u.evidence[0];
          if (core.evidence.length === 8 && !core.evidence.includes(witness)) {
            u.disposition = "review-only";
            u.reason = { code: "public-citation-limit" };
          } else {
            u.projectedCitation = witness;
            core.evidence = unique([...core.evidence, witness]);
          }
        }
        if (!matching.some(valid)) core.relatedSymbolIds.pop();
      }
    }
  }

  const decisionKey = r => {
    assert(owners.has(r.subject), "Missing declaration owner");
    // A shared declaration can back different exports and entrypoints.
    return (accumulate ? r.subject : owners.get(r.subject)) + ":" + r.when;
  };
  const prior = retained.flatMap(r => r.candidate.rules);
  const occupied = new Set(prior.map(decisionKey));
  for (const [key, items] of group(rules.filter(r => valid(r.u)), x => decisionKey(x.rule))) {
    if (accumulate && !occupied.has(key)) {
      // Compare all semantic fields after checking each independent proof.
      // An illustration can be grounded by different exact example spans.
      const signatures = unique(items.map(({ rule }) => fingerprint(meaning(rule))));
      if (signatures.length > 1) {
        for (const { u } of items) reject(u, "contradictory-rule");
      } else corroborate(items, byProof);
    } else if (items.length > 1 || occupied.has(key)) {
      const conflict = unique(items.map(x => x.rule.relation)).length > 1;
      for (const { u } of items) reject(u, conflict ? "contradictory-rule" : "duplicate-rule");
    }
  }
  const accepted = new Map();
  for (const { ctx, rule, u } of rules) if (valid(u)) {
    const { subject, when } = rule;
    u.projectedId = handle("r", [subject, when]);
    if (u.corroborates) continue;
    const ids = { id: u.projectedId, conceptId: handle("c", subject) };
    ctx.candidate.rules.push(accumulate ? { ...ids, ...meaning(rule), evidence: u.evidence } :
      { ...rule, ...ids, evidence: u.evidence });
    accepted.set(decisionKey(rule), { rule, u });
  }
  for (const { candidate, cores } of batches) {
    for (const [subject, core] of cores) {
      core.terms = canonicalTerms(subject, candidate.rules.filter(r => r.conceptId === core.id), names, candidate.version);
      candidate.concepts.push(core);
    }
  }
  for (const ctx of contexts) {
    const { c, packet, candidate, ids, proposals, unit, label, refs, symbols, declined } = ctx;
    for (const [i, recipe] of c.recipes.entries()) {
      const path = "/recipes/" + i;
      const proposal = proposals.get(recipe.conceptId);
      const subjects = unique(recipe.steps.map(s => s.subject));
      const anchors = subjects.filter(subject => proposal?.local.has(subject) && subjects.every(id =>
        id === subject || proposal.edges.some(e => valid(e) && e.subject === subject && e.target === id)));
      const steps = recipe.steps.map((step, j) => {
        const { subject, when } = step;
        const u = unit("step", path + "/steps/" + j, step, step.evidence, { subject, when });
        verifyAction(u, step, packet, true);
        if (valid(u)) {
          const support = owners.has(subject) && accepted.get(decisionKey(step));
          if (support && sameStep(support.rule, step)) u.dependencies = [support.u.id];
          else if (prior.some(r => sameStep(r, step))) u.retainedRule = fingerprint(prior.find(r => sameStep(r, step)));
          else reject(u, "missing-verified-rule");
        }
        return u;
      });
      const u = unit("recipe", path, recipe, steps.flatMap(s => s.evidence), { dependencies: steps.map(s => s.id) });
      const flow = workflow(recipe.steps);
      if (ambiguous(ids, recipe.id) || !proposal) reject(u, "ambiguous-or-missing-handle");
      else if (!steps.every(valid)) reject(u, "rejected-step");
      else if (anchors.length !== 1) reject(u, "unresolved-recipe-anchor");
      else if (!flow) reject(u, "incomplete-or-unordered-workflow");
      else {
        const subject = anchors[0];
        if (accumulate) u.subject = subject;
        u.dependencies.push(proposal.local.get(subject).id, ...proposal.edges.filter(e =>
          valid(e) && e.subject === subject && subjects.includes(e.target)).map(e => e.id));
        u.projectedId = flow.id;
      }
      flows.push({ candidate, flow, u, recipe, anchors, label, path, subjects });
    }
    for (const [i, a] of c.aliases.entries()) {
      const r = ctx.rules.get(a.ruleId);
      const deps = r && r.rule.when !== "example" ? [r.u] : [];
      a.terms.forEach((term, j) => label(`/aliases/${i}/terms/${j}`, term, deps,
        r ? [r.rule.subject] : [], r ? [r.rule.when] : [], "alias"));
    }
    for (const [i, o] of c.observations.entries()) {
      const { subject, operations, outcome, scope } = o, path = "/observations/" + i;
      const u = unit("observation", path, o, o.evidence, { subject });
      const spans = o.evidence.map(id => refs.get(id));
      const target = symbols.get(subject);
      const test = spans.find(e => e.kind === "test");
      if (ambiguous(ids, o.id)) reject(u, "ambiguous-or-missing-handle");
      else if (target.deprecated || target.environment !== scope || declined.includes(subject)) reject(u, "invalid-observation-scope");
      else if (!["declaration", "source", "test"].every(k => spans.some(e => e.kind === k && e.symbolIds.includes(subject))))
        reject(u, "missing-observation-evidence");
      else if (!packet.sequences?.some(s => s.subject === subject && s.test === test.id && s.outcome === outcome &&
        (outcome === "exercised-together" ? s.operations.some((_, j) => operations.every((op, k) => s.operations[j + k] === op))
          : fingerprint(s.operations) === fingerprint(operations)))) reject(u, "unsupported-observation");
      else review(u, { operations, outcome, scope });
      observations.push({ u, o, label, path });
    }
    for (const [i, comp] of c.compositions.entries()) {
      const path = "/compositions/" + i;
      const deps = comp.ruleIds.map(id => ctx.rules.get(id)).filter(Boolean);
      const steps = deps.map(r => r.rule);
      const u = unit("composition", path, comp, steps.flatMap(s => s.evidence), { dependencies: deps.map(r => r.u.id) });
      if (ambiguous(ids, comp.id) || unique(comp.ruleIds).length !== comp.ruleIds.length) reject(u, "ambiguous-or-missing-handle");
      else if (deps.length !== comp.ruleIds.length || !deps.every(r => valid(r.u) && r.rule.when !== "example"))
        reject(u, "rejected-dependency");
      else if (steps.some(s => s.relation === "avoid" || s.scope !== steps[0].scope)) reject(u, "invalid-composition-scope");
      else if (!workflow(steps)) reject(u, "incomplete-or-unordered-workflow");
      else review(u, deps.map(r => r.u.projectedId));
      label(path + "/intent", comp.intent, [u], steps.map(s => s.subject), steps.map(s => s.when));
    }
  }
  for (const items of group(observations.filter(x => validSuggestion(x.u)), x => fingerprint([x.o.subject, x.o.operations])).values())
    if (items.length > 1) for (const { u } of items) reject(u, "ambiguous-observation");
  for (const { o, u, label, path } of observations) label(path + "/intent", o.intent, [u], [o.subject]);
  const priorRecipes = retained.flatMap(r => r.candidate.recipes);
  for (const [intent, items] of group(flows.filter(x => valid(x.u)), x => x.flow.intent)) {
    const priorRecipe = accumulate && priorRecipes.find(r => r.intent === intent);
    if (priorRecipe) {
      for (const { u, recipe } of items) {
        if (recipe.steps.length === priorRecipe.steps.length &&
            recipe.steps.every((step, i) => sameStep(priorRecipe.steps[i], step))) {
          u.retainedRecipe = fingerprint(priorRecipe);
          delete u.projectedId;
        } else reject(u, "conflicting-retained-recipe");
      }
    } else if (accumulate && unique(items.map(x => fingerprint(x.recipe.steps.map(meaning)))).length === 1)
      corroborate(items, byProof);
    else if (items.length > 1) for (const { u } of items) reject(u, "duplicate-recipe-intent");
  }
  for (const { candidate, flow, u, recipe, anchors, label, path, subjects } of flows) {
    if (valid(u) && !u.corroborates && !u.retainedRecipe) candidate.recipes.push({ ...flow, conceptId: handle("c", anchors[0]),
      steps: recipe.steps.map(s => ({ ...(accumulate ? meaning(s) : s), evidence: unique(s.evidence) })) });
    label(path + "/intent", recipe.intent, [u], subjects, recipe.steps.map(s => s.when));
  }
  for (const items of group(labels, x => normalize(x.text)).values())
    if (unique(items.map(x => fingerprint(x.subjects))).length > 1 ||
        unique(items.filter(x => x.u.kind === "alias").flatMap(x => x.u.dependencies)).length > 1)
      for (const { u } of items) reject(u, "ambiguous-term");
  const domains = batches.map(({ domain, digest, candidate }) => {
    for (const list of [candidate.concepts, candidate.rules, candidate.recipes]) list.sort(byId);
    const receipts = byDomain.get(domain);
    if (accumulate && receipts.every(r => r.quarantine)) return { domain, digest, quarantine: receipts[0].quarantine };
    return candidate.concepts.length || candidate.abstentions.length ? { domain, digest, candidate } :
      { domain, digest, quarantine: { phase: "semantic", code: "no-supported-claims", path: "" } };
  });
  const included = new Set([...domains, ...retained].map(r => r.domain));
  const scope = { packets: facts.packets.filter(p => included.has(p.domain)), identityPackets: facts.packets };
  const result = mergeDomains(scope, [...domains, ...retained]);
  assert(result.rejected.every(r => r.diagnostic && domains.some(d => d.domain === r.domain &&
    d.quarantine === r.diagnostic)), "Projection failed strict replay");
  if (accumulate) {
    const seen = new Map(units.map(u => [u.id, u]));
    assert.equal(seen.size, units.length, "Ambiguous occurrence identity");
    for (const u of units.filter(valid)) {
      const deps = [...(u.dependencies ?? []), ...(u.corroborates ? [u.corroborates] : [])];
      assert(deps.every(id => valid(seen.get(id))), "Unresolved claim dependency");
    }
    units.sort(byId);
  }
  verifyDependencies([...domains, ...retained], result.data);
  return { ...result, domains, units, quality: qualityOf(result.data) };
}
function validSuggestion(u) { return u.disposition === "review-only"; }
