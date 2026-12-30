// Shared by discovery and the stricter, independent replay of projected rows.
// Only exact SDK names and verified typed fields enter the installed index.
import { createHash } from "node:crypto";
import { compositions } from "./knowledge-quality.mjs";

export const projection = "projection-v1";
export const accumulatedProjection = "projection-v2";
export const accumulationContract = "claim-v2";
export const isProjection = candidate => [projection, accumulatedProjection].includes(candidate?.version);
export const handle = (kind, key) =>
  kind + createHash("sha256").update(JSON.stringify(key)).digest("hex").slice(0, 15);
export const normalize = term => term.toLowerCase().replace(/[^a-z0-9]/g, "");
const words = name => name.replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
  .replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().match(/[a-z0-9]+/g) ?? [];
const nameOf = subject => subject.split(":").at(-1);

export function canonicalTerms(subject, rules, names, version = projection) {
  const name = nameOf(subject), key = normalize(name);
  const base = (subject.startsWith("sym:./ui:") ? "sdk ui " : "sdk root ") + key;
  const sameEntry = names.get(key)?.filter(id => id.split(":")[1] === subject.split(":")[1]);
  const qualified = base.length <= 60 && sameEntry?.length === 1 ? base :
    base.slice(0, 41) + " " + handle("s", subject);
  const terms = [qualified];
  const conditions = rules.map(r => r.when).filter(w => w !== "example").sort();
  // Keep the qualified identity and every typed condition ahead of an
  // optional shorthand when the six-key public index is full.
  if ((version === projection || conditions.length < 5) &&
      names.get(key)?.length === 1 && /^[a-z][a-z0-9]{2,59}$/.test(key)) terms.push(key);
  for (const when of conditions)
    terms.push(when.replaceAll("-", " "));
  return terms.slice(0, 6);
}

// A positive grammar of contiguous SDK name fragments plus nominal forms.
// No vocabulary mined from excerpts, model handles or arbitrary operations.
export function grounded(term, subjects, conditions = []) {
  const parts = term.split(" ");
  if (parts.length > 6 || new Set(parts).size !== parts.length) return false;
  if (conditions.some(w => w !== "example" && w.replaceAll("-", " ") === term)) return true;
  return subjects.some(subject => {
    const name = nameOf(subject);
    if (term === normalize(name)) return true;
    const tokens = words(name);
    if (["create", "mount", "run", "send", "get", "set", "use", "call", "grant", "open", "delete",
      "remove", "write", "read", "launch", "execute", "start", "stop", "validate", "register", "define",
      "apply", "load", "select", "install", "ignore", "allow", "enable", "disable", "invoke"].includes(parts[0]))
      return false;
    const phrase = term.replace(/ (overview|configuration|creation)$/, "");
    return (phrase.includes(" ") || phrase.length >= 4) && (" " + tokens.join(" ") + " ").includes(" " + phrase + " ");
  });
}

// Complete sequences only. A verified step cannot fill an omitted position.
const sequences = [
  ...Object.values(compositions),
  ["json-storage", "json-acquisition", "json-mutation", "json-successful-write"],
  ["sdk-construction", "plugin-initialization"],
];
export function workflow(steps) {
  const sequence = sequences.find(seq => seq.length === steps.length && seq.every((w, i) => w === steps[i].when));
  if (!sequence || !steps.every(s => s.scope === steps[0].scope)) return;
  const intent = sequence.map(w => w.replaceAll("-", " ")).join(" ");
  return { id: handle("p", sequence), intent: intent.length <= 80 ? intent : sequence[1].replaceAll("-", " ") };
}
export function sameStep(rule, step) {
  return ["subject", "scope", "receiver", "action", "when", "outcome"].every(k => rule[k] === step[k]) &&
    rule.relation !== "avoid" && JSON.stringify([...rule.evidence].sort()) === JSON.stringify([...step.evidence].sort());
}
