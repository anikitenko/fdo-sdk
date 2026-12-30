# SDK Knowledge Factory

See the [current two-run recovery, residual plan and qualification steps](../manual/RECOVERY.md) and the [local acceptance record](ACCEPTANCE.md) for reproduced failures, regression commands and the limits of the offline evidence.

The [consumer contract](../../docs/SDK_KNOWLEDGE.md) ships with the SDK. The [manual runbook](../manual/README.md) covers environment protection, first dispatch, cost review, candidate approval and promotion. [Shift Handoff](evaluation/README.md) covers the separate paired evaluation. All factory code, tests, candidates, source and provenance stay outside npm.

## What changed

The earlier compiler turned five human-curated concepts, 22 rules and four TypeScript examples into a v1 package. The optional proposal could add an alias or investigate a single topic. The current compiler has one publication input, [generated.json](generated.json). Bootstrap starts as follows.

```json
{
  "schemaVersion": "1.0.0",
  "status": "not_generated",
  "domains": []
}
```

This explicitly represents **zero generated concepts, rules and recipes**. The original [grammar](grammar.json), [recipes](recipes/), [v1 schema](curated.schema.json) and [Luna run 52512319958](provenance/52512319958.md) remain historical comparison fixtures. The old CLI accepts only `self-test`. The installed consumer exercises these trusted local recipes against the package independently of its guide. No model-authored program is executed.

## Data flow and trust

1. **Authoritative facts.** Build the actual SDK, declarations, DOM, UI and preview contracts, and authoring API. [SDK identity verification](../lib/verify-sdk-identity.mjs) compares export keys, resolved declarations, public members and runtime values. [Inventory](../lib/knowledge-inventory.mjs) reconciles TypeScript source and declaration exports and uses import bindings to distinguish renamed imports, shadowing, root and UI. It walks the allowlisted modules and examples and bounded local unit-test suites. Source and test files absent from an npm archive come from the reviewed checkout. Topic routing groups related exports, with module-name fallback and deterministic splitting for new or large modules.
2. **Bounded evidence.** Each packet is at most 32 KiB and includes declarations, relevant contract versions, symbol import kinds, dependency fingerprints and sampled implementation, example and test spans. IDs bind path, byte range, span hash, kind and exact associated symbols. Some long declarations and implementations are excerpts. The model cannot supply a path, selector or permission. Coverage reports missing categories, omitted samples and uncovered symbols. Inspect the actual excerpts before spending. Existence of a test does not mean it passed or entails the proposed rule.
3. **Generation.** [Domain v3](../lib/knowledge-domain.mjs) carries untrusted selections. The [claim compiler](../lib/knowledge-claims.mjs) verifies each primary declaration, separately witnessed relationship, rule and complete recipe. The [search projection](../lib/knowledge-projection.mjs) derives public keys from exact entrypoints, export identities and verified conditions. The original [label grammar](../lib/knowledge-labels.mjs) remains available for historical replay. Read the [claim contract and migration procedure](../manual/CLAIMS.md) before operating either lane.
4. **Grounding.** [Extraction](../lib/knowledge-inventory.mjs) follows declarations, method calls, returned controllers, storage factory implementations and test bodies. [Behavior checks](../lib/knowledge-behaviors.mjs) define scoped questions with an exact receiver, condition, operation, expected polarity, outcome and set of implementation and executable witnesses. For example, a JSON store value can flush even though its interface is type-only. A successful memory flush cannot establish persistence. Disabled selection throws on the returned tabs controller. A failing write rejects its barrier even if a subsequent write succeeds. [Reviewed test digests](../lib/knowledge-witnesses.mjs) identify the executable assertions. Declaration-aware roles and content-addressed citations bind the implementation from this checkout, so a helper rename changes evidence without making that spelling a permanent prerequisite. A changed assertion requires inspection of both implementation and tests before updating a witness. Do not bulk-refresh hashes. A previously accepted snapshot whose SDK inputs change becomes stale even if a new span has no reviewed behavior yet.
5. **Reconciliation.** [Snapshot validation](../lib/knowledge-snapshot.mjs) resolves cross-domain relationships, rejects ambiguous IDs, contradictory outcomes, wrong evidence and inverted recipe order, and computes per-domain gaps. [Review](../manual/review.mjs) reports execution, mechanical checks, semantic coverage, pending claim decisions, and evidence-aware changes independently. A missing receipt makes the run incomplete. A completed receipt stays in accounting. A rejected unit and its dependents leave explicit gaps while independent verified records remain available. [Collection and repair](../manual/README.md#completed-receipts-and-content-quarantine) never send a rejected response to another request. A complete set of abstentions remains reviewable with zero behavioral coverage. An unapproved report always has zero accepted claims and is never release-ready.
6. **Acceptance.** The [decision helper](../manual/decisions.mjs) produces a pending row for each concept, rule, ordered recipe and claim disposition. The maintainer inspects claims, exact evidence, names, scope and omissions, then explicitly records each decision. A missing, pending or rejected decision blocks the snapshot. Every withheld domain requires an explicit exclusion bound to its immutable receipt and candidate. The essential behavior and workflow gates still apply. [Promotion](../manual/promote.mjs) replays the candidate, checks its digest and the separate digest of the candidate-bound decision list, then stores the reviewed list with the source. The protected job creates a PR. Checksums detect changes, while the protected approval, PR and release provenance establish trust.

## Behavioral verification and discoveries

The [witness register](../lib/knowledge-witnesses.mjs) binds each reviewed outcome to implementation spans and assertion spans. Only the declaration and resolved reference of the private queue callback are normalized for matching. The packet still carries the original bytes, so a rename invalidates earlier guidance. During promotion and the generated release check, [executable verification](../lib/verify-knowledge-behavior.mjs) rebuilds the inventory, checks the current source identity and citations, runs the corresponding Vitest files and requires a passing result at every cited assertion location. Skipped, missing or failing tests prevent acceptance. Ordinary compilation stays deterministic.

For a changed contract, inspect the implementation, update the executable assertions, run them and review the typed outcome and its scope before changing either pin. Update the public schema through normal review if the new outcome needs a new representation. A different assertion passing cannot reauthorize the old claim. Existing approvals become stale. The silent-selection fixture in [inventory cases](inventory-cases.mjs) exercises this transition without changing SDK runtime code.

The internal provider schema is `domain-v3`. The installed guide stays at v2. Leave each discovery list empty when there is no supported suggestion.

- `aliases` proposes alternative search labels such as “pending disk writes” against an exact rule ID. The report resolves the rule's subject, scope, condition, outcome and evidence.
- `observations` describes a new same-receiver operation sequence with an intent label, one canonical subject, environment, outcome and declaration, implementation and test citations. The inventory follows resolved public method calls on one binding. Repeated literal assertions on the same read can indicate changed or unchanged state. Other call sequences can only claim that the operations appear together. For instance, the tabs test destroys the controller, selects a different key and checks the active key again. A different operation order or inverted observed result is rejected.
- `compositions` proposes a new ordered combination of compatible rule IDs. Scope, polarity and ordering checks apply. These are data references only.

The v5 and v6 reports list these suggestions as `review-only` in `units`. V4 reports use `discoveries`. They remain in the candidate audit artifact. They never enter approved source, the public guide or the minimum coverage calculation. To adopt a discovery, review its semantics, add or extend the appropriate evidence contract and obtain fresh generation and claim decisions. Test syntax alone cannot establish general behavior.

## Minimum useful coverage

[The release gate](../lib/knowledge-quality.mjs) evaluates `essential-v1` on the merged graph before approval, again during offline compilation, and before choosing an evaluation guide. All nine rows need linked rules, with 16 distinct typed conditions in total. The three compositions must be present as ordered recipes. Labels, example references, successful requests, cited test counts and abstentions cannot fill a gap.

| Consumer behavior | Required evidence-backed guidance |
| --- | --- |
| Registration | Constructor registration, synchronous initialization, thenable rejection |
| Configuration and capabilities | Configured JSON root and both `storage` and `storage.json`, with successful and denied cases |
| Lifecycle | Track a resource and release it at shutdown |
| Frontend and backend boundary | Distinguish backend message dispatch from generated browser bindings |
| Persistence | Nonpersistent memory, queued JSON mutation, successful covering flush |
| Failure recovery | Failed barrier stays rejected, retry the same value through a new mutation |
| Communication | Named handler receives message content and returns a reply |
| UI | Disabled tab selection on a `/ui` controller fails |
| Teardown | Destroy a dialog controller and detach generated listeners on pagehide |

The three compositions are JSON acquisition → mutation → successful barrier, failed barrier → new mutation → successful barrier, and resource acquisition → cleanup at shutdown. No claim is added automatically to meet this contract. If the relevant evidence is insufficient, abstain, review the shortfall and hold promotion. The checks cover these specific behaviors. They cannot establish universal semantic truth or evaluate how useful a phrase is to a developer. Additional behavioral families require new scoped evidence and review. Other domains can contribute concepts, relationships and example compositions today.

## Offline baseline on 1.16.1

These are historical v4 fixture counts. See the [claim contract](../manual/CLAIMS.md) for the current protocol.

The implementation rehearsal discovered 430 root and 85 UI exports. The 515 symbol identities include 313 type-only, 181 runtime-only and 21 dual exports. They share 496 declaration spans. Source identity was `a34041f72fd1406fae7e4d502a97774ff2b1f46dfcfd4f345bb6db91bdf1279e`. Run preflight again for any reviewed main commit.

| Evidence in bounded packets | Domains out of 59 | Distinct cited spans | Files |
| --- | ---: | ---: | ---: |
| Declarations | 59 | 496 | 61 |
| Implementation | 55 | 235 | 56 |
| Examples | 30 | 78 | 33 |
| Tests | 55 | 406 | 59 |

The unapproved offline mock analyzed 59/59 domains, indexed 58, proposed actionable rules in 7 and abstained in 1. It returned 58 concepts, 16 rules and 3 recipes citing 198 evidence identities. All 77 records were pending review, with zero accepted and zero rejected. It met 9/9 behavioral requirements and 3/3 compositions. There were still 352/515 public symbols without a primary concept across 35 domains. The packet limits omitted 610 sample placements. These figures measure test fixtures and sampling. They cannot predict real model coverage or usefulness. No inference occurred.

An offline cost exercise with the historical pilot ID and historical rate assumptions of 125 and 500 nanoUSD per input and output token gave bounds of 2,383,913 input tokens, 241,664 output tokens and 418,849 microUSD for 59 requests. This is neither a current rate quote nor a spending approval. Use freshly verified upper rates and the exact live run's plan.

## Change and release policy

- **First release.** Keep SDK version 1.16.1 during implementation. Require independent architecture review, actual reviewed generation, installed archive checks and review of the separate evaluation before releasing 1.17.0. The release PR and pre-tag verification require a current, adequate snapshot for 1.17.0. The Knowledge Factory has no release or publication step. Review the version, both lockfile entries, Release Please manifest and changelog in the normal release PR.
- **Incremental.** Start from the last approved source. Recompute every packet identity. Changed evidence invalidates the affected packets and dependent recipes. Include new domains and report removed domains. On unchanged evidence each repair accumulates independently verified proofs. Review explicit supersessions in a fresh baseline. Unchanged rows keep exact evidence and original run receipts. Revalidate joins globally. A failed run leaves the old source untouched. No requests are made for an empty incremental selection. Use full rebuild for a removal-only reconciliation or structural migrations.
- **Optional later releases.** Reuse unchanged evidence offline, including for a package-only version change. SDK source, public contracts, cited files and implementation dependencies contribute to semantic identity. The package identity separately binds exact version, SDK contents and authoring bytes. Changed evidence with generation skipped yields an empty `stale` export and authoring-API fallback. Retain reviewed source for comparison. Malformed or unapproved source fails compilation. Never copy a prior dist artifact forward.
- **Verification.** Use the locked Node 24 toolchain. Run `npm run build`, `npm run verify:knowledge`, `npm run test:knowledge`, `npm run test:factory` and `node scripts/manual/knowledge-proposal.mjs self-test`. Run SDK coverage, example typechecking, docs verification, resource stress and `npm run verify:pack`. Routine fixtures are synthetic. Opt in to private hosted replay with `FDO_KNOWLEDGE_ARCHIVE` as described in the recovery instructions. No live path is reachable by the normal compiler. Review any editor or packaging changes to the explicit package allowlist.

## Release identity

The [release workflow](../../.github/workflows/release-please.yml) runs only on main. Release Please manages version PRs with [automatic release discovery disabled](https://github.com/googleapis/release-please-action/blob/main/action.yml). The [reconciler](../reconcile-release.mjs) finds the merged component PR still labeled `autorelease: pending`. It verifies the merge SHA is an ancestor of the triggering checkout and still on main. Each subsequent job checks out that exact merge, rechecks its tree and main ancestry and reads version, lockfile, manifest and release notes from it. A later main tip never replaces that checkout.

1. Verify the release policy and exact package before tagging. Upload the archive once. A bot-authored PR receipt binds the PR, version, component tag, commit, tree, verification run, immutable artifact ID and tarball SHA-256. Preserve the bot comments and the 90-day artifact. If upload succeeded but recording failed, rerun the original failed job. A new run refuses to overwrite an unrecorded archive.
2. For a recorded release, rerun failed jobs or the workflow on main. It skips the build, downloads the original artifact by ID and verifies the bytes. A correct existing tag or GitHub release is reused. Only missing objects are created. No tag is moved. A missing, expired or conflicting artifact, inconsistent receipt, divergent history or conflicting release stops reconciliation. Investigate the original run and retained evidence before manual recovery.
3. The publisher checks the exact registry version against the local tarball's SHA-512 integrity. It records `sending` before a single attempt with automatic retries disabled. An explicit authentication or access rejection with an absent version permits a later attempt with identical bytes. A matching registry response confirms publication even after a lost CLI response. An ambiguous attempt with no confirmed registry entry blocks further sends. Reconcile with npm and review the receipt history before intervention. Do not delete receipts to unblock a rerun.
4. The last job checks the remote tag, GitHub release, artifact and registry again. It adds the tagged label and removes the pending label last. This keeps partial completion discoverable. A later ordinary maintenance PR uses its own identity and release policy.


## Exact package rehearsal

For an exact local rehearsal, use the commands below with trusted, reviewed source. Use a fresh output directory. The offline switch extracts the archive into an isolated consumer and links dependencies already on disk. It cannot certify a fresh dependency install. CI requires normal npm installation.

```sh
set -eu
out=$(mktemp -d)
name=$(npm pack --offline --pack-destination "$out" | tail -n 1)
archive="$out/$name"
node scripts/generate-authoring-api.mjs --skip-example-check --stamp-from dist/authoring-api.json \
  --tarball "$archive" --out "$out/authoring-api.json"
node scripts/verify-authoring-api.mjs --tarball "$archive" --manifest "$out/authoring-api.json" \
  --require-tarball-sha256 --check-prompt Assistant.md
FDO_PACK_LOCAL_DEPS=1 node scripts/verify-authoring-release.mjs --tarball "$archive"
```

The checked-in package.json files list is the explicit release inventory, plus npm's README, LICENSE and package.json. Review every addition, including declarations. Both archive paths accept only the short regular USTAR entries emitted by npm for this inventory. They reject links, alternate name headers, unsafe or duplicate paths, nonregular entries and omitted or extra files before extraction. This gate requires knowledge. For historical SDK archives use their original matching verifier in a separate checkout. There is no automatic legacy fallback.

The packed verifier replays the compiler against the archive and reviewed source. It checks the file allowlist, knowledge bytes and detached authoring identity. The verifier independently loads trusted runtime code to compare its API version, export kinds and public member shapes against the declarations and manifests. Use a trusted build workspace only. A matching archive digest establishes integrity relative to the supplied bytes. Establish provenance independently through trusted source review and publication attestations.

The real consumer checks CommonJS and native ESM subpaths, schema validation, fallback, metadata, UI, storage, messaging and resource teardown. Only trusted checkout fixtures and SDK code execute. CI and publication use the same final archive for detached identity, consumer and browser checks and verify the archive hash again before publication.

## Historical evaluations

| Historical evidence on 1.16.1 | A | B | C |
| --- | --- | --- | --- |
| Planner, 24 checks | Typecheck failed, 24 unexecuted | 10 passed, 4 failed, 10 unexecuted | No run |
| Inspection, 25 held-out predicates | 12 passed, 1 failed, 12 unexecuted | 25 passed | 25 passed |
| Inspection guidance tokens | 1,604 | 3,816 | 5,189 |

The interrupted Planner evaluation leaves open questions. Inspection gave B and C the same result. B used 1,373 fewer guidance tokens. One held-out task cannot establish general superiority or predict the performance of this release. Do not treat incomplete checks as failures or passes.

The original operator records remain separate. Audit anchors are the Planner freeze `20d97df8b60d03e18548089bd1a873c8f29adeb96755d6ee14a59f9907f3a95d`, Inspection seal `b65cf568a74328333fcc711646f3c2ad5fd8243775334cbb1f200c313d87ac97`, reviewed B binding `af460d21f248b605879a86e946e4fc683de0d71d10f7c4bac70648590c98adf2` and C binding `efb31ac3986fc72a0f8c1f9a4941938b51a2525c266ac0b9545e216454b1dd95`. Keep evaluator archives, requests, outputs, approvals, ledgers, reports and historic scripts in their existing private locations. No build or release step needs them.
