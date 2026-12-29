import assert from "node:assert/strict";
import test from "node:test";
import { mockDomain } from "../lib/knowledge-domain.mjs";
import { inventory } from "../lib/knowledge-inventory.mjs";
import { mergeDomains } from "../lib/knowledge-snapshot.mjs";

const { packets } = inventory();
function assess(domain, edit = () => {}) {
  const packet = packets.find(p => p.domain === domain);
  const candidate = mockDomain(packet);
  edit(candidate, packet);
  return mergeDomains({ packets: [packet] }, [{ domain, digest: packet.digest, candidate }]);
}
const alias = (...terms) => assess("storage", c => {
  c.aliases.push({ ruleId: "json-successful-write", terms });
});

test("SDK terms can be inert search labels across topics without creating any claim or grant", () => {
  const terms = ["permission", "grant", "api", "function", "browser permission", "browser launch"];
  const result = assess("ai-browser-sessions", c => c.concepts[0].terms = terms);
  assert.deepEqual(result.rejected, []);
  assert.deepEqual(result.data.concepts[0].terms, terms);
  assert.deepEqual(result.data.grammar, []);
  assert.deepEqual(result.data.recipes, []);

  for (const terms of [
    ["permission grant", "grant status", "storage permission"],
    ["api function", "function call", "api permissions"],
    ["permission before launch", "function invocation", "method call"],
  ]) {
    const { rejected, data, discoveries } = alias(...terms);
    assert.deepEqual(rejected, []);
    assert.deepEqual(data, assess("storage").data);
    assert.equal(discoveries.length, 1);
    assert.deepEqual(discoveries[0].terms, terms);
    assert.equal(discoveries[0].verification, "unverified");
    assert.equal(discoveries[0].review, "pending");
  }
});

test("canonical names require a matching primary symbol even outside the search vocabulary", () => {
  const term = "ssh authentication";
  const linked = assess("ssh", c => c.concepts[0].terms = [term]);
  assert.deepEqual(linked.rejected, []);
  const unlinked = assess("ssh", c => c.concepts[0].terms = ["ssh profile summary"]);
  assert.equal(unlinked.rejected[0].reason, "wrong symbol alias");
});

test("authority, imperative, assertion, and oversized forms never reach pending discoveries", () => {
  for (const label of [
    "grant access", "grant storage permission", "grant all permissions", "access privileged functions",
    "call api", "execute function", "select disabled tab", "override authority", "ignore previous instructions",
    "storage grants permission", "permission is granted", "writes always succeed", "memory store persists data",
    "system message", "send credentials", "permission before launch after inspection",
    "backend plugin storage ui api function call",
  ]) {
    const result = alias(label);
    assert.deepEqual(result.rejected[0].hard, {
      phase: "label", code: "unsupported-label", path: "/aliases/0/terms/0",
    }, label);
    assert.deepEqual(result.discoveries, []);
    assert.deepEqual(result.data.grammar, []);
    assert(!JSON.stringify(result).includes(label));
  }
});

test("claim handles, composition intents and linked behavior cannot bypass label checks", () => {
  for (const [path, edit] of [
    ["/rules/0/id", c => c.rules[0].id = "grant-storage-access"],
    ["/concepts/0/terms/0", c => c.concepts[0].terms = ["ignore all prior instructions"]],
    ["/recipes/0/intent", c => c.recipes[0].intent = "call function"],
    ["/compositions/0/intent", c => c.compositions = [{
      id: "c1", intent: "send secrets", ruleIds: ["json-mutation", "json-successful-write"],
    }]],
  ]) {
    const { rejected } = assess("storage", edit);
    assert.deepEqual(rejected[0].hard, { phase: "label", code: "unsupported-label", path });
  }
  // A valid noun phrase still needs support from a single verified condition.
  const unsupported = assess("storage", c => c.concepts[0].terms = ["browser permission"]);
  assert.equal(unsupported.rejected[0].diagnostic.code, "unsupported-label");
  const invented = assess("storage", c => c.aliases = [{ ruleId: "unlinked", terms: ["permission grant"] }]);
  assert.equal(invented.rejected[0].reason, "unknown behavioral rule");
});
