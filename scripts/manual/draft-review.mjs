// Independent offline validation. A successful check can produce only a
// plain-text review and provenance. This module has no patch or Git writer.
import assert from "node:assert/strict";
import { Ajv2020 } from "ajv/dist/2020.js";
import { sha256Buffer } from "../lib/authoring-api-lib.mjs";
import { draftKind, draftSchema, isDraft } from "./draft-schema.mjs";
import { endpoint, envelope, hash, prepare } from "./proposal-contract.mjs";
import { publicContext } from "./proposal-review.mjs";

const normalize = text => text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
function distinct(values) {
  assert.equal(new Set(values).size, values.length, "Duplicate identity or explanation");
}

function checkClaim(packet, suggestion) {
  const { title, claim, applicability, citations, symbolIds, limitation, rationale, behaviorTest } = suggestion;
  distinct(symbolIds);
  distinct(citations.map(c => c.evidenceId));
  distinct([title, claim, applicability, limitation, rationale, behaviorTest, ...citations.map(c => c.support)].map(normalize));
  for (const id of packet.requiredEvidenceIds) assert(citations.some(c => c.evidenceId === id), "Missing required evidence");
  const { concept, rules } = packet.current;
  const existing = [concept.id, ...concept.aliases, ...concept.phrases, ...rules.flatMap(r => [r.id, r.text])].map(normalize);
  for (const field of [claim, title]) assert(!existing.includes(normalize(field)), "Already covered");
  distinct(claim.split(/[.!?]+/).map(normalize).filter(Boolean));

  // Conservative topic-specific rejection checks. Passing them cannot prove
  // entailment, novelty, correct attribution or even that a test is sufficient.
  const assertion = normalize([title, claim, applicability, rationale, ...citations.map(c => c.support)].join(" "));
  if (packet.topic === "frontend-lifecycle") {
    assert(/\b(listener|listeners|timers?|timeout|cleanup|disposal|teardown)\b/.test(normalize(claim)));
    assert(!/\b(host|hosts|awaits?|awaited|waiting|waits?|guarantees?|all views|every remount|always|universal)\b/.test(assertion),
      "Out of scope for the legacy helper");
    assert(!/\b(never|does not|cannot|fails to) (clear|remove|replace|cancel|detach)s?\b/.test(normalize(claim)));
    assert(!/\b(keeps?|leaves?|retains?) (both |all |two )?(owned )?(listeners?|timers?) (active|running|attached)\b/.test(assertion));
  } else {
    assert(/\b(flush|barriers?|snapshots?|writes?)\b/.test(normalize(claim)));
    assert(!/\b(always succeeds|always resolves|cannot fail|never rejects|never reject|never fails|crash proof|guarantees? durability|set alone|every mutation reaches disk|memory store persists)\b/.test(assertion));
    assert(!/\b(later|subsequent)\b.*\b(reverses|overrides|invalidates|rescinds|changes)\b.*\b(previous|earlier|first|completed|settled)\b/.test(assertion));
  }
}

function render(packet, suggestion, provenance) {
  const lines = [
    "SDK knowledge discovery | " + provenance.status,
    "Human evidence review required. No change is approved or eligible for promotion.",
    packet.topic + " | " + packet.scope + " | SDK " + packet.sdk.version,
    "Revision " + packet.revision, "Proposal SHA-256 " + provenance.proposalDigest,
    "", "Evidence limits", ...packet.limitations.map(item => "- " + item),
  ];
  if (suggestion.kind === "no-suggestion") {
    lines.push("", "Abstention", suggestion.reason);
  } else {
    lines.push("", suggestion.kind + " | " + suggestion.title, suggestion.claim,
      "Applies to", suggestion.applicability, "Why it matters", suggestion.rationale,
      "What remains unproven", suggestion.limitation, "Proposed independent test (not run)", suggestion.behaviorTest,
      "", "Existing guidance to compare", ...packet.current.rules.map(r => r.id + " | " + r.text),
      "", "Verified test scope", packet.test.title + " (passed)", "Example " + packet.example.id + " (typechecked only)");
    for (const record of [...packet.symbols, ...packet.evidence]) {
      const citation = suggestion.citations.find(c => c.evidenceId === record.id);
      const label = citation ? "Cited" : suggestion.symbolIds.includes(record.id) ? "Symbol" : "Context";
      lines.push("", label + " | " + record.id, record.file + "#" + record.selector,
        "File SHA-256 " + record.sha256, "Excerpt SHA-256 " + record.snippetSha256);
      if (citation) lines.push("Model explanation", citation.support);
      lines.push(record.snippet);
    }
  }
  return lines.join("\n") + "\n";
}

// Only the CLI entry point below creates the validation request. It never
// trusts the provider job's copy of the packet or the schema.
export function validateDraft(request, proposal) {
  assert(request.profile.kind === draftKind);
  const { profile, body } = request;
  assert.equal(request.digest, hash({ endpoint, profile, body }), "Stale draft request");
  const packet = JSON.parse(body.input);
  assert(packet.topic === profile.topic && packet.version === draftKind && packet.revision === request.revision);
  const records = [...packet.symbols, ...packet.evidence];
  distinct(records.map(r => r.id));
  for (const record of records) assert.equal(sha256Buffer(record.snippet), record.snippetSha256);
  const schema = draftSchema(packet);
  const validate = new Ajv2020({ strict: true }).compile(schema);
  assert(validate(proposal.candidate), "Invalid draft schema");
  assert.deepEqual(proposal, envelope(request, proposal.candidate, proposal.runId, proposal.usage));
  const { suggestion } = proposal.candidate;
  const abstained = suggestion.kind === "no-suggestion";
  if (!abstained) checkClaim(packet, suggestion);
  const provenance = {
    version: draftKind, status: abstained ? "no-suggestion" : "unverified-needs-human-review",
    revision: packet.revision, sdk: packet.sdk, topic: packet.topic, scope: packet.scope,
    model: request.profile.model, runId: proposal.runId, inputDigest: request.digest,
    proposalDigest: hash(proposal), packetSha256: sha256Buffer(request.body.input),
    evidence: records.map(({ snippet, ...identity }) => identity),
  };
  const text = render(packet, suggestion, provenance);
  assert(Buffer.byteLength(text) <= request.profile.limits.reviewBytes);
  return { text, provenance: { ...provenance, reviewSha256: sha256Buffer(text) } };
}

export function reviewDraft(env, proposal) {
  assert(isDraft(env));
  const request = prepare(publicContext(env), env);
  assert(request.revision === env.REVIEWED_REVISION && request.digest === env.INPUT_DIGEST);
  return validateDraft(request, proposal);
}
