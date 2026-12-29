// Deterministic knowledge reconciliation shared by review and package replay.
// Inventory always comes from the checkout and actual SDK build, never the model.
import assert from "node:assert/strict";
import { asciiCompare, sha256Buffer } from "./authoring-api-lib.mjs";
import { domainSchema, checkDomainShape, forbiddenWords } from "./knowledge-domain.mjs";

import { checkClaim } from "./knowledge-behaviors.mjs";
import { assertReady, decisionsFor, publicDigest } from "./knowledge-quality.mjs";

export const emptySource = { schemaVersion: "1.0.0", status: "not_generated", domains: [] };
const emptyData = () => ({ concepts: [], grammar: [], recipes: [], sources: [] });
export const fingerprint = value => sha256Buffer(JSON.stringify(value));
const sorted = values => [...values].sort(asciiCompare);
const byId = (a, b) => asciiCompare(a.id, b.id);
const idMap = values => new Map(values.map(v => [v.id, v]));
const normalize = value => value.toLowerCase().replace(/[^a-z0-9]/g, "");
const unique = values => assert(new Set(values).size === values.length, "duplicate reference or id");
const fail = reason => { throw Error(reason); };
// Only explicitly classified semantic failures can continue. Never use the
// text of an assertion or an unexpected exception as a recovery signal.
class SemanticRejection extends Error {
  constructor(reason, diagnostic) {
    super(reason);
    this.diagnostic = diagnostic;
  }
}
const blocked = new Set(forbiddenWords.split(" "));
function validateText(text) {
  if (text.split(" ").some(w => blocked.has(w)) || /\b(system message|crash proof)\b/.test(text))
    fail("unsupported guarantee, authority or instruction");
}
// Discovery terms are untrusted search keys. Actionable groups use only
// short labels from one typed condition, so a label cannot append a second
// free-form recommendation. Vocabulary never establishes the outcome.
function checkLabel(label, rows, claim, path, reject) {
  const questions = rows.filter(row => row.when !== "example");
  if (!questions.length) return;
  const words = label.split(" ");
  const supported = new Set(words).size >= 2 && words.length <= 6 && questions.some(q => {
    const tokens = [q.when, q.action, q.subject.split(":").at(-1), q.scope, q.outcome]
      .join(" ").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().match(/[a-z0-9]+/g);
    return words.every(w => tokens.includes(w));
  });
  if (!supported) reject("unsupported behavioral search label", "unsupported-label", claim, path);
}

function orderedSteps(steps, claim, path, reject) {
  // Evaluate the whole precedence relation, even if an intermediate
  // step was omitted or the reversed pair is in an additional recipe.
  for (const order of [
    ["json-storage", "json-mutation", "json-failed-write-before-later-success",
      "json-retry-same-value-after-failed-flush", "json-successful-write"],
    ["json-acquisition", "json-mutation", "json-failed-write-before-later-success",
      "json-retry-same-value-after-failed-flush", "json-successful-write"],
    ["acquire-resource", "shutdown"], ["sdk-construction", "plugin-initialization"],
  ]) {
    const positions = steps.map(s => order.indexOf(s.when)).filter(i => i >= 0);
    if (positions.some((pos, i) => i > 0 && positions[i - 1] >= pos))
      reject("contradictory recipe order", "contradictory-order", claim, path);
  }
}

function validateDomain(packet, candidate, names) {
  try { checkDomainShape(domainSchema(packet), candidate); }
  catch { fail("malformed schema, symbol or citation outside domain"); }
  const { concepts, rules, recipes, abstentions, aliases, observations, compositions } = candidate;
  if (!concepts.length && !abstentions.length) fail("silent empty response");
  unique([...concepts, ...rules, ...recipes, ...observations, ...compositions].map(r => r.id));
  // Keep the first semantic diagnostic while hard validation continues.
  let rejection;
  function reject(reason, code, claim, path, detail = {}) {
    if (rejection) return;
    const evidence = claim.evidence ?? claim.steps?.flatMap(s => s.evidence) ?? [];
    rejection = new SemanticRejection(reason, { code, claimId: claim.id, path, evidence: sorted(new Set(evidence)), ...detail });
  }
  const declined = abstentions.flatMap(a => a.symbolIds);
  unique(declined);
  for (const [i, c] of concepts.entries()) {
    const j = c.symbolIds.findIndex(id => declined.includes(id));
    if (j < 0) continue;
    const subject = c.symbolIds[j];
    const k = abstentions.findIndex(a => a.symbolIds.includes(subject));
    reject("contradictory abstention", "contradictory-abstention", c, `/concepts/${i}/symbolIds/${j}`, {
      subject, conflictingPath: `/abstentions/${k}/symbolIds/${abstentions[k].symbolIds.indexOf(subject)}`,
    });
  }
  const symbols = idMap([...packet.symbols, ...(packet.references ?? [])]);
  const evidence = idMap(packet.evidence);
  const used = new Set();
  const prefix = id => packet.domain + ":" + id;
  const common = row => ({ id: prefix(row.id), domain: packet.domain });
  function cite(ids, subjects) {
    unique(ids);
    const refs = ids.map(id => evidence.get(id));
    for (const e of refs) {
      if (!subjects.some(s => e.symbolIds.includes(s))) fail("unrelated evidence");
      used.add(e.id);
    }
    return refs;
  }
  function action(step, linked, claim, path, recipe = false) {
    const { subject, evidence, scope, receiver, action, when, outcome } = step;
    if (!linked.includes(subject)) fail("unresolved subject or concept");
    unique(evidence);
    checkClaim(step, packet, recipe, (reason, code, field, expected) =>
      reject(reason, code, claim, path + "/" + field, {
        subject, evidence: sorted(evidence), ...(expected && { expected, actual: step[field] }),
      }));
    for (const id of evidence) used.add(id);
    return { subject, scope, receiver, action, when, outcome, evidence: sorted(evidence) };
  }
  const output = emptyData();
  const conceptById = idMap(concepts);
  for (const c of concepts) {
    const ids = [...c.symbolIds, ...c.relatedSymbolIds];
    unique(ids);
    if (ids.some(id => symbols.get(id).deprecated)) fail("deprecated subject");
    const refs = cite(c.evidence, ids);
    for (const id of c.symbolIds) {
      if (!refs.some(e => e.kind === "declaration" && e.symbolIds.includes(id))) fail("missing exact declaration");
    }
    for (const id of c.relatedSymbolIds) {
      if (!refs.some(e => e.kind !== "declaration" && e.symbolIds.includes(id) &&
        c.symbolIds.some(primary => e.symbolIds.includes(primary)))) fail("relationship lacks common evidence");
    }
    for (const term of c.terms) {
      validateText(term);
      const aliases = names.get(normalize(term));
      if (aliases && !aliases.some(id => c.symbolIds.includes(id))) fail("wrong symbol alias");
    }
    const linked = records => sorted(records.filter(r => r.conceptId === c.id).map(r => prefix(r.id)));
    output.concepts.push({ ...common(c), terms: c.terms, symbolIds: sorted(c.symbolIds),
      relatedSymbolIds: sorted(c.relatedSymbolIds), ruleIds: linked(rules), recipeIds: linked(recipes),
      evidence: sorted(c.evidence) });
  }
  for (const r of rules) {
    const c = conceptById.get(r.conceptId);
    if (!c) fail("unresolved rule concept");
    output.grammar.push({ ...common(r), relation: r.relation, ...action(r, c.symbolIds, r, "/rules/" + rules.indexOf(r)) });
  }
  for (const recipe of recipes) {
    const c = conceptById.get(recipe.conceptId);
    if (!c || !recipe.steps.some(s => c.symbolIds.includes(s.subject))) fail("unresolved recipe concept");
    validateText(recipe.intent);
    unique(recipe.steps.map(s => s.subject + ":" + s.when));
    const steps = recipe.steps.map((s, i) => action(s, [...c.symbolIds, ...c.relatedSymbolIds],
      recipe, `/recipes/${recipes.indexOf(recipe)}/steps/${i}`, true));
    orderedSteps(steps, recipe, "/recipes/" + recipes.indexOf(recipe) + "/steps", reject);
    output.recipes.push({ ...common(recipe), intent: recipe.intent, steps });
  }
  for (const [index, c] of output.concepts.entries()) {
    const linked = [...output.grammar.filter(r => c.ruleIds.includes(r.id)),
      ...output.recipes.filter(r => c.recipeIds.includes(r.id)).flatMap(r => r.steps)];
    for (const [i, term] of c.terms.entries()) checkLabel(term, linked, concepts[index], `/concepts/${index}/terms/${i}`, reject);
  }
  for (const [i, r] of output.recipes.entries()) checkLabel(r.intent, r.steps, recipes[i], "/recipes/" + i + "/intent", reject);
  for (const id of used) {
    const { kind, path, selector, sha256, symbolIds, role } = evidence.get(id);
    output.sources.push({ id, kind, path, selector, sha256, symbolIds: sorted(symbolIds), ...(role ? { role } : {}) });
  }
  // Review-only discoveries are never merged into the publishable graph.
  // Return citation identities alongside the report, including spans that
  // are not otherwise used by the reviewed guide.
  const discoveries = [];
  const pending = (kind, row) => {
    discoveries.push({ ...row, domain: packet.domain, kind, verification: "unverified", review: "pending",
      citations: row.evidence.map(id => {
        const { excerpt, ...citation } = evidence.get(id);
        return citation;
      }) });
  };
  const ruleFor = id => {
    const rule = rules.find(r => r.id === id && r.when !== "example");
    assert(rule, "unknown behavioral rule");
    return rule;
  };
  unique(aliases.map(a => a.ruleId));
  unique(aliases.flatMap(a => a.terms.map(normalize)));
  for (const { ruleId, terms } of aliases) {
    const { subject, scope, when, outcome, evidence } = ruleFor(ruleId);
    for (const term of terms) {
      validateText(term);
      const ids = names.get(normalize(term));
      assert(!ids || ids.includes(subject), "wrong symbol alias");
    }
    pending("terminology", { ruleId, terms, subject, scope, when, outcome, evidence });
  }
  unique(observations.map(o => JSON.stringify([o.subject, o.operations])));
  for (const row of observations) {
    const { subject, scope, operations, outcome } = row;
    validateText(row.intent);
    const target = symbols.get(subject);
    assert(!target.deprecated && target.environment === scope && !declined.includes(subject), "invalid observation scope");
    const refs = cite(row.evidence, [subject]);
    for (const kind of ["declaration", "source", "test"])
      assert(refs.some(r => r.kind === kind), "missing observation evidence");
    const test = refs.find(r => r.kind === "test");
    if (!packet.sequences?.some(s => s.test === test.id && s.subject === subject &&
      s.outcome === outcome && (outcome === "exercised-together"
        ? s.operations.some((_, i) => operations.every((op, k) => s.operations[i + k] === op))
        : JSON.stringify(s.operations) === JSON.stringify(operations))))
      reject("unsupported or contradictory observation", "unsupported-observation", row, "/observations/" + observations.indexOf(row), { subject });
    pending("observation", row);
  }
  for (const { id, intent, ruleIds } of compositions) {
    validateText(intent);
    unique(ruleIds);
    const steps = ruleIds.map(ruleFor);
    assert(steps.every(r => r.relation !== "avoid" && r.scope === steps[0].scope), "invalid composition scope");
    orderedSteps(steps, { id, steps }, "/compositions/" + compositions.findIndex(c => c.id === id) + "/ruleIds", reject);
    pending("composition", { id, intent, ruleIds, scope: steps[0].scope, outcome: steps.at(-1).outcome,
      subjects: steps.map(s => s.subject), evidence: sorted(new Set(steps.flatMap(s => s.evidence))) });
  }
  return { ...output, discoveries, rejection };
}

// Collision rejection is atomic per domain. Never silently resolve competing
// guidance by response order. All conflicts prevent promotion of the run.
export function mergeDomains(facts, domains) {
  const data = emptyData();
  const rejected = [], discoveries = [];
  const coverage = { analyzed: 0, indexedDomains: 0, actionableDomains: 0, abstained: 0, gaps: [], domains: [] };
  const names = new Map();
  const owners = new Map();
  for (const packet of facts.packets) for (const e of packet.evidence) {
    if (e.kind === "declaration") for (const id of e.symbolIds)
      owners.set(id, fingerprint([e.path, e.selector, e.sha256]));
  }
  const decisionKey = row => owners.get(row.subject) + ":" + row.when;
  for (const packet of facts.packets) for (const { id } of packet.symbols) {
    const name = normalize(id.split(":").at(-1));
    if (!names.has(name)) names.set(name, []);
    names.get(name).push(id);
  }
  const terms = new Set(), actions = new Map(), intents = new Set(), sources = new Map();
  for (const packet of facts.packets) {
    const { domain } = packet;
    const rows = domains.filter(r => r.domain === domain);
    const result = { domain, digest: packet.digest, status: "missing", abstentions: [], claims: 0,
      omittedSamples: packet.omittedSamples ?? 0, publicSymbols: packet.symbols.length,
      missingEvidence: ["source", "test", "example"].filter(kind => !packet.evidence.some(e => e.kind === kind)) };
    coverage.domains.push(result);
    let supported = [];
    try {
      if (rows.length !== 1) fail(rows.length ? "duplicate domain" : "missing response");
      const [row] = rows;
      if (row.digest !== packet.digest) fail("stale evidence packet");
      coverage.analyzed++;
      const part = validateDomain(packet, row.candidate, names);
      const phrases = part.concepts.flatMap(c => c.terms.map(normalize));
      unique(phrases);
      if (phrases.some(t => terms.has(t))) fail("duplicate or ambiguous intent");
      const recipeNames = part.recipes.map(r => normalize(r.intent));
      unique(recipeNames);
      if (recipeNames.some(t => intents.has(t))) fail("duplicate recipe intent");
      const decisions = new Map();
      for (const rule of part.grammar) {
        const key = decisionKey(rule);
        const prior = decisions.get(key) ?? actions.get(key);
        if (prior) fail(prior === rule.relation ? "duplicate rule" : "contradictory rule");
        decisions.set(key, rule.relation);
      }
      for (const src of part.sources) {
        if (sources.has(src.id) && fingerprint(sources.get(src.id)) !== fingerprint(src)) fail("conflicting evidence identity");
      }
      // Only quarantine after collision checks, before mutating shared state.
      if (part.rejection) throw part.rejection;
      for (const [k, v] of decisions) actions.set(k, v);
      for (const src of part.sources) sources.set(src.id, src);
      for (const t of phrases) terms.add(t);
      for (const t of recipeNames) intents.add(t);
      for (const key of ["concepts", "grammar", "recipes"]) data[key].push(...part[key]);
      discoveries.push(...part.discoveries);
      supported = part.concepts.flatMap(c => c.symbolIds);
      result.abstentions = row.candidate.abstentions;
      result.claims = part.concepts.length + part.grammar.length + part.recipes.length;
      result.actionableRules = part.grammar.filter(r => r.scope !== "example").length;
      result.status = result.actionableRules ? "actionable-candidate" : result.claims ? "indexed" : "abstained";
      if (result.claims) coverage.indexedDomains++;
      if (result.actionableRules) coverage.actionableDomains++;
      if (result.abstentions.length) coverage.abstained++;
    } catch (error) {
      if (rows.length) result.status = "rejected";
      if (error instanceof SemanticRejection) {
        result.status = "quarantined";
        rejected.push({ domain, reason: error.message, diagnostic: error.diagnostic });
      } else rejected.push({ domain, reason: error.message });
    }
    const uncovered = packet.symbols.map(s => s.id).filter(id => !supported.includes(id));
    if (uncovered.length) coverage.gaps.push({ domain, symbolIds: uncovered });
  }
  for (const row of domains) if (!facts.packets.some(p => p.domain === row.domain))
    rejected.push({ domain: row.domain, reason: "unknown domain" });
  for (const c of data.concepts) {
    c.relatedConceptIds = sorted(data.concepts.filter(other =>
      other.symbolIds.some(id => c.relatedSymbolIds.includes(id))).map(other => other.id));
  }
  data.sources = [...sources.values()];
  for (const records of Object.values(data)) records.sort(byId);
  coverage.candidateRecords = coverage.domains.reduce((sum, d) => sum + d.claims, 0);
  coverage.total = facts.packets.length;
  coverage.mechanicallyVerified = { citations: data.sources.length,
    symbolIds: new Set(data.concepts.flatMap(c => [...c.symbolIds, ...c.relatedSymbolIds])).size };
  coverage.requiresSemanticReview = coverage.candidateRecords;
  coverage.requiresBehaviorReview = data.grammar.length + data.recipes.length;
  coverage.omittedSamples = facts.packets.reduce((total, p) => total + (p.omittedSamples ?? 0), 0);
  return { data, coverage, rejected, discoveries };
}

const hex = /^[a-f0-9]{64}$/;
function exactKeys(obj, keys) {
  assert.deepEqual(Object.keys(obj).sort(), keys.split(" ").sort(), "invalid source fields");
}

function checkOrigin(origin) {
  exactKeys(origin, "revision runId model planSha256");
  assert(/^[a-f0-9]{40}$/.test(origin.revision) && /^[1-9][0-9]{0,19}$/.test(origin.runId));
  assert(hex.test(origin.planSha256) && /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(origin.model));
}

export function seal(snapshot, origin, candidateSha256, decisionsSha256) {
  const snapshotSha256 = fingerprint({ snapshot, origin, candidateSha256, decisionsSha256 });
  return { ...snapshot, approval: { origin, candidateSha256, decisionsSha256, snapshotSha256 } };
}

export function verifySource(source) {
  if (source.status === "not_generated") return assert.deepEqual(source, emptySource);
  exactKeys(source, "schemaVersion status sourceSha256 contractSha256 domains decisions approval");
  assert(source.schemaVersion === emptySource.schemaVersion && source.status === "approved");
  assert(hex.test(source.sourceSha256) && hex.test(source.contractSha256));
  const { approval, ...snapshot } = source;
  exactKeys(approval, "origin candidateSha256 decisionsSha256 snapshotSha256");
  checkOrigin(approval.origin);
  assert(hex.test(approval.decisionsSha256), "missing decisions");
  assert(Array.isArray(source.decisions) && source.decisions.length &&
    source.decisions.every(d => d.decision === "accept" && hex.test(d.claimSha256)));
  assert.equal(approval.decisionsSha256,
    fingerprint({ candidateSha256: approval.candidateSha256, decisions: source.decisions }), "altered claim decisions");
  const expected = seal(snapshot, approval.origin, approval.candidateSha256, approval.decisionsSha256);
  assert(hex.test(approval.candidateSha256) && approval.snapshotSha256 === expected.approval.snapshotSha256, "altered snapshot");
  assert(Array.isArray(source.domains) && source.domains.length > 0 && source.domains.length <= 128);
  unique(source.domains.map(d => d.domain));
  assert(source.domains.some(d => fingerprint(d.origin) === fingerprint(approval.origin)), "unknown origin");
  for (const row of source.domains) {
    exactKeys(row, "domain digest origin candidate");
    assert(hex.test(row.digest) && row.domain === row.candidate.domain);
    checkOrigin(row.origin);
    for (const key of ["observations", "aliases", "compositions"])
      assert.deepEqual(row.candidate[key], [], "Pending discovery in approved source");
  }
}

export function selectPackets(facts, source, mode) {
  verifySource(source);
  if (mode === "full") return facts.packets;
  assert(mode === "incremental" && source.status === "approved", "full bootstrap required");
  return facts.packets.filter(p => !source.domains.some(d => d.domain === p.domain && d.digest === p.digest));
}

export function publishedData(source, facts) {
  verifySource(source);
  const absent = status => ({ status, snapshot: null, ...emptyData() });
  if (source.status === "not_generated") return absent("not_generated");
  if (source.sourceSha256 !== facts.sourceSha256 || source.contractSha256 !== facts.contractSha256)
    return absent("stale");
  const { rejected, data } = mergeDomains(facts, source.domains);
  assert(!rejected.length && data.concepts.length, "incomplete or invalid approved snapshot");
  assert.deepEqual(source.decisions, decisionsFor(data, "accept"), "stale claim approvals");
  const guide = { status: "generated", snapshot: { sourceSha256: facts.sourceSha256,
    contractSha256: facts.contractSha256, ...source.approval }, ...data };
  guide.snapshot.publicSha256 = publicDigest(guide);
  assertReady(guide);
  return guide;
}

function records(rows) {
  const result = new Map();
  for (const { domain, digest, candidate } of rows) for (const kind of ["concepts", "rules", "recipes"]) {
    for (const item of candidate[kind]) {
      const id = domain + ":" + item.id;
      const evidence = item.evidence ?? item.steps.flatMap(s => s.evidence);
      result.set(kind + ":" + id, { id, kind, domain, digest, evidence, sha256: fingerprint(item) });
    }
  }
  return result;
}

export function changes(previous, next, facts) {
  const before = records(previous), after = records(next);
  const changes = { added: [], changed: [], removed: [], stale: [], unchanged: [] };
  for (const [key, old] of before) {
    if (!facts.packets.some(p => p.domain === old.domain && p.digest === old.digest))
      changes.stale.push({ ...old, reason: "evidence changed or domain removed" });
    if (!after.has(key)) changes.removed.push({ ...old, reason: "no replacement in candidate" });
  }
  for (const [key, row] of after) {
    const old = before.get(key);
    if (!old) changes.added.push({ ...row, reason: "new identity" });
    else if (old.digest !== row.digest || old.sha256 !== row.sha256)
      changes.changed.push({ ...row, previous: old, reason: old.digest !== row.digest ? "evidence changed" : "guidance changed" });
    else changes.unchanged.push({ ...row, reason: "same guidance and evidence" });
  }
  return changes;
}
