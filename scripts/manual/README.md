# Optional SDK knowledge proposals

Use this before a selected release only when there is a retrieval gap worth investigating. Skipping it needs no key, environment, artifact or change to [the deterministic release procedure](../knowledge/README.md). Nothing in CI, PRs, pushes, tests, build, pack or release-please invokes the adapter. Run the manual checks separately.

## What a proposal can change

One response selects one missing alias or phrase from a reviewed vocabulary, a concept, a rule, one of that rule's evidence IDs and optionally a related recipe. A recipe change places the **existing rule text** at the top as a single TypeScript comment. The validator derives paths and bytes itself. It rejects new claims, commands, arbitrary prose, code, cross-concept links, bad citations, ambiguous or already matched queries and unknown fields. It checks the entire combination locally even when individual field values pass the provider schema. Extend vocabulary or add new rule semantics and executable examples through ordinary human review with tests.

The [workflow](../../.github/workflows/knowledge-propose.yml) has only `workflow_dispatch`, one concurrency group and `contents: read`. Each job checks out main without persisted credentials and checks it against the dispatch SHA. Standard setup can contact GitHub, Node and npm for actions, dependencies and artifacts. The preflight and validation logic runs offline. There is no runner-level network firewall implied by this YAML.

| Job | Trust boundary and result |
| --- | --- |
| `preflight` | Requires the canonical repository, main, attempt 1 and the reviewed revision. Builds from locked dependencies, verifies the authoring API and replays the compiler. Reconstructs the exact local input and checks the reviewed digest. Uploads public context for one day. |
| `propose` | Fresh runner, no npm install. Recomputes the request and approval digest. Only the protected live step receives a provider key. One direct HTTPS POST or an offline mock. Exports only a bounded candidate envelope for one day and its digest as a job output. |
| `validate` | Fresh checkout and rebuild without a provider credential. Checks the candidate digest, run, revision, cost, closed schema and linked evidence against independently reconstructed inputs. Typechecks all recipes against the emitted declarations and runs the existing compiler and exact replay in a private temporary checkout. The compiler verifies declaration and runtime export identity, examples, selectors, schema and binding. Checks the resulting retrieval match. Uploads `needs-review` for seven days with `proposal.json`, `report.json` and an at most 8 KiB `changes.patch`. |

The context contains the reviewed SHA, compiled public grammar, recipes, source selectors and hashes, relevant authoring symbol IDs and kinds, the two linked verified examples (minimal plugin and overlay patterns), four selected SDK source lines and the vocabulary options. Source excerpts and examples come from fixed tracked files. No workspace traversal for prompt content, user records, credentials, logs, private experiments or evaluation data. Never approve a request if the source contains private data. The input digest is SHA-256 of compact JSON containing the fixed endpoint, profile and exact Responses body in that order. The proposal digest covers the compact envelope bytes, including profile, usage, run ID, revision, input digest and candidate. The patch digest covers the raw diff including the provenance record. Hashes bind bytes. Establish authenticity by checking the trusted workflow and run separately.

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
export MODE=mock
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

The same revision and digest can be dispatched on main with mode `mock` and the other fields empty. Mock artifacts cannot be promoted.

## GitHub and provider setup for a future live run

These are operator steps. The repository cannot establish whether the settings exist.

1. Merge the workflow and scripts through protected main review first. Require review of changes to workflows, manual scripts, compiler inputs and dependencies. Restrict dispatch and environment administration to trusted maintainers. Use GitHub-hosted fresh runners. Check the pinned action revisions and artifact access policy.
2. In **Settings → Environments**, create `knowledge-proposals`. Restrict deployments to the **branch** `main` only. Enable required independent reviewers, prevent self-review and disable administrator bypass. Check plan support and test that approval actually blocks the job. Leave live disabled if these controls cannot be enforced. Create `knowledge-mock` with no secrets or approval variable. See [GitHub deployment protection](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments).
3. Only in `knowledge-proposals`, add the environment secret `OPENAI_API_KEY` for a dedicated restricted project with Responses access and the intended model. Limit project access and configure spend monitoring. Reserve the environment variable `KNOWLEDGE_APPROVAL` for the one-run binding below. Leave it absent between runs. Never define these names at repository or organization scope. Never enter keys as workflow inputs or in a checkout. No write token or token for PR creation is needed.
4. Before each use check [model availability](https://developers.openai.com/api/docs/models/gpt-6-luna), [deprecations](https://developers.openai.com/api/docs/deprecations), project access, provider data handling and [current pricing](https://developers.openai.com/api/docs/pricing). This adapter accepts only the explicitly supplied ID `gpt-6-luna`. A matching returned ID is required. The ID does not guarantee immutable provider weights. Other IDs require a reviewed policy and compatibility change. There is no model probe, tokenizer request, rate lookup or fallback. Missing or uncertain access or pricing means stop before dispatch.
5. Verify the project-specific **upper** input and output rates for the default tier. Include cache writes, any applicable surcharges and rounding. Round each up to integer nano-USD per token (USD per million tokens multiplied by 1,000). Never count on a cache discount. A price approval is a human attestation. The script verifies format, bounds, digest and expiry but cannot discover an incorrect or superseded quote.

### Limits and billing

The [Responses API](https://developers.openai.com/api/reference/resources/responses/methods/create) request sets `store: false`, default tier, no tools, no truncation, no reasoning effort, and strict [Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs) under `text.format`. No browsing, Codex CLI or execution of response data. Check provider retention terms even with storage disabled.

| Limit | Enforcement |
| --- | --- |
| Request | At most 40,960 UTF-8 bytes of serialized JSON. Reserve one token per byte plus 8,192 for framing against a 49,152 input token budget. This is a conservative local estimate. The server computes actual tokens. |
| Response | `max_output_tokens=512` including reasoning, 65,536 response bytes, 512 candidate bytes. Require a single completed assistant text, matching model and tier and consistent integer `usage.input_tokens`, `output_tokens` and `total_tokens`. Reject excess usage after receipt. |
| Attempts | One non-pooled Node HTTPS POST with a 45 second abort signal. No redirects, retries, follow-up or resume. The exclusive attempt marker is claimed before sending. Attempt 2 and later are denied even on fresh runners. Another dispatch has a different run ID and needs fresh approval. |
| Budget | Require `ceil((49152 × inputNanoUsd + 512 × outputNanoUsd) / 1000) ≤ maxMicroUsd ≤ 10000`. Estimate reported usage with the same formula and actual counts. Integer micro-USD round upward. Expiry must be in the next 24 hours and remain valid through validation and local replay. |

The ceiling is a client admission rule at the approved rates. It cannot cap a provider invoice, cancel completed work, guarantee a token estimate, prevent external use of a key or prove exactly-once processing at the provider. Timeout, rejection, lost output or runner failure may still incur cost. A missing usage record is unknown spend. Reconcile with the provider before considering another approval. Logs contain bounded metadata and outcomes, never raw provider errors or headers. Inspect the job that failed, check the ref, inputs, clean checkout and expiry and reproduce offline. Never enable debug logging with the key.

## Separate live smoke approval plan

**No live run is authorized by this runbook.** Require explicit approval for one run with a maximum estimated spend of **USD 0.01**. Rehearse with the mock first. If rates exceed the bound or anything is uncertain, skip the smoke. Do not retry.

1. Use a fresh trusted checkout detached at the latest reviewed `origin/main`. Repeat the offline build and checks above, preferably on the same Linux toolchain as Actions. In a keyless shell set the exact model and read the verified rate triple and Unix expiry in seconds. For the smoke the last field must be `10000` or lower. There is no default rate.

```sh
export MODE=live MODEL=gpt-6-luna
export REVIEWED_REVISION=$(git rev-parse HEAD)
# Enter inputNanoUsd,outputNanoUsd,maxMicroUsd as one comma-separated line.
read -r RATE
read -r EXPIRES
export RATE EXPIRES
node scripts/manual/knowledge-proposal.mjs digest
```

2. Inspect all of `knowledge-candidates/request.json` locally. Review the revision, exact body, model, limits, rates, maximum estimate, expiry and printed digest with the approver. Record the quote source and review outside the package. Dispatch **SDK knowledge proposal** on main with `mode=live`, `revision`, `digest`, `model`, `rate`, `expires` exactly as reviewed. No other event starts it.
3. After preflight and **before approving the waiting job**, the environment administrator sets `KNOWLEDGE_APPROVAL` to `<decimal GitHub run ID>:<reviewed input SHA-256>` in the live environment. Use the ID from the run URL, not the run number. Verify the repository, workflow revision, main head, public-context artifact, digest and cost again. An independent reviewer approves that deployment only. Remove the variable immediately after the job finishes or is cancelled.
4. Inspect usage, estimated cost and validation outcome. Reconcile project billing. End the smoke here. Success grants no right to merge or promote.

## Second decision and exact local promotion

A second maintainer reviews the successful validate job from the canonical main run, the candidate, evidence, rule scope, recipe relevance, ambiguity and retrieval regressions. Reject poor suggestions. Record explicit approval of the **revision, run ID, input SHA-256, proposal SHA-256 and patch SHA-256** using the trusted run logs. Never derive approval from values in an untrusted download. No automated PR writer is assumed.

Use a fresh disposable clone of the canonical repository with normal Git settings, no custom hooks or source filters and no provider key. Fetch main and all update branches, detach at the reviewed `origin/main`, and repeat the offline build and verification. Download only that run's `needs-review` artifact into the new `knowledge-candidates/review/` directory. Compare its three regular files with the trusted log values and inspect the full patch. Keep paths relative to the SDK root. Restore the exact live profile inputs and approved hashes from the independent record.

```sh
set -eu
export MODE=live MODEL=gpt-6-luna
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
