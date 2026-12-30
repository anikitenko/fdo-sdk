// Deterministic knowledge reconciliation shared by review and package replay.
// Inventory always comes from the checkout and actual SDK build, never the model.
import assert from "node:assert/strict";
import { asciiCompare, sha256Buffer } from "./authoring-api-lib.mjs";
import { domainSchema, DomainShapeError, checkDomainShape } from "./knowledge-domain.mjs";
import { searchLabel, claimHandle } from "./knowledge-labels.mjs";
import { accumulatedProjection, accumulationContract, canonicalTerms, handle, isProjection,
  sameStep, workflow } from "./knowledge-projection.mjs";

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
// Only emit structured, validator-owned metadata. Never serialize an
// exception, assertion diff, source excerpt or arbitrary provider field.
class ContentRejection extends Error {}
function fail(reason, path = "", phase = "graph", code = reason.replaceAll(" ", "-")) {
  throw Object.assign(new ContentRejection(reason), { hard: { code, path, phase } });
}
function distinct(seen, value, path, phase) {
  if (seen.has(value)) fail("duplicate reference or id", path, phase);
  seen.add(value);
}
// Only validator-created content errors can be isolated. Unknown exceptions
// (including broken inventory, schema or validator code) must fail closed.
class SemanticRejection extends Error {
  constructor(reason, diagnostic) {
    super(reason);
    this.diagnostic = diagnostic;
  }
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

function validateDomain(packet, candidate, names, probe) {
  const schema = domainSchema(packet);
  const projected = isProjection(candidate);
  // Internal projections can contain more than the wire format's eight
  // groups. Bound accumulated claims by packet and installed graph limits.
  if (projected) {
    schema.properties.version.enum = [candidate.version];
    schema.properties.concepts.maxItems = packet.symbols.length;
    if (candidate.version === accumulatedProjection) {
      schema.properties.rules.maxItems = Math.min(1536, 12 * packet.symbols.length);
      schema.properties.recipes.maxItems = Math.min(512, 4 * packet.symbols.length);
    }
  }
  try { checkDomainShape(schema, candidate); }
  catch (error) {
    if (!(error instanceof DomainShapeError)) throw error;
    fail(error.message, error.path, "schema", "invalid-domain-shape");
  }
  const { concepts, rules, recipes, abstentions, aliases, observations, compositions } = candidate;
  if (projected) {
    assert(!aliases.length && !observations.length && !compositions.length);
    for (const c of concepts) {
      assert(c.symbolIds.length === 1 && c.id === handle("c", c.symbolIds[0]));
      assert.deepEqual(c.terms, canonicalTerms(c.symbolIds[0], rules.filter(r => r.conceptId === c.id), names, candidate.version));
      assert(rules.filter(r => r.conceptId === c.id).length <= 12);
      assert(recipes.filter(r => r.conceptId === c.id).length <= 4);
    }
    for (const r of rules) assert.equal(r.id, handle("r", [r.subject, r.when]));
    for (const r of recipes) assert.deepEqual({ id: r.id, intent: r.intent }, workflow(r.steps));
  }
  probe?.stage("domain.labels");
  const conditions = schema.$defs.when.enum;
  function validateText(text, path, group) {
    if (!projected && !searchLabel(text, packet, group))
      fail("outside search label grammar", path, "label", "unsupported-label");
  }
  for (const [group, rows] of Object.entries({ concepts, aliases })) {
    for (const [i, row] of rows.entries())
      row.terms.forEach((term, j) => validateText(term, `/${group}/${i}/terms/${j}`, group));
  }
  for (const [group, rows] of Object.entries({ recipes, observations, compositions }))
    rows.forEach((row, i) => validateText(row.intent, `/${group}/${i}/intent`, group));
  if (!concepts.length && !abstentions.length) fail("silent empty response");
  probe?.stage("domain.references");
  const claimIds = new Set();
  for (const [group, records] of Object.entries({ concepts, rules, recipes, observations, compositions }))
    for (const [i, row] of records.entries()) {
      const pointer = `/${group}/${i}/id`;
      if (!claimHandle(row.id, packet, conditions)) fail("invalid claim handle", pointer, "label", "unsupported-label");
      distinct(claimIds, row.id, pointer);
    }
  // Keep the first semantic diagnostic while hard validation continues.
  let rejection;
  function reject(reason, code, claim, path, detail = {}) {
    if (rejection) return;
    const evidence = claim.evidence ?? claim.steps?.flatMap(s => s.evidence) ?? [];
    rejection = new SemanticRejection(reason, { code, claimId: claim.id, path, evidence: sorted(new Set(evidence)), ...detail });
  }
  const declined = abstentions.flatMap(a => a.symbolIds);
  const seenDeclined = new Set();
  for (const [i, row] of abstentions.entries())
    row.symbolIds.forEach((id, j) => distinct(seenDeclined, id, `/abstentions/${i}/symbolIds/${j}`));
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
  function cite(ids, subjects, path) {
    const seen = new Set();
    const refs = ids.map(id => evidence.get(id));
    for (const [i, e] of refs.entries()) {
      const pointer = path + "/evidence/" + i;
      distinct(seen, e.id, pointer, "evidence");
      if (!subjects.some(s => e.symbolIds.includes(s))) fail("unrelated evidence", pointer, "evidence");
      used.add(e.id);
    }
    return refs;
  }
  function action(step, linked, claim, path, recipe = false) {
    const { subject, evidence, scope, receiver, action, when, outcome } = step;
    if (!linked.includes(subject)) fail("unresolved subject or concept", path + "/subject");
    const seen = new Set();
    evidence.forEach((id, i) => distinct(seen, id, path + "/evidence/" + i, "evidence"));
    checkClaim(step, packet, recipe, (reason, code, field, expected) =>
      reject(reason, code, claim, path + "/" + field, {
        subject, evidence: sorted(evidence), ...(expected && { expected, actual: step[field] }),
      }), (reason, field, code) => fail(reason, path + "/" + field, field === "evidence" ? "evidence" : "behavior", code));
    for (const id of evidence) used.add(id);
    return { subject, scope, receiver, action, when, outcome, evidence: sorted(evidence) };
  }
  probe?.stage("domain.evidence");
  const output = emptyData();
  const conceptById = idMap(concepts);
  for (const [index, c] of concepts.entries()) {
    const path = "/concepts/" + index;
    const ids = [...c.symbolIds, ...c.relatedSymbolIds];
    const seen = new Set();
    for (const field of ["symbolIds", "relatedSymbolIds"]) for (const [i, id] of c[field].entries()) {
      const pointer = path + "/" + field + "/" + i;
      distinct(seen, id, pointer);
      if (symbols.get(id).deprecated) fail("deprecated subject", pointer);
    }
    const refs = cite(c.evidence, ids, path);
    for (const id of c.symbolIds) {
      if (!refs.some(e => e.kind === "declaration" && e.symbolIds.includes(id)))
        fail("missing exact declaration", path + "/symbolIds/" + c.symbolIds.indexOf(id), "evidence");
    }
    for (const id of c.relatedSymbolIds) {
      if (!refs.some(e => e.kind !== "declaration" && e.symbolIds.includes(id) &&
        c.symbolIds.some(primary => e.symbolIds.includes(primary))))
        fail("relationship lacks common evidence", path + "/relatedSymbolIds/" + c.relatedSymbolIds.indexOf(id), "evidence");
    }
    for (const [i, term] of c.terms.entries()) {
      const pointer = path + "/terms/" + i;
      const aliases = names.get(normalize(term));
      if (aliases && !aliases.some(id => c.symbolIds.includes(id))) fail("wrong symbol alias", pointer);
    }
    const linked = records => sorted(records.filter(r => r.conceptId === c.id).map(r => prefix(r.id)));
    output.concepts.push({ ...common(c), terms: c.terms, symbolIds: sorted(c.symbolIds),
      relatedSymbolIds: sorted(c.relatedSymbolIds), ruleIds: linked(rules), recipeIds: linked(recipes),
      evidence: sorted(c.evidence) });
  }
  probe?.stage("domain.behavior");
  for (const [i, r] of rules.entries()) {
    const c = conceptById.get(r.conceptId);
    if (!c) fail("unresolved rule concept", "/rules/" + i + "/conceptId");
    output.grammar.push({ ...common(r), relation: r.relation, ...action(r, c.symbolIds, r, "/rules/" + i) });
  }
  for (const [index, recipe] of recipes.entries()) {
    const c = conceptById.get(recipe.conceptId);
    const path = "/recipes/" + index;
    if (!c || !recipe.steps.some(s => c.symbolIds.includes(s.subject))) fail("unresolved recipe concept", path + "/conceptId");
    const seen = new Set();
    recipe.steps.forEach((s, i) => distinct(seen, s.subject + ":" + s.when, path + "/steps/" + i));
    const steps = recipe.steps.map((s, i) => action(s, [...c.symbolIds, ...c.relatedSymbolIds],
      recipe, `${path}/steps/${i}`, true));
    orderedSteps(steps, recipe, path + "/steps", reject);
    output.recipes.push({ ...common(recipe), intent: recipe.intent, steps });
  }
  if (!projected) for (const [index, c] of output.concepts.entries()) {
    const linked = [...output.grammar.filter(r => c.ruleIds.includes(r.id)),
      ...output.recipes.filter(r => c.recipeIds.includes(r.id)).flatMap(r => r.steps)];
    for (const [i, term] of c.terms.entries()) checkLabel(term, linked, concepts[index], `/concepts/${index}/terms/${i}`, reject);
  }
  if (!projected) for (const [i, r] of output.recipes.entries()) checkLabel(r.intent, r.steps, recipes[i], "/recipes/" + i + "/intent", reject);
  for (const id of used) {
    const { kind, path, selector, sha256, symbolIds, role } = evidence.get(id);
    output.sources.push({ id, kind, path, selector, sha256, symbolIds: sorted(symbolIds), ...(role ? { role } : {}) });
  }
  // Review-only discoveries are never merged into the publishable graph.
  // Return citation identities alongside the report, including spans that
  // are not otherwise used by the reviewed guide.
  probe?.stage("domain.discoveries");
  const discoveries = [];
  const pending = (kind, row) => {
    discoveries.push({ ...row, domain: packet.domain, kind, verification: "unverified", review: "pending",
      citations: row.evidence.map(id => {
        const { excerpt, ...citation } = evidence.get(id);
        return citation;
      }) });
  };
  const ruleFor = (id, path) => {
    const rule = rules.find(r => r.id === id && r.when !== "example");
    if (!rule) fail("unknown behavioral rule", path);
    return rule;
  };
  const aliasRules = new Set(), aliasTerms = new Set();
  for (const [i, { ruleId, terms }] of aliases.entries()) {
    const path = "/aliases/" + i;
    distinct(aliasRules, ruleId, path + "/ruleId");
    const { subject, scope, when, outcome, evidence } = ruleFor(ruleId, path + "/ruleId");
    for (const [j, term] of terms.entries()) {
      const pointer = path + "/terms/" + j;
      distinct(aliasTerms, normalize(term), pointer);
      const ids = names.get(normalize(term));
      if (ids && !ids.includes(subject)) fail("wrong symbol alias", pointer);
    }
    pending("terminology", { ruleId, terms, subject, scope, when, outcome, evidence });
  }
  const observed = new Set();
  for (const [i, row] of observations.entries()) {
    const path = "/observations/" + i;
    distinct(observed, JSON.stringify([row.subject, row.operations]), path + "/operations");
    const { subject, scope, operations, outcome } = row;
    const target = symbols.get(subject);
    if (target.deprecated || target.environment !== scope || declined.includes(subject))
      fail("invalid observation scope", path + "/scope", "behavior");
    const refs = cite(row.evidence, [subject], path);
    for (const kind of ["declaration", "source", "test"])
      if (!refs.some(r => r.kind === kind)) fail("missing observation evidence", path + "/evidence", "evidence");
    const test = refs.find(r => r.kind === "test");
    if (!packet.sequences?.some(s => s.test === test.id && s.subject === subject &&
      s.outcome === outcome && (outcome === "exercised-together"
        ? s.operations.some((_, i) => operations.every((op, k) => s.operations[i + k] === op))
        : JSON.stringify(s.operations) === JSON.stringify(operations))))
      reject("unsupported or contradictory observation", "unsupported-observation", row, path, { subject });
    pending("observation", row);
  }
  for (const [i, { id, intent, ruleIds }] of compositions.entries()) {
    const path = "/compositions/" + i;
    const seen = new Set();
    const steps = ruleIds.map((ruleId, j) => {
      const pointer = path + "/ruleIds/" + j;
      distinct(seen, ruleId, pointer);
      return ruleFor(ruleId, pointer);
    });
    const invalid = steps.findIndex(r => r.relation === "avoid" || r.scope !== steps[0].scope);
    if (invalid >= 0) fail("invalid composition scope", path + "/ruleIds/" + invalid, "behavior");
    orderedSteps(steps, { id, steps }, path + "/ruleIds", reject);
    pending("composition", { id, intent, ruleIds, scope: steps[0].scope, outcome: steps.at(-1).outcome,
      subjects: steps.map(s => s.subject), evidence: sorted(new Set(steps.flatMap(s => s.evidence))) });
  }
  return { ...output, discoveries, rejection };
}

// Collision rejection is atomic per domain. Never silently resolve competing
// guidance by response order. A conflict requires repair or explicit exclusion.
export function mergeDomains(facts, domains, exclusions = [], probe) {
  const data = emptyData();
  const rejected = [], discoveries = [];
  const coverage = { analyzed: 0, indexedDomains: 0, actionableDomains: 0, abstained: 0, gaps: [], domains: [] };
  const names = new Map();
  const owners = new Map();
  for (const packet of facts.packets) for (const e of packet.evidence) {
    if (e.kind === "declaration") for (const id of e.symbolIds)
      owners.set(id, fingerprint([e.path, e.selector, e.sha256]));
  }
  const exactSubjects = domains.some(r => r.candidate?.version === accumulatedProjection);
  const decisionKey = row => (exactSubjects ? row.subject : owners.get(row.subject)) + ":" + row.when;
  for (const packet of facts.identityPackets ?? facts.packets) for (const { id } of packet.symbols) {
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
    if (exclusions.some(e => e.domain === domain && e.digest === packet.digest)) {
      assert(!rows.length, "Excluded domain in approved data");
      result.status = "excluded";
      coverage.gaps.push({ domain, symbolIds: packet.symbols.map(s => s.id) });
      continue;
    }
    let supported = [];
    try {
      if (rows.length !== 1) fail(rows.length ? "duplicate domain" : "missing response");
      const [row] = rows;
      if (row.digest !== packet.digest) fail("stale evidence packet");
      coverage.analyzed++;
      if (row.quarantine) throw new SemanticRejection(row.quarantine.code, row.quarantine);
      const observer = row === domains.at(-1) ? probe : undefined;
      const part = validateDomain(packet, row.candidate, names, observer);
      observer?.stage("domain.merge");
      const phrases = new Set(), recipeNames = new Set();
      for (const [i, c] of part.concepts.entries()) for (const [j, term] of c.terms.entries()) {
        const pointer = `/concepts/${i}/terms/${j}`;
        distinct(phrases, normalize(term), pointer, "merge");
        if (terms.has(normalize(term))) fail("duplicate or ambiguous intent", pointer, "merge");
      }
      for (const [i, recipe] of part.recipes.entries()) {
        const pointer = `/recipes/${i}/intent`;
        distinct(recipeNames, normalize(recipe.intent), pointer, "merge");
        if (intents.has(normalize(recipe.intent))) fail("duplicate recipe intent", pointer, "merge");
      }
      const decisions = new Map();
      for (const [i, rule] of part.grammar.entries()) {
        const key = decisionKey(rule);
        const prior = decisions.get(key) ?? actions.get(key);
        if (prior) fail(prior === rule.relation ? "duplicate rule" : "contradictory rule", "/rules/" + i, "merge");
        decisions.set(key, rule.relation);
      }
      for (const src of part.sources) {
        assert(!sources.has(src.id) || fingerprint(sources.get(src.id)) === fingerprint(src), "Conflicting SDK evidence identity");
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
      } else if (error instanceof ContentRejection) {
        rejected.push({ domain, reason: error.message, hard: error.hard });
      } else throw error;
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

// A merged domain can have many independent owners. Its display origin
// cannot authenticate all claims or represent every paid receipt.
function verifyReceiptReview(source, reviewed) {
  const { units, receipts, retainedSource, superseded } = source.claimReview;
  assert(Array.isArray(receipts) && receipts.length && receipts.length <= 1024, "Missing receipt review");
  const bindings = new Map(), required = new Set(), accepted = new Set();
  const domains = new Map(reviewed.map(r => [r.domain, r]));
  const retained = retainedSource?.receipts ?? [];
  assert(Array.isArray(retained) && retained.length <= 1024);
  const seen = new Set();
  for (const receipt of [...receipts, ...retained]) {
    exactKeys(receipt, "domain digest receiptSha256 origin");
    const { domain, digest, receiptSha256, origin } = receipt;
    checkOrigin(origin);
    assert(hex.test(receiptSha256) && !seen.has(receiptSha256), "Duplicate or invalid receipt");
    seen.add(receiptSha256);
    assert(domains.get(domain)?.digest === digest, "Unbound receipt");
  }
  for (const r of receipts) bindings.set(r.receiptSha256, r.domain);
  assert(receipts.some(r => fingerprint(r.origin) === fingerprint(source.approval.origin)), "Unknown approval run");
  for (const row of reviewed) {
    const contributors = receipts.filter(r => r.domain === row.domain);
    const prior = retained.filter(r => r.domain === row.domain);
    if (!contributors.length) {
      assert(row.candidate && retainedSource, "Missing receipt provenance");
      if (row.candidate.version === accumulatedProjection)
        assert(prior.some(r => fingerprint(r.origin) === fingerprint(row.origin)), "Missing retained receipt");
      continue;
    }
    assert(!prior.length, "Retained receipt for replaced domain");
    assert(contributors.some(r => fingerprint(r.origin) === fingerprint(row.origin) &&
      (row.candidate || row.receiptSha256 === r.receiptSha256)), "Unknown domain receipt");
    if (!row.candidate) continue;
    assert.equal(row.candidate.version, accumulatedProjection);
    const { concepts, rules, recipes } = row.candidate;
    for (const record of [...concepts, ...rules, ...recipes]) required.add(row.domain + ":" + record.id);
  }
  const inspected = new Set();
  for (const unit of units) {
    const domain = bindings.get(unit.receiptSha256);
    assert(domain, "Unit missing receipt");
    inspected.add(unit.receiptSha256);
    if (Object.hasOwn(unit, "projectedId")) {
      const id = domain + ":" + unit.projectedId;
      assert(unit.decision === "accept" && required.has(id), "Unknown approved projection");
      accepted.add(id);
    }
  }
  assert.equal(inspected.size, bindings.size, "Receipt without a unit decision");
  assert.deepEqual(accepted, required, "Incomplete receipt-backed unit review");
  if (superseded) {
    assert(Array.isArray(superseded) && superseded.length > 0 && superseded.length <= 3072);
    unique(superseded.map(s => s.kind + ":" + s.id));
    for (const row of superseded) {
      exactKeys(row, "id kind domain digest sha256 decision");
      const { id, kind, domain, digest, sha256, decision } = row;
      assert(["concepts", "rules", "recipes"].includes(kind) && id.startsWith(domain + ":"));
      assert(hex.test(sha256) && hex.test(digest) && domains.get(domain)?.digest === digest);
      assert(decision === "supersede", "Unreviewed knowledge removal");
    }
  }
}

export function seal(snapshot, origin, candidateSha256, decisionsSha256) {
  const snapshotSha256 = fingerprint({ snapshot, origin, candidateSha256, decisionsSha256 });
  return { ...snapshot, approval: { origin, candidateSha256, decisionsSha256, snapshotSha256 } };
}

export function verifySource(source) {
  if (source.status === "not_generated") return assert.deepEqual(source, emptySource);
  exactKeys(source, "schemaVersion status sourceSha256 contractSha256 domains decisions approval" +
    (source.exclusions ? " exclusions" : "") + (source.claimReview ? " claimReview" : "") +
    (source.exclusions || source.claimReview ? " reviewSha256" : ""));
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
  if (source.exclusions) {
    assert(Array.isArray(source.exclusions) && source.exclusions.length);
    for (const row of source.exclusions) {
      exactKeys(row, "domain digest receiptSha256 origin decision");
      checkOrigin(row.origin);
      assert(row.decision === "exclude" && hex.test(row.digest) && hex.test(row.receiptSha256));
    }
  }
  if (source.claimReview) {
    const { contract, units, derivation, retainedSource, superseded } = source.claimReview;
    const accumulated = contract === accumulationContract;
    exactKeys(source.claimReview, "contract units" + (derivation ? " derivation" : "") +
      (retainedSource ? " retainedSource" : "") + (accumulated ? " receipts" : "") +
      (accumulated && superseded ? " superseded" : ""));
    if (retainedSource) {
      exactKeys(retainedSource, "sourceSha256 reviewSha256" + (accumulated && retainedSource.receipts ? " receipts" : ""));
      assert(hex.test(retainedSource.sourceSha256) && hex.test(retainedSource.reviewSha256));
    }
    assert((contract === "claim-v1" || (accumulated && !derivation)) && Array.isArray(units));
    unique(units.map(u => u.id));
    for (const u of units) {
      exactKeys(u, "id unitSha256 decision" + (accumulated ? " receiptSha256" +
        (Object.hasOwn(u, "projectedId") ? " projectedId" : "") : ""));
      assert(hex.test(u.id) && hex.test(u.unitSha256) && ["accept", "exclude"].includes(u.decision));
    }
    if (derivation) {
      exactKeys(derivation, "kind compilerSha256 ledgerSha256 captureSha256 historicalCandidateSha256");
      const { kind, ...hashes } = derivation;
      assert(kind === "offline-requalification-v1" && Object.values(hashes).every(v => hex.test(v)));
    }
  }
  if (source.exclusions || source.claimReview)
    assert.equal(source.reviewSha256, fingerprint({ candidateSha256: approval.candidateSha256,
      decisions: source.decisions, ...(source.exclusions && { exclusions: source.exclusions }),
      ...(source.claimReview && { claimReview: source.claimReview }) }), "altered exclusion decisions");
  const reviewed = [...source.domains, ...(source.exclusions ?? [])];
  const projected = source.domains.filter(r => isProjection(r.candidate));
  if (projected.length) {
    assert(source.claimReview, "Missing unit review");
    const current = projected.filter(r => fingerprint(r.origin) === fingerprint(approval.origin));
    const minimum = current.reduce((n, { candidate: c }) =>
      n + c.concepts.length + c.rules.length + c.recipes.length + c.abstentions.length, 0);
    assert(source.claimReview.units.filter(u => u.decision === "accept").length >= minimum, "Incomplete unit review");
  }
  assert(reviewed.length <= 128);
  unique(reviewed.map(d => d.domain));
  if (source.claimReview?.contract === accumulationContract) verifyReceiptReview(source, reviewed);
  else {
    assert(!projected.some(r => r.candidate.version === accumulatedProjection), "Missing receipt review");
    assert(reviewed.some(d => fingerprint(d.origin) === fingerprint(approval.origin)), "unknown origin");
  }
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
  const unchanged = source.domains.filter(d => facts.packets.some(p => d.domain === p.domain && d.digest === p.digest));
  const stable = unchanged.flatMap(d => d.candidate.rules);
  // Even when a recipe packet is unchanged, replacement of a referenced
  // rule invalidates its prior approval. Select both in the sealed plan.
  const reusable = unchanged.filter(d => !isProjection(d.candidate) ||
    d.candidate.recipes.every(r => r.steps.every(s => stable.some(rule => sameStep(rule, s)))));
  return facts.packets.filter(p => !reusable.some(d => d.domain === p.domain));
}

export function verifyDependencies(domains, data) {
  for (const { candidate } of domains) if (isProjection(candidate))
    for (const recipe of candidate.recipes) for (const step of recipe.steps)
      assert(data.grammar.some(r => sameStep(r, step)), "Unverified recipe dependency");
}

export function publishedData(source, facts) {
  verifySource(source);
  const absent = status => ({ status, snapshot: null, ...emptyData() });
  if (source.status === "not_generated") return absent("not_generated");
  if (source.sourceSha256 !== facts.sourceSha256 || source.contractSha256 !== facts.contractSha256)
    return absent("stale");
  // Keep the full inventory for canonical name resolution. Only explicitly
  // excluded, unchanged packet identities may be absent from the graph.
  const exclusions = source.exclusions ?? [];
  assert(exclusions.every(e => facts.packets.some(p => p.domain === e.domain && p.digest === e.digest)));
  const { rejected, data } = mergeDomains(facts, source.domains, exclusions);
  assert(!rejected.length && data.concepts.length, "incomplete or invalid approved snapshot");
  verifyDependencies(source.domains, data);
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
