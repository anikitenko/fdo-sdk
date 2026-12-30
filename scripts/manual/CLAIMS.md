# Claim acceptance contract

## Current hosted protocol

[Recovery and operating instructions](RECOVERY.md) describe the one historical bridge. New collections seal `claim-v2` in a `factory-v6` plan. The model still returns bounded domain-v3 discoveries. The internal projection is `projection-v2`. The package still exports v2.

1. Rebuild the whole plan from SDK inputs and the last approved source. Revalidate every selected receipt and its per-slot charges. A restart reuses only a completed prefix with the original owning run and request. A repair appends a separately approved generation. Each receipt identity binds the original plan origin and normalized row. Each occurrence binds contract, packet, receipt, local path and input hash. Provider handles have meaning only inside their own receipt.
2. Re-evaluate the complete set against the current inventory. Check declarations and each common citation independently. Collapse primary proofs by exact qualified subject. An abstention cannot retract a different receipt. For bounded public links preserve previously witnessed targets before considering new ones in canonical order. Keep alternative proofs in the review units.
3. Compare verified rules by exact subject and condition, then by all typed semantic fields. One primary proof publishes each meaning. Independently valid duplicates point to that proof. Unsupported claims cannot displace a proof. Mutually incompatible verified meanings fail closed. Verify each ordered recipe using only its cited primary and common links, with every step backed by a surviving rule. Other receipts can supply that rule. A partial recipe cannot combine with other partial recipes to establish a sequence.
4. Replay the resulting projection under the ordinary snapshot validator. A repair is rejected on loss of any old record, source, verified link, rule, recipe, step or essential coverage. At most four ancestry links, 1,024 receipts, a 5 MiB checkpoint and a 16 MiB candidate are accepted. Bounds fail closed. Start each incremental update from reviewed source and its receipt references. Recompute changed packets and their affected dependency closure. Stale evidence invalidates its approvals. An independent refresh on unchanged evidence requires specific supersession decisions for removed or replaced records.
5. Review every disposition and exclusion. The reviewed snapshot binds the current receipts, retained source and proof decisions. Only independently approved source enters ordinary offline compilation. Proposal, recovery and debug artifacts have no direct publication authority.

## Invariants

1. The provider receipt proves transport and metering only. A sealed slot owns its run, request, packet, response-text hash and usage. Invalid transport, authority, slot identity, unexpected validator exceptions and stale SDK evidence fail closed. The v4 replay and its first diagnostic stay historical.
2. Only bounded, canonical, closed-schema discovery is decomposable. A domain supplies a namespace and provenance. Local handles are opaque references. Identity collisions invalidate references, never select a winner. The public authoring API supplies the exact export, entrypoint, import kind and environment.
3. Project each proposed primary separately onto its explicitly cited, unique, current declaration. Collapse identical proofs of the same symbol. A shared group alone confers no relationship. A related target needs a cited non-declaration span naming both endpoints. The only edge meaning is co-occurrence in that span. Never fill citations from uncited inventory.
4. Search labels are independent inert metadata. Derive published keys from exact, entrypoint-qualified SDK identities and typed conditions. Admit proposed terminology for inspection only through bounded forms grounded in those identities. Withhold unsafe prose, handles and rejected values. Preserve hashes, paths and structured reasons.
5. Evaluate typed questions with the existing exact implementation and test witnesses. Resolve competing verified identities across the entire set before accepting dependencies. A matching example proves only illustration. A recipe needs every step, verified rule support, scope, order, complete workflow and an explicit link from its primary to every other subject. Aliases and compositions require surviving rule identities. Observations require independently cited, matching SDK test sequences. Suggestions confer no authority.
6. The projection must replay through the ordinary snapshot validator. Review binds the entire candidate, every projected claim and every disposition, including exclusions. Approval requires complete essential coverage and passing current executable witnesses. Requalification additionally requires independent historical provenance. No debug file, mock, local pilot, diagnostic or requalification by itself grants approval, alters historical receipts or authorizes a release.

## Investigation at 8c0ad4e7

Keyless v4 replay of run 52604458478 reproduced 59 quarantines. The first failures were 55 unsupported labels, two missing common citations, one unrelated example and one contradictory abstention. Of 584 proposed search keys, 320 failed the nominal grammar. Of 342 proposed related targets, 89 had a cited common span. Another 37 had one somewhere in the packet, which is insufficient. Of 425 primary occurrences in 183 groups, 414 met the preliminary exact declaration and nondeprecation test. There were 42 overlaps with abstentions. Before graph checks, checkClaim matched only 16 typed rules and four illustrations out of 208 rules. Therefore changing the label grammar alone cannot recover the guide.

## Historical claim-v1 collection and review

The earlier full and incremental runs set `CLAIM_CONTRACT=claim-v1` to seal a `factory-v5` plan. The original v4 path stays available for exact replay. The closed `domain-v3` provider schema and installed v2 export remain unchanged. Transport rejections still stop collection. Invalid wire shapes, withheld text and over-limit normalized discoveries stay quarantined. Each schema-valid slot binds the original text digest and its normalized selection. Handles become opaque references with identical equality classes. Only grounded name fragments, typed topics and packet-sequence operations survive text filtering. Other strings become inert digest tokens. No subsequent prompt includes a previous answer.

The compiler records an input hash, receipt, path, evidence and disposition for every unit. Inspect `report.units` alongside the sorted graph in `report.preview`. Unit occurrence IDs bind the slot and source path. Projected IDs depend on the canonical symbol, condition or workflow. Group membership never creates an edge. A cited span mentioning multiple verified primaries may yield several endpoint pairs. At most four targets and eight citations fit one installed concept. Canonical target and evidence order select a bounded subset. Excess supported pairs remain review-only. Identical primary proofs collapse to one public identity. Duplicate viable behavioral claims for the same declaration and condition are excluded together. A contradicted proposal cannot displace an independently verified rule.

The internal `projection-v1` has one primary per concept. It can only be produced after closed-schema discovery. Snapshot replay recomputes search keys, typed claims, exact recipe dependencies and ordered sequences. The provenance of incremental rows is preserved through their origin and prior source and review digests. Run the [ordinary approval procedure](README.md#separate-candidate-approval-and-pr) for a hosted candidate. Any disagreement with a required decision blocks the source proposal.

## Keyless audit of run 52604458478

Use a trusted Node 24 SDK build with the recorded 1.16.1 evidence. Keep all captures and new output in private directories outside the checkout. The following commands need no network or provider environment.

```sh
umask 077
traces="$HOME/factory-private/decoded-live-52604458478"
out="$(mktemp -d)/audit"
node scripts/manual/factory-debug.mjs replay "$traces"
node scripts/manual/requalify.mjs derive "$traces" "$out"
digest=$(shasum -a 256 "$out/candidate.json" | cut -d' ' -f1)
node scripts/manual/requalify.mjs verify "$traces" "$out" "$digest"
```

The first command reproduces the original dispositions. The other commands verify the pinned, ordered capture, rebuild every request and original reservation, replay provider bytes, meter every receipt, reconstruct the ledger and check its raw SHA-256. They also check current package and SDK identities, run the cited tests, seal the compiler and repeat the full derivation on verification. The independent pins live in [trace-auth.mjs](trace-auth.mjs). The decoded capture pin freezes this local copy. It carries no hosted authentication. The original encrypted ZIP digest supplied for the investigation was `d257aaa6d69f4da8a0ea2a3c26f13416ef8c787208434229b919c1e44dea74f1`. Verify the original archive separately when available. A directory of extracted files cannot establish the ZIP byte digest.

The compact candidate is its own canonical digest input. Its `historical.identities` preserve receipt, trace, original response-text, packet and request hashes. The evidence catalog omits excerpts. `census.json` contains per-domain outcomes, causal unit IDs and the exact missing questions and evidence. `pending.json` is a separate decision template. Compare the printed digest with an independently recorded value before review. Repeated runs on unchanged inputs and compiler must agree byte for byte.

Debug v1 omits the public recipient fingerprint. Without an independently recorded preflight `debugRecipient`, the historical plan and candidate cannot be fully authenticated. The audit lists both blockers and leaves the historical candidate hash null. The reconstructed ledger alone cannot authorize a source. If the original public fingerprint is available, set `DEBUG_RECIPIENT_SHA256` to that 64-hex value and derive into a new directory. This additionally requires exact original plan and candidate hashes. No private decryption key is needed or accepted.

## Derived source proposal

A maintainer must independently check the original successful live workflow record, current SDK and compiler, complete essential coverage, every evidence link and every exclusion. A failed or unverifiable run is ineligible. Offline tooling cannot attest GitHub success. Save a separate reviewed copy of the pending decisions. Use `accept` for each approved graph record and verified unit, and `exclude` for rejected and review-only units and withheld domains. Any pending, rejected approval, extra, missing or changed row blocks preparation. Keep compact JSON or the exact two-space format with a final newline.

After that review, supply a separate approval file with only `candidateSha256`, `decisionsSha256` (SHA-256 of compact JSON serialization of the reviewed file) and `successfulHostedRun`. That object must contain all fields of the independently verified `origin` plus repository `anikitenko/fdo-sdk`, workflow `.github/workflows/knowledge-propose.yml`, event `workflow_dispatch`, branch `main`, numeric attempt 1, action `live`, status `completed` and conclusion `success`. This is an explicit human attestation. Never synthesize it from the candidate. Only after these checks use the following command.

```sh
node scripts/manual/requalify.mjs prepare "$traces" "$out" "$digest" "$reviewed" "$approval"
```

Preparation replays all inputs, checks exact decisions, runs the executable gate and compiles the proposed source. It writes only a fresh private `reviewed-source.json`. A separate ordinary source PR may propose those exact bytes as `scripts/knowledge/generated.json`, with evidence of the independent review, candidate and source hashes and the same protected branch, CI, package, release and evaluation checks. The hosted promotion action accepts only original hosted artifacts. Never put traces, raw replies, pilot reports or pending decisions into that PR. A local pilot can never fill a derived candidate's coverage gaps.

## Single-request local qualification

Only after a separate explicit authorization, verify the exact `gpt-6-luna` ID, Responses compatibility, Standard pricing and cache treatment. Use one current domain and a fresh private output directory. Enter the five prices in integer picoUSD per token, in input, cached input, 30-minute cache write, 12-hour cache write and output order. One dollar per million tokens equals 1,000,000 picoUSD per token. If any applicable rate or cap cannot be verified, stop before dispatch. The planner reserves every input token at the highest rounded-up input rate. Its finite limits are one POST, no retries, 45 seconds, a 15-minute admission window, request bytes plus 8,192 input tokens (at most 65,536), 4,096 output tokens, 65,536 response bytes, 24,576 text bytes and a USD 1 maximum reservation.

```sh
umask 077
set +x
node scripts/manual/local-qualification.mjs plan "$new_directory" "$domain" "$five_rates"
# Inspect and retain the printed plan digest before one authorized dispatch.
/usr/bin/env -i "$(command -v node)" scripts/manual/local-qualification.mjs dispatch "$new_directory" "$plan_digest"
node scripts/manual/local-qualification.mjs replay "$new_directory" "$plan_digest" "$ledger_digest"
```

The isolated macOS dispatcher loads only the `fdo-sdk-openai-pilot` item for account `openai` after an exclusive reservation. No other process receives the credential. Preserve `attempt.json`, the private debug directory and ledger after any attempt, including failures. Never retry an interrupted or ambiguous slot. A completed transport still needs separate keyless replay of the captured response, usage breakdown, evidence and checks. The local assessment is permanently nonpromotable. Treat estimates as client-side accounting until reconciled with provider billing.
