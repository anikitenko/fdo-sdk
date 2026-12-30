// Behavioral questions for which the SDK has specific executable witnesses.
// Keys describe a receiver, operation and precondition. They are not knowledge
// records. No question, answer or recipe is inserted into a model response.
// A test entry is a review anchor, not a claim that the test ran or that its
// assertions prove arbitrary statements about this API.
import { implementations, witnessHashes } from "./knowledge-witnesses.mjs";

const registry = "sym:.:PluginRegistry";
const store = "sym:.:StoreWithLifecycle";
const plugin = "sym:.:FDO_SDK";
const tabs = "sym:./ui:mountTabs";
const questions = [];
function define(subject, scope, receiver, action, when, outcome, roles, relation = "invariant") {
  questions.push({ subject, scope, receiver, action, when, outcome, roles: roles.split(" "), relation });
}

define(registry, "backend", "static", "registerPlugin", "sdk-construction", "registers-instance",
  "constructor register-plugin register-test");
define(registry, "backend", "static", "callInit", "plugin-initialization", "synchronous-required",
  "call-init sync-init register-test async-init-test");
define(registry, "backend", "static", "callInit", "thenable-init-result", "throws",
  "call-init sync-init async-init-test", "avoid");
define(plugin, "backend", "instance", "trackResource", "acquire-resource", "registers-cleanup",
  "track-resource cleanup-test");
define(plugin, "backend", "instance", "dispose", "shutdown", "runs-cleanup",
  "dispose cleanup-test");
define(registry, "backend", "static", "useStore", "json-storage", "requires-storage-and-storage.json",
  "use-store storage-prefix storage-grants storage-base-test storage-leaf-test storage-success-test");
define(registry, "backend", "static", "useStore", "json-acquisition", "requires-configured-root",
  "use-store storage-root configure-storage storage-root-test storage-success-test");
define(store, "backend", "instance", "flush", "default-memory-store", "nonpersistent",
  "memory-store memory-test", "avoid");
define(store, "backend", "instance", "set", "json-mutation", "queues-snapshot",
  "json-set json-save json-overlap-test");
define(store, "backend", "instance", "flush", "json-successful-write", "resolves-after-write",
  "json-flush json-write json-overlap-test");
define(store, "backend", "instance", "flush", "json-failed-write-before-later-success", "rejects",
  "json-flush json-write json-failure-test");
define(store, "backend", "instance", "set", "json-retry-same-value-after-failed-flush", "queues-new-write",
  "json-set json-save json-flush json-retry-test");
define("sym:.:UIMessageResponse", "backend", "payload", "UI_MESSAGE", "named-handler", "dispatches-content-and-replies",
  "message-dispatch message-test");
define("sym:.:defineRenderOnLoadActions", "frontend", "generated-listeners", "pagehide", "mounted-bindings", "detaches-listeners",
  "define-actions pagehide define-pagehide-test");
define(tabs, "frontend", "controller", "select", "disabled-tab", "throws",
  "tabs-controller disabled-tabs-test", "avoid");
define("sym:./ui:mountDialog", "frontend", "controller", "destroy", "view-teardown", "removes-listeners",
  "dialog-controller dialog-destroy-test");

// Declarations, use of a returned controller and use of a typed instance
// remain separate. An example can illustrate a composition anywhere in the
// SDK, but it can never establish an outcome or satisfy an essential gate.
export const illustration = { scope: "example", receiver: "reference", action: "reference",
  when: "example", outcome: "illustrated", relation: "prefer" };
export const fields = Object.keys(illustration);
export const dimensions = Object.fromEntries(fields.map(k => [k, [...new Set([illustration, ...questions].map(q => q[k]))]]));

export function matchesWitness(e, role) {
  if (e.role !== role) return false;
  if (role.endsWith("-test")) return e.kind === "test" && Object.hasOwn(witnessHashes, role) &&
    witnessHashes[role] === e.sha256;
  // Implementation identity comes from the current declaration-aware
  // inventory. The model selects only the exact content-addressed IDs.
  return e.kind === "source" && e.path.startsWith("src/") && Object.hasOwn(implementations, role) &&
    (role === "json-save" || role === "json-write" || implementations[role] === e.sha256);
}

export function optionsFor(packet) {
  const available = [];
  for (const { roles, ...claim } of questions) {
    const subject = [...packet.symbols, ...packet.references ?? []].find(s => s.id === claim.subject);
    if (!subject || subject.deprecated) continue;
    if (subject.importKind === "type-only" && !["payload", "instance"].includes(claim.receiver)) continue;
    if (subject.environment !== "shared" && claim.scope !== subject.environment) continue;
    const spans = roles.map(role => packet.evidence.filter(e => matchesWitness(e, role)));
    if (!spans.every(s => s.length === 1)) continue;
    // The packet may contain a transitive witness, e.g. code for the
    // underlying serializer. Only the exact chain above may link that span.
    const evidence = spans.flat();
    if (!evidence.some(e => e.kind === "source" && e.symbolIds.includes(subject.id))) continue;
    available.push({ ...claim, evidence: evidence.map(e => e.id).sort() });
  }
  return available;
}

export function checkClaim(claim, packet, recipe, reject, fail) {
  const { subject, evidence } = claim;
  if (claim.when === illustration.when) {
    for (const k of fields) {
      if (k === "relation" && recipe) continue;
      if (claim[k] === illustration[k]) continue;
      if (k !== "outcome") fail("invalid example " + k, k);
      reject("example cannot assert an outcome", "unsupported-example", k);
    }
    if (evidence.length !== 1 || !packet.evidence.some(e => e.kind === "example" &&
      e.id === evidence[0] && e.symbolIds.includes(subject))) fail("unrelated example", "evidence");
    return;
  }
  const expected = optionsFor(packet).find(q => q.when === claim.when && q.subject === subject);
  if (!expected) return fail("missing scoped implementation or executable witness", "when");
  for (const k of fields) {
    if ((k === "relation" && recipe) || claim[k] === expected[k]) continue;
    const reason = "contradictory " + k + " for " + expected.when;
    // Wrong scope or operation identity remains a hard boundary.
    if (k !== "outcome" && k !== "relation") fail(reason, k, "contradictory-" + k);
    reject(reason, "contradictory-field", k, expected[k]);
  }
  if (JSON.stringify([...evidence].sort()) !== JSON.stringify(expected.evidence))
    fail("wrong evidence for " + expected.when, "evidence", "wrong-behavior-evidence");
  if (recipe && expected.relation === "avoid") reject("contradictory prohibited recipe step", "prohibited-step", "when");
}

export function typedQuestion(row) {
  return questions.find(q => q.subject === row.subject && fields.every(k =>
    k === "relation" && !Object.hasOwn(row, k) ? q.relation !== "avoid" : q[k] === row[k]));
}
