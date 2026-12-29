// Search keys have a small nominal grammar. A head can end a phrase without
// being a modifier. Thus "permission grant" is a topic while "grant access"
// has no parse. No rule, permission, or outcome is inferred from a label.
const topics = new Set((
  "action ai api assistant availability backend browser capability clipboard component configuration " +
  "controller desktop diagnostic dialog disk dom engine error event frontend function functions handler host " +
  "instance json lifecycle memory message method network operation permission permissions plugin " +
  "registry resource scope sdk security session shared ssh state storage tab terminal type ui value workflow"
).split(" "));
const modifiers = new Set("default disabled failed mounted named pending privileged scoped successful synchronous typed".split(" "));
const heads = new Set((
  "access acknowledgement acquisition barrier binding bindings call calls capabilities check checks cleanup construction " +
  "example failure flush grant grants initialization inspection invocation launch mutation options overview " +
  "preflight process registration request response result retry selection shutdown snapshot status store teardown test usage view write writes"
).split(" "));
const compounds = ["access control", "access check", "access grant", "grant check", "grant status", "grant scope",
  "process scope", "process session", "view teardown", "write acknowledgement"];
const maxWords = 6;

export const labelInstructions = [
  "Use lowercase noun phrases of at most " + maxWords + " distinct words as inert search keys.",
  "Use a topic alone or any topic/modifier sequence ending in a topic, head or compound.",
  "Topics include " + [...topics].join(" ") + ".",
  "The modifiers are " + [...modifiers].join(" ") + ".",
  "The heads are " + [...heads].join(" ") + ".",
  "The compounds are " + compounds.join(", ") + ".",
  "For discovery only, two such phrases can be joined by before or after.",
  "For nonbehavioral concepts you can also use a linked export name in lowercase without separators, a linked PascalCase name split into words, or overview followed by the domain with spaces.",
  "Examples include browser permission, permission grant, api function and pending disk writes. Never give directions or assert behavior in a label.",
].join(" ");

function nominal(words) {
  if (!words.length) return false;
  const head = words.at(-1);
  const compound = compounds.includes(words.slice(-2).join(" "));
  return (compound || topics.has(head) || heads.has(head)) &&
    words.slice(0, compound ? -2 : -1).every(w => topics.has(w) || modifiers.has(w));
}

export function searchLabel(text, packet, group) {
  const words = text.split(" ");
  if (words.length > maxWords || new Set(words).size !== words.length) return false;
  if (nominal(words)) return true;
  if (group === "recipes") return false;
  if (group !== "concepts") {
    const split = words.findIndex(w => w === "before" || w === "after");
    return split > 0 && nominal(words.slice(0, split)) && nominal(words.slice(split + 1));
  }
  // Match trusted identities as a whole. Never harvest arbitrary words from
  // evidence excerpts, free-form ids, operations or other provider output.
  return text === "overview " + packet.domain.replaceAll("-", " ") || packet.symbols.some(s => {
    const name = s.id.split(":").at(-1);
    if (name.toLowerCase().replace(/[^a-z0-9]/g, "") === text) return true;
    return /^[A-Z]/.test(name) && name.replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2").replaceAll("_", " ").toLowerCase() === text;
  });
}

// Local references are handles. Keep opaque names short and require compound
// names to denote a topic, a packet question, or an observed operation.
export function claimHandle(id, packet, conditions) {
  if (/^[a-z][a-z0-9]{0,15}$/.test(id) || conditions.includes(id)) return true;
  const words = id.split("-");
  if (words.length > maxWords) return false;
  if (nominal(words) || (words.at(-1) === "example" && nominal(words.slice(0, -1)))) return true;
  return words.length === 2 && ["before", "after"].includes(words[0]) &&
    packet.sequences?.some(s => s.operations.some(op => op.toLowerCase() === words[1]));
}
