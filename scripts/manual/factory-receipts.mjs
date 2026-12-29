// Dependency-free collection boundary. Only the trusted request supplies a
// slot identity. The model supplies neither a disposition nor a diagnostic.
import assert from "node:assert/strict";
import { checkDomainShape, DomainShapeError } from "../lib/knowledge-domain.mjs";
import { mergeDomains } from "../lib/knowledge-snapshot.mjs";
import { hash, meter } from "./proposal-contract.mjs";

const codes = {
  schema: "invalid-candidate-json invalid-domain-shape",
  authority: "withheld-content",
  label: "unsupported-label",
  graph: "silent-empty-response duplicate-reference-or-id unresolved-subject-or-concept deprecated-subject wrong-symbol-alias unresolved-rule-concept unresolved-recipe-concept unknown-behavioral-rule",
  evidence: "duplicate-reference-or-id unrelated-evidence missing-exact-declaration relationship-lacks-common-evidence missing-observation-evidence unrelated-example wrong-behavior-evidence",
  behavior: "invalid-observation-scope invalid-composition-scope invalid-example-relation invalid-example-scope invalid-example-receiver invalid-example-action missing-scoped-implementation-or-executable-witness contradictory-scope contradictory-receiver contradictory-action",
  merge: "duplicate-reference-or-id duplicate-or-ambiguous-intent duplicate-recipe-intent duplicate-rule contradictory-rule",
  semantic: "unsupported-label contradictory-order contradictory-abstention unsupported-observation contradictory-field unsupported-example prohibited-step",
};
const fields = new Set(("version domain concepts rules recipes aliases observations compositions abstentions " +
  "id conceptId ruleId ruleIds terms symbolIds relatedSymbolIds evidence relation subject scope receiver action " +
  "when outcome intent steps operations reason").split(" "));

function diagnostic({ phase = "semantic", code, path }) {
  assert(Object.hasOwn(codes, phase) && codes[phase].split(" ").includes(code), "Unknown rejection code");
  assert(typeof path === "string" && (path === "" || (path.startsWith("/") && path.length <= 100 &&
    path.slice(1).split("/").every(k => fields.has(k) || /^\d{1,3}$/.test(k)))));
  return { phase, code, path };
}

// The previous accepted rows take precedence over a repair that conflicts
// with them. All requests are still built exclusively from SDK packets.
export function contextFor(inputs, prior = []) {
  const retained = [...(inputs.retained?.domains ?? []), ...prior.filter(r => !r.quarantine)];
  const packets = [...(inputs.retained?.packets ?? []), ...inputs.packets];
  const first = new Set(retained.map(r => r.domain));
  return { packets: [...packets.filter(p => first.has(p.domain)), ...packets.filter(p => !first.has(p.domain))], retained };
}

function checkRows(context, rows, probe) {
  const selected = [...context.retained, ...rows];
  const names = new Set(selected.map(r => r.domain));
  assert(names.size === selected.length);
  const { rejected } = mergeDomains(context, selected, [], probe);
  return rejected.filter(r => names.has(r.domain));
}

export function collectReceipt(context, request, result, previous, probe) {
  const { domain, digest, body } = request;
  const { text, usage, estimatedMicroUsd } = result;
  const receipt = { domain, digest, usage, estimatedMicroUsd };
  let candidate;
  const reject = (error, expected) => {
    const quarantine = diagnostic(error);
    if (probe) {
      const actual = error.path ? error.path.slice(1).split("/").reduce((row, key) => row?.[key], candidate) : text;
      const constraint = error.code === "unsupported-label" ? "match " + expected.replace(/^outside |^invalid /, "") : expected;
      probe.fail(error.code, error.path, error.expected ?? constraint ?? error.code, error.actual ?? actual);
      probe.stage("quarantine." + quarantine.phase);
    }
    return { ...receipt, quarantine, textSha256: result.withheld ? result.textSha256 : hash(text) };
  };
  if (result.withheld) return reject({ phase: "authority", code: "withheld-content", path: "" });
  const invalid = { phase: "schema", code: "invalid-candidate-json", path: "" };
  try { candidate = JSON.parse(text); }
  catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    probe?.fail("candidate.json", "", "JSON", text);
    return reject(invalid);
  }
  probe?.stage("candidate.json");
  if (typeof candidate?.domain === "string") {
    if (candidate.domain !== domain) probe?.fail("candidate.domain", "/domain", domain, candidate.domain);
    assert(candidate.domain === domain, "Mismatched packet identity");
  }
  probe?.stage("candidate.identity");
  // Check before serializing so even a deeply nested malformed value is
  // rejected at the first unexpected schema node without recursive traversal.
  try { checkDomainShape(body.text.format.schema, candidate); }
  catch (error) {
    if (!(error instanceof DomainShapeError)) throw error;
    return reject({ phase: "schema", code: "invalid-domain-shape", path: error.path }, error.expected);
  }
  probe?.stage("candidate.schema");
  // Closed schema strings contain no escaped punctuation. Detect duplicate
  // keys and alternate encodings rather than accepting a last-key-wins parse.
  if (JSON.stringify(candidate) !== text.replace(/"[^"]*"|\s+/g, s => s.startsWith('"') ? s : "")) {
    probe?.fail("candidate.canonical", "", JSON.stringify(candidate), text);
    return reject(invalid);
  }
  probe?.stage("candidate.canonical");
  const row = { ...receipt, candidate };
  const failures = checkRows(context, [...previous.filter(r => !r.quarantine), row], probe);
  if (!failures.length) {
    probe?.stage("candidate.domain-and-merge");
    return row;
  }
  assert(failures.length === 1 && failures[0].domain === domain, "Previously verified content changed");
  return reject(failures[0].diagnostic ?? failures[0].hard, failures[0].reason);
}

export function receiptEntry(row) {
  return row.quarantine
    ? { status: "quarantined", textSha256: row.textSha256, quarantine: row.quarantine }
    : { status: row.candidate.concepts.length ? "received" : "abstained", candidateSha256: hash(row.candidate) };
}

// Withheld bytes cannot be reinterpreted, recovered or promoted. Audit their
// digest, closed metadata, immutable artifact binding and metering instead.
export function verifyReceipts(context, responses, plan, profileAt) {
  assert(Array.isArray(responses) && responses.length <= plan.packets.length);
  for (const [i, row] of responses.entries()) {
    const { domain, digest } = plan.packets[i];
    const billed = plan.profile.mode === "live" ? meter(profileAt(plan, i), row.usage) : { usage: null, estimatedMicroUsd: 0 };
    const expected = { domain, digest, ...billed };
    if (row.quarantine) {
      assert.match(row.textSha256, /^[a-f0-9]{64}$/);
      assert.deepEqual(row, { ...expected, quarantine: diagnostic(row.quarantine), textSha256: row.textSha256 });
    } else {
      assert(Buffer.byteLength(JSON.stringify(row.candidate)) <= plan.profile.limits.candidateBytes);
      assert.deepEqual(row, { ...expected, candidate: row.candidate });
    }
  }
  assert(!checkRows(context, responses.filter(r => !r.quarantine)).length, "Invalid retained candidate");
}
