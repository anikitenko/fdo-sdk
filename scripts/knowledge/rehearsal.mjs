// Synthetic fixture for isolated compiler and packing tests. A checked-in
// snapshot cannot use this model marker. No promotion or provider imports.
import { inventory } from "../lib/knowledge-inventory.mjs";
import { mockDomain } from "../lib/knowledge-domain.mjs";
import { fingerprint, seal, mergeDomains } from "../lib/knowledge-snapshot.mjs";

import { decisionHash, decisionsFor } from "../lib/knowledge-quality.mjs";

export function rehearsalSource(root) {
  const { packets, sourceSha256, contractSha256 } = inventory(root);
  const origin = { model: "offline-rehearsal", revision: "0".repeat(40), runId: "1", planSha256: fingerprint("mock") };
  const domains = packets.map(p => ({ domain: p.domain, digest: p.digest, origin, candidate: mockDomain(p) }));
  const snapshot = { schemaVersion: "1.0.0", status: "approved", sourceSha256, contractSha256, domains };
  const digest = fingerprint("mock-candidate");
  const { data, rejected } = mergeDomains({ packets }, domains);
  if (rejected.length) throw Error(JSON.stringify(rejected));
  snapshot.decisions = decisionsFor(data, "accept");
  return seal(snapshot, origin, digest, decisionHash(data, digest));
}
