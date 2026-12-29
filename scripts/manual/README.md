# Optional SDK knowledge proposals

Use this before a selected release only when there is a retrieval gap worth investigating. Skipping it needs no key, environment, artifact or change to [the deterministic release procedure](../knowledge/README.md). Nothing in CI, PRs, pushes, tests, build, pack or release-please invokes the adapter. Run the manual checks separately.

## What a proposal can change

Select `kind` independently of transport `mode` (`mock` or `live`). Use `kind=curated` with `topic=none` for the existing workflow. For discovery select `kind=draft-v1` and exactly one supported topic. The CLI defaults to curated when both selectors are absent. Every other combination fails closed.

**Curated.** One response selects one missing alias or phrase from a reviewed vocabulary, a concept, a rule, one of that rule's evidence IDs and optionally a related recipe. A recipe change places the **existing rule text** at the top as a single TypeScript comment. The validator derives paths and bytes itself. It rejects new claims, commands, arbitrary prose, code, cross-concept links, bad citations, ambiguous or already matched queries and unknown fields. It checks the entire combination locally even when individual field values pass the provider schema. Extend vocabulary or add new rule semantics and executable examples through ordinary human review with tests.

**Draft v1.** The model may propose one original rule, concept or best practice, or abstain. [Discovery review](#discover-one-new-suggestion) produces evidence for human evaluation only. It has its own schema, bounded profile and artifact.

The [workflow](../../.github/workflows/knowledge-propose.yml) has only `workflow_dispatch`, one concurrency group and `contents: read`. Each job checks out main without persisted credentials and checks it against the dispatch SHA. Standard setup can contact GitHub, Node and npm for actions, dependencies and artifacts. The preflight and validation logic runs offline. There is no runner-level network firewall implied by this YAML.

| Job | Trust boundary and result |
| --- | --- |
| `preflight` | Requires the canonical repository, main, attempt 1 and the reviewed revision. Builds from locked dependencies, verifies the authoring API and replays the compiler. Reconstructs the exact local input and checks the reviewed digest. Uploads public context for one day. |
| `propose` | Fresh runner, no npm install. Recomputes the request and approval digest. Only the protected live step receives a provider key. One direct HTTPS POST or an offline mock. Exports only a bounded candidate envelope for one day and its digest as a job output. |
| `validate` | Fresh checkout and rebuild without a provider credential. Checks the candidate digest, run, revision, cost, closed schema and linked evidence against independently reconstructed inputs. For curated proposals it typechecks all recipes against the emitted declarations and runs the existing compiler and exact replay in a private temporary checkout. The compiler verifies declaration and runtime export identity, examples, selectors, schema and binding. Checks the resulting retrieval match. The curated job uploads `needs-review` for seven days with `proposal.json`, `report.json` and an at most 8 KiB `changes.patch`. |

The curated context contains the reviewed SHA, compiled public grammar, recipes, source selectors and hashes, relevant authoring symbol IDs and kinds, the two linked verified examples (minimal plugin and overlay patterns), four selected SDK source lines and the vocabulary options. Source excerpts and examples come from fixed tracked files. No workspace traversal for prompt content, user records, credentials, logs, private experiments or evaluation data. Never approve a request if the source contains private data. The input digest is SHA-256 of compact JSON containing the fixed endpoint, profile and exact Responses body in that order. The proposal digest covers the compact envelope bytes, including profile, usage, run ID, revision, input digest and candidate. The patch digest covers the raw diff including the provenance record. Hashes bind bytes. Establish authenticity by checking the trusted workflow and run separately.

## Offline checks

Use Node 24.22.3, the locked dependencies and a fresh build. Run from the SDK root.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm --offline run build
npm --offline run verify:authoring-api
node scripts/manual/knowledge-proposal.mjs self-test
```

The last command uses a synthetic transport, disposable local Git clones and a local origin. It checks invalid approvals and zero attempts, duplicate attempts, refusal, malformed responses, timeouts, provider errors, usage and price limits, artifact tampering, SDK drift, package inventory and exact patch replay. It makes no provider call and creates no commit.

For an individual offline mock, use a clean checkout with no previous `knowledge-candidates/` directory. Keep this ignored directory private. Each output file is created exclusively. Use a new checkout for a fresh run.

```sh
set -eu
export MODE=mock KIND=curated TOPIC=none
export REVIEWED_REVISION=$(git rev-parse HEAD)
node scripts/manual/knowledge-proposal.mjs digest
# Inspect knowledge-candidates/request.json and enter the printed digest.
read -r INPUT_DIGEST
export INPUT_DIGEST
node scripts/manual/knowledge-proposal.mjs preflight
node scripts/manual/knowledge-proposal.mjs mock
node scripts/manual/knowledge-proposal.mjs validate
cat knowledge-candidates/review/changes.patch
```

The same revision and digest can be dispatched on main with mode `mock`, kind `curated`, topic `none` and the live fields empty. Mock artifacts cannot be promoted.

## Discover one new suggestion

Use a clean reviewed checkout and the same build and verification above. For the offline path, run these commands from the repository root in a fresh shell with no previous candidate directory. The source tree must be clean. The separate self-test uses disposable copies and can run while this patch is under review.

```sh
set -eu
export MODE=mock KIND=draft-v1 TOPIC=frontend-lifecycle
export REVIEWED_REVISION=$(git rev-parse HEAD)
node scripts/manual/knowledge-proposal.mjs digest
# Inspect knowledge-candidates/request.json including text.format.schema.
# Enter the printed input digest.
read -r INPUT_DIGEST
export INPUT_DIGEST
node scripts/manual/knowledge-proposal.mjs preflight
node scripts/manual/knowledge-proposal.mjs mock
# Enter the proposalDigest printed by the mock step.
read -r PROPOSAL_DIGEST
export PROPOSAL_DIGEST
node scripts/manual/knowledge-proposal.mjs validate
cat knowledge-candidates/draft-review/review.txt
```

### Evidence and scope

The [topic catalog](draft-evidence.mjs) selects fixed files and unique line anchors, checks Git bytes, resolves declarations against the verified SDK and reruns the relevant Vitest file during both preparation and independent validation. Only a passing test with the expected path and title qualifies. Results contain no timings, machine paths or raw test reports. Each packet includes the SDK and authoring identity, commit, current topic rules and concept, selected declaration signatures, literal evidence snippets with line ranges, file and snippet hashes, scope and limitations. Both topics use different excerpts of the verified `ex:storage-fixture` example. Typechecking shows how the example uses an API. It cannot establish runtime guarantees.

| Topic | Required citations | Other context and limits |
| --- | --- | --- |
| `frontend-lifecycle` | `legacy-owner` and `listener-test` | The older setup helper, one same-key remount on a synthetic target with fake timers, SDK disposal implementation, frontend contract and example wiring. No host-wide promise ordering guarantee. |
| `persistence` | `write-pump` and `failure-test` | A JSON store flush failure followed by a successful snapshot, mocked writer setup, documented storage lifecycle and example acquisition. No crash or physical durability test. |

### Draft schema and review boundary

[The versioned schema builder](draft-schema.mjs) emits a closed JSON Schema in the reviewed request. The response has `version=draft-v1`, the selected `topic` and a single discriminated `suggestion`. A `rule`, `concept` or `best-practice` supplies a title, novel claim, fixed scope, applicability, existing symbol IDs, two to four citations with individual support explanations, limitation, rationale and an independent behavior test in prose. A `no-suggestion` supplies only its kind and a reason. Only plain English text within the field bounds is accepted. Recipe ideas describe intent. There are no fields for code, paths or edits. Mock examples never constrain the schema to their claims.

[Independent review](draft-review.mjs) checks the approved bytes, reconstructs the packet, validates the schema with Ajv and checks identity, scope, required evidence, normalized duplicates and specific contradiction patterns. Input and proposal digests bind the full evidence and rate profile. A second run cannot reuse the first run's live approval. The CLI requires `PROPOSAL_DIGEST` even for an offline draft. Replaying a live draft locally requires the original inputs before expiry. Copy the trusted run's candidate as `knowledge-candidates/proposal.json` and validate with the recorded digest and no key.

The seven-day `unverified-draft` artifact contains only `draft.json`, `provenance.json` and `review.txt`. Match their exact SHA-256 values to `proposalDigest`, `provenanceSha256` and `reviewSha256` from the trusted validation log before reading. Provenance links the scope, source revision, SDK identity, model, run ID, packet, selector hashes and proposal to the review. A result is either `no-suggestion` or `unverified-needs-human-review`. No patch is generated. The curated promotion command rejects draft mode and draft envelopes.

### Example decisions and route to release

- **Frontend.** The legacy helper replaces one owned click listener and clears a pending timeout in this example. Inspect the actual cleanup loop and timer assertions. Try a new regression with a counter per mount and advance time *before* disposing the second mount. Only the second timer should fire. The same citations cannot establish that the SDK host awaits every async cleanup before remount. The helper attaches rejection handling and continues. The stronger claim is rejected.
- **Persistence.** A successful later write does not change an earlier failed barrier. Investigate whether the current guidance already covers this. Hold two observers on the failed batch, complete another write and check both earlier results. A reviewer may decide the documentation is already sufficient and close the draft.

Text filters can miss paraphrased contradictions or reject useful suggestions. Humans decide whether evidence actually entails each claim, the scope is precise, exceptions matter, the independent test would fail for a real regression and the change adds value. Treat all model prose as inert, untrusted review material. Never execute it or feed it to promotion.

For an accepted idea, a maintainer writes a conventional knowledge PR from current main, citing the reviewed evidence and adding the independent regression. Author canonical grammar or recipe changes by hand. Keep private draft artifacts out of Git and npm. Changes outside the accepted schema require separate contract review. Run the [compiler and normal SDK gates](../knowledge/README.md), including topic regressions and exact archive checks. After review and merge, deterministic compilation and SDK CI verify the committed source. Check the release-please 1.17.0 PR on its exact version-bumped head and archive before normal publication. Discovery never triggers a release.

## GitHub and provider setup for a future live run

These are operator steps. The repository cannot establish whether the settings exist.

1. Merge the workflow and scripts through protected main review first. Require review of changes to workflows, manual scripts, compiler inputs and dependencies. Restrict dispatch and environment administration to trusted maintainers. Use GitHub-hosted fresh runners. Check the pinned action revisions and artifact access policy.
2. In **Settings → Environments**, restrict `knowledge-proposals` to the **branch** `main` only, with no tag rules. Enable **Required reviewers** and disable administrator bypass. Check [GitHub environment protection](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments) and confirm the job waits for approval. Leave live disabled if these controls cannot be enforced. Keep `knowledge-mock` free of secrets and approval variables. Choose the reviewer according to the deployment profile.
   - **Solo maintainer.** Name the maintainer as the required reviewer and leave **Prevent self-review** unchecked. The maintainer can dispatch and explicitly approve their own waiting deployment. This is a manual check by one person.
   - **Independent review.** Name a different trusted reviewer and enable **Prevent self-review**. That reviewer must approve the dispatcher's deployment.
3. Only in `knowledge-proposals`, add the environment secret `OPENAI_API_KEY` for a dedicated restricted project with Responses access and the intended model. Limit project access and configure spend monitoring. Reserve the environment variable `KNOWLEDGE_APPROVAL` for the one-run binding below. Leave it absent between runs. Never define these names at repository or organization scope. Never enter keys as workflow inputs or in a checkout. No write token or token for PR creation is needed.
4. Before each use check [model availability](https://developers.openai.com/api/docs/models/gpt-6-luna), [deprecations](https://developers.openai.com/api/docs/deprecations), project access, provider data handling and [current pricing](https://developers.openai.com/api/docs/pricing). This adapter accepts only the explicitly supplied ID `gpt-6-luna`. A matching returned ID is required. The ID does not guarantee immutable provider weights. Other IDs require a reviewed policy and compatibility change. There is no model probe, tokenizer request, rate lookup or fallback. Missing or uncertain access or pricing means stop before dispatch.
5. Before each dispatch, verify the current project-specific **upper** input and output rates for the default tier. If cache writes can be charged by default, budget every input token at the higher of the ordinary input price and the effective cache-write price. Include applicable surcharges and assume no cache discount. Multiply USD per million tokens by 1,000 and round each rate up to whole nanoUSD per token. Quotes are time-bound. The script checks format, bounds, digest and expiry but cannot detect a stale or incorrect price. If pricing changes, recalculate the bound and review a new digest before dispatch.

### Limits and billing

The [Responses API](https://developers.openai.com/api/reference/resources/responses/methods/create) request sets `store: false`, default tier, no tools, no truncation, no reasoning effort, and strict [Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs) under `text.format`. No browsing, Codex CLI or execution of response data. Check provider retention terms even with storage disabled.

| Limit | Enforcement |
| --- | --- |
| Request | At most 40,960 UTF-8 bytes of serialized JSON. Reserve one token per byte plus 8,192 for framing against a 49,152 input token budget. This is a conservative local estimate. The server computes actual tokens. |
| Curated response | `max_output_tokens=512` including reasoning, 65,536 response bytes, 512 candidate bytes. Require a single completed assistant text, matching model and tier and consistent integer `usage.input_tokens`, `output_tokens` and `total_tokens`. Reject excess usage after receipt. |
| Attempts | One non-pooled Node HTTPS POST with a 45 second abort signal. No redirects, retries, follow-up or resume. The exclusive attempt marker is claimed before sending. Attempt 2 and later are denied even on fresh runners. Another dispatch has a different run ID and needs fresh approval. |
| Curated budget | Require `ceil((49152 × inputNanoUsd + 512 × outputNanoUsd) / 1000) ≤ maxMicroUsd ≤ 10000`. Estimate reported usage with the same formula and actual counts. Integer micro-USD round upward. Expiry must be in the next 24 hours and remain valid through validation and local replay. |

**Separate draft-v1 profile.** Selecting this kind changes the input digest and requires its own exact approval. The request cap, input reserve, timeout, one attempt, 65,536-byte response cap and USD 0.01 ceiling stay fixed. The output budget is 1,024 tokens with 3,072 candidate bytes, 6,144 envelope bytes and 32,768 review text bytes. Require `ceil((49152 × inputNanoUsd + 1024 × outputNanoUsd) / 1000) ≤ maxMicroUsd ≤ 10000`. Inspect the kind, topic, packet, schema and recalculated bound before any dispatch. Reject a missing rate or a ceiling that cannot cover this profile. No automatic increase, retry or fallback to another kind.

The ceiling is a client admission rule at the approved rates. It cannot cap a provider invoice, cancel completed work, guarantee a token estimate, prevent external use of a key or prove exactly-once processing at the provider. Timeout, rejection, lost output or runner failure may still incur cost. A missing usage record is unknown spend. Reconcile with the provider before considering another approval. Logs contain bounded metadata and outcomes, never raw provider errors or headers. Inspect the job that failed, check the ref, inputs, clean checkout and expiry and reproduce offline. Never enable debug logging with the key.

## Separate live smoke approval plan

**No live run is authorized by this runbook.** Require explicit approval for one run with a maximum estimated spend of **USD 0.01**. Rehearse with the mock first. If rates exceed the bound or anything is uncertain, skip the smoke. Do not retry.

1. Use a fresh trusted checkout detached at the latest reviewed `origin/main`. Repeat the offline build and checks above, preferably on the same Linux toolchain as Actions. In a keyless shell set the exact model and read the verified rate triple and Unix expiry in seconds. For the smoke the last field must be `10000` or lower. There is no default rate.

```sh
export MODE=live MODEL=gpt-6-luna KIND=curated TOPIC=none
export REVIEWED_REVISION=$(git rev-parse HEAD)
# Enter inputNanoUsd,outputNanoUsd,maxMicroUsd as one comma-separated line.
read -r RATE
read -r EXPIRES
export RATE EXPIRES
node scripts/manual/knowledge-proposal.mjs digest
```

2. For a separately approved discovery smoke, replace the curated selectors above with `KIND=draft-v1` and one supported `TOPIC` before generating the digest. Inspect all of `knowledge-candidates/request.json` locally. Review the revision, exact body, model, limits, rates, maximum estimate, expiry and printed digest with the approver. Record the quote source and review outside the package. Dispatch **SDK knowledge proposal** on main with `mode=live`, `kind`, `topic`, `revision`, `digest`, `model`, `rate`, `expires` exactly as reviewed. No other event starts it.
3. After preflight, leave `propose` waiting. **Before deployment approval**, the environment administrator must set and save the `knowledge-proposals` environment variable `KNOWLEDGE_APPROVAL` to `<decimal GitHub run ID>:<reviewed input SHA-256>`. Take the ID from the run URL and the input digest from the reviewed request. GitHub deployment approval does not populate this variable.
4. The named reviewer rechecks the repository, workflow revision, main head, `public-context` artifact, digest, rates, maximum estimate and expiry. Only then approve this deployment in GitHub. The variable and deployment approval are separate requirements in both profiles.
5. Remove `KNOWLEDGE_APPROVAL` immediately when `propose` finishes, fails or is cancelled. Confirm it is absent between runs. Inspect usage, estimated cost and validation outcome. Reconcile project billing. Success grants no right to merge or promote.

### Hosted solo-maintainer smoke

On 2026-12-29, [run 52512319958](https://github.com/anikitenko/fdo-sdk/actions/runs/52512319958) completed preflight, one direct `gpt-6-luna` request and independent automated validation for `draft-v1` / `frontend-lifecycle` on main at `140230df214ea8e12d5a698459ee7766f442df7b`. The result was `unverified-needs-human-review`. The [maintainer decision](../knowledge/provenance/52512319958.md) was separate.

The historical rate triple `125,500,10000` meant 125 nanoUSD per input token, 500 nanoUSD per output token and a 10,000 microUSD admission ceiling. These values applied only to that quote and are **not defaults**. The maximum estimate was `(49,152 × 125 + 1,024 × 500) / 1,000 = 6,656` microUSD. Reported usage of 3,861 input and 350 output tokens gave a rounded estimate of 658 microUSD. Only project billing establishes the actual charge.

Earlier runs [52507722126](https://github.com/anikitenko/fdo-sdk/actions/runs/52507722126) and [52511807252](https://github.com/anikitenko/fdo-sdk/actions/runs/52511807252) had an empty `KNOWLEDGE_APPROVAL`. The [transport check](proposal-transport.mjs) rejected both before the provider POST. A failure after sending can still incur charges.

## Second decision and exact local promotion for curated proposals only

A second maintainer reviews the successful validate job from the canonical main run, the candidate, evidence, rule scope, recipe relevance, ambiguity and retrieval regressions. Reject poor suggestions. Record explicit approval of the **revision, run ID, input SHA-256, proposal SHA-256 and patch SHA-256** using the trusted run logs. Never derive approval from values in an untrusted download. No automated PR writer is assumed.

Use a fresh disposable clone of the canonical repository with normal Git settings, no custom hooks or source filters and no provider key. Fetch main and all update branches, detach at the reviewed `origin/main`, and repeat the offline build and verification. Download only that run's `needs-review` artifact into the new `knowledge-candidates/review/` directory. Compare its three regular files with the trusted log values and inspect the full patch. Keep paths relative to the SDK root. Restore the exact live profile inputs and approved hashes from the independent record.

```sh
set -eu
export MODE=live MODEL=gpt-6-luna KIND=curated TOPIC=none
# Enter the original rate triple, expiry, revision, input, proposal and patch hashes in order.
read -r RATE
read -r EXPIRES
read -r REVIEWED_REVISION
read -r INPUT_DIGEST
read -r APPROVE_PROPOSAL
read -r APPROVE_PATCH
export RATE EXPIRES REVIEWED_REVISION INPUT_DIGEST APPROVE_PROPOSAL APPROVE_PATCH
node scripts/manual/knowledge-proposal.mjs promote
git diff --cached --check
git diff --cached
```

The command rejects stale or dirty bases, changed artifacts, existing receipts and duplicate update branches. It regenerates and validates the patch, checks exact byte equality, checks the remote main and branch via read-only `git ls-remote`, and checks applicability before creating `knowledge-update/<reviewed SHA>`. It applies only regenerated bytes to the local index and worktree. It checks the full staged diff, file bytes and absence of unrelated changes. Allowed changes are grammar, at most one recipe, and `scripts/knowledge/provenance/<input digest>.json`. It never commits, pushes, opens a PR, merges or dispatches a release. On any failure discard the disposable checkout. Do not apply a downloaded patch directly.

Check for prior or closed PRs and consumed approvals in the review record, including deleted branches. Local checks cannot lock other clones, detect deleted unmerged history or prevent a remote race. Recheck main and branch absence immediately before publication of the branch. Use a create-only push under maintainer control, never force or push to main. Run the normal SDK gates, inspect the staged diff again and submit only those files in a separate reviewed PR. An intervening base change requires fresh review. Use ordinary maintainer credentials for PR CI. [GitHub token rules](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow) suppress ordinary workflow-token push triggers and can require approval for PR checks. Verify checks actually ran for the exact head. Do not give this workflow a PAT, App token or write permissions.

After merge, deterministic compilation builds the public JSON and normal SDK CI verifies it. Inspect the release-please 1.17.0 PR and verify its exact version-bumped head, both lockfile entries, manifest, changelog, detached authoring identity, single archive digest and installed consumer before merge. Only existing publication automation handles the release. No proposal artifact is a release input.
