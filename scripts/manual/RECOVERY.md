# December 30 recovery and release handoff

**Hold 1.17.0.** No inference, approval or publication occurred during recovery. The original [full run](https://github.com/anikitenko/fdo-sdk/actions/runs/52688218070) and [repair](https://github.com/anikitenko/fdo-sdk/actions/runs/52689934551) were successful first-attempt main dispatches at `1d4b11c71a3cacb85d462edc2ba01baaf86c0c92`. Their independent pins are in [hosted-history.mjs](hosted-history.mjs).

| Evidence | New receipts | Pending | Indexed / 59 | Behaviors / 9 | Workflows / 3 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 18215915568 | 59 | 228 | 52 | 5 | 1 |
| 18216515804 | 9 | 225 | 55 | 4 | 0 |
| Requalified pair | 0 | 240 | 56 | 5 | 1 |

### What failed

V5's `resolved()` keyed a single row by domain. Replacing nine rows discarded earlier proof identities and dependency support before semantic review. A missing rule could invalidate a previously witnessed recipe. Simply pooling discoveries would also collide on local handles and trigger v5's duplicate-rule and duplicate-intent rejection.

Of 213 shared record IDs, 207 were byte-identical and six changed, including a derived cross-domain link. Ten exact repeats were inside the replacement set. The repair lost nine concepts, one illustration, four typed storage rules and the retry recipe. It gained 12 concepts. Five relationships and 18 citation identities disappeared. Twelve citations were added. No original essential gap closed.

### What survived

The [new contract](CLAIMS.md) preserved all 240 distinct records, including 216 primary concepts, 13 typed rules, nine illustrations and two recipes. The retry recipe counts toward the minimum. Construction and initialization form a separate nonessential recipe. All 13 relationship pairs and 257 citation identities survived. The 14 cited test locations passed current execution. The graph covers registration, configuration, lifecycle, recovery and communication. The storage mutation, covering flush, rejected barrier, new mutation for retry and ordered retry recipe retained their exact IDs and witnesses.

The census covers 59 packets, 515 exports, 16 typed conditions and every unit. There are 442 verified occurrences, 180 review-only and 758 rejected. Multiple proofs and abstentions count as occurrences. Zero records are human-approved. There are 299 symbols without a primary across 30 domains. Two packets only abstained. Both dom-text receipts contradicted their own primary with an abstention. That domain requires explicit exclusion unless repaired separately.

All ten ZIPs matched their GitHub digests. The pinned compiler rebuilt both plans, receipt envelopes, ledgers and candidates byte for byte. Original encrypted captures independently reproduced 59 and nine normalized receipts. Historical Luna metering was 446,912 + 74,299 input tokens and 37,245 + 7,736 output tokens. The two conservative estimates were 130,371 + 22,446 microUSD. Reconciliation added zero. Confirm realized charges in billing separately.

### Local acceptance

The full SDK suite and coverage rerun passed 1,210 tests. Factory passed 163 with private evidence enabled, knowledge passed 86 and the historical proposal harness passed 12. Examples, docs, type checks, resource stress, detached API and installed-package checks passed. A clean offline npm install of 1.16.1 exposed `not_generated` through CommonJS and ESM. Chrome passed 29 overlay and 72 component checks.

Synthetic controls exercised repeated repair, conflict, omission, replay order, invalidation, explicit supersession, interruption, mixed billing, failed promotion and packed positive consumers. Simulated answers to the four proposed requests could complete the graph in memory. Pending review still blocked promotion. Disposable version-only tests rejected absent or stale knowledge at 1.17.0. No real 1.17.0 package was qualified.

## Check the private archive

Use Node 24.22.3, a full Git checkout containing the owning commit, the unchanged SDK 1.16.1, lockfile and a built checkout. The archive is private and excluded from Git and npm. The historical candidate JSON digests are `8f7b1ec3676ca81a36f703da471661e4627791b9fd4bb7762884c5a4f42b7893` and `f8a08b35e42fdd74575d6798612c7d6fb6f4e69cd071902c1dc412caa590fef0`.

```sh
set -eu
umask 077
archive="$HOME/factory-private/claim-recovery-52689934551"
out="$archive/recovered-68e95f79"
digest=68e95f798e9c6950f9c80c1bb609df01b432339602eb74f07dc0c0c16e96a40b
(cd "$archive" && shasum -a 256 -c SHA256SUMS)
npm --offline run build
node scripts/manual/recover.mjs verify "$archive" "$out" "$digest"
FDO_KNOWLEDGE_ARCHIVE="$archive" npm --offline run test:factory
```

To derive from scratch use `node scripts/manual/recover.mjs derive "$archive" "$archive/new-review"` with a fresh output path. The recovery seal binds compiler files, the previous source, the exact historical envelope and current graph. It does not assert that an uncommitted change already has a Git revision. A changed implementation requires independent inspection and fresh verification. A changed SDK fails closed. The bridge requires the two pinned candidate ZIPs and their exact candidate.json files under each numeric run directory. Other archived files are verified when present. The [debug procedure](README.md#optional-debug-mode) remains separate.

## One proposed follow-up

| Packet | Outstanding proof |
| --- | --- |
| lifecycle | Both individual FDO_SDK rules exist. Proposals inserted an unsupported construction step. Require complete ordered resource lifetime. |
| render-on-load | The mounted-bindings rule had no resolved defineRenderOnLoadActions primary. It needs its exact declaration and witnesses. This affects boundary and teardown. |
| storage | The default-memory-store proposals lacked the required polarity or primary. Persistent write needs the StoreWithLifecycle declaration, witnessed PluginRegistry link and complete ordered steps. |
| ui-authoring-3 | The disabled-tab proposals failed relation, receiver or exact subject checks. Require mountTabs and its returned controller witnesses. |

Each of the three missing conditions has a different local owner. Storage also covers the missing persistent-write link. Only lifecycle can anchor the other missing workflow. The minimum is four requests. Quarantine alone cannot trigger spending. The wire instructions expose questions and available evidence, leaving outcomes, polarity and order to the model.

The draft uses [GPT-6.2 Sol](https://developers.openai.com/api/docs/models/gpt-6.2-sol), medium reasoning and [Standard global pricing](https://developers.openai.com/api/docs/pricing) checked December 30. Reserve up to USD 5 per million input tokens including cache writes, and USD 10 per million output tokens. The aggregate limits are 210,764 input tokens, 32,768 output tokens including reasoning, 120 seconds per request, 12 minutes overall and **USD 1.381500**. No automatic retry, redirection, model substitution or fallback. Verify project access, rates and absence of premiums before dispatch.

### After independent review and the implementation merge

1. Check the sole-maintainer [environment protections](README.md#before-enabling-live-dispatch). Confirm the new reviewed main checkout reproduces the seal. Review `candidate.json`, `census.json`, `requests.json` and `follow-up.json` privately. Copy the repair template and edit only the four decision fields, choosing `repair` individually if justified. Keep the originals intact.

```sh
node scripts/manual/decisions.mjs --repair "$out/candidate.json" > "$archive/reviewed-repair.json"
# Pause here for manual review and editing.
decisions=$(node scripts/manual/decisions.mjs --repair "$out/candidate.json" "$archive/reviewed-repair.json")
test "$decisions" = "$(jq -r .requiredDecisionsSha256 "$out/follow-up.json")"
```

2. Use authenticated GitHub Actions on main. The first hosted bridge must run while both candidate artifacts are available, before **2027-01-06 05:45 UTC**, and while these are still the two latest live runs. An expired or displaced predecessor stops the bridge. A local copy alone cannot authorize dispatch. Later validation and promotion use the embedded historical envelopes and repeat owning-revision replay. The mode `full` identifies the original baseline. The migration flag, source, digest and decisions are mandatory to restrict this run to four requests.

```sh
gh auth status
repo=anikitenko/fdo-sdk
revision=$(git rev-parse HEAD)
test "$revision" = "$(gh api "repos/$repo/git/ref/heads/main" --jq .object.sha)"
expires=$(($(date +%s) + 7200))
dispatch_residual() {
  gh workflow run knowledge-propose.yml --repo "$repo" --ref main \
    -f action="$1" -f mode=full -f migration=true -f debug=true \
    -f revision="$revision" -f source_run=52689934551 -f digest="$digest" \
    -f decisions="$decisions" -f model=gpt-6.2-sol -f reasoning=medium \
    -f rate=5000,10000,1381500 -f expires="$expires"
}
dispatch_residual preflight
```

3. Check the keyless run's public-context plan. For each preflight or live run set `run` to its actual numeric ID and compare the downloaded bytes with its own preflight log. Confirm the trusted public recipient fingerprint and expiry.

```sh
gh run download "$run" --repo "$repo" -n public-context -D "$archive/context-$run"
plan="$archive/context-$run/plan.json"
shasum -a 256 "$plan"
jq -e --slurpfile expected "$out/follow-up.json" --arg sha "$revision" --arg run "$run" \
  --argjson expiry "$expires" '
  .revision == $sha and .runId == $run and .profile.expires == $expiry and
  .debug == "6f013a397a33ded93cd46b39e2487bb68546720f1e093aaf78e6b0d528ce6df4" and
  .repair.candidateSha256 == $expected[0].inputs.digest and
  .repair.decisionsSha256 == $expected[0].requiredDecisionsSha256 and
  .inventorySha256 == $expected[0].inventorySha256 and .endpoint == $expected[0].endpoint and
  (.profile | del(.expires)) == $expected[0].profile and
  .packets == $expected[0].packets and .totals == $expected[0].totals' "$plan"
```

4. **Only with separate authorization for paid inference**, use `dispatch_residual live` once. Repeat step 3 for the new live run before approving its waiting job. Set `knowledge-proposals` variable `KNOWLEDGE_APPROVAL` to `<live run ID>:<live plan SHA-256>`, approve deployment and remove the variable after the job. Preserve usage, encrypted traces and artifacts. Never rerun a paid job. Consult [interruption handling](README.md) on failure. Stop if any gap remains.

## Separate snapshot review and release

On a successful original live run at the same main SHA, set `live` to its numeric ID and compare the SHA-256 below to the trusted validation log. Only proceed after full review of evidence, 9/9 behaviors and 3/3 workflows. A missing or pending decision blocks promotion. Rejecting a claim blocks the proposal. Explicitly exclude every rejected or review-only occurrence and every omitted domain. Review any supersessions separately.

```sh
gh run download "$live" --repo "$repo" -n unapproved-candidate -D "$archive/live-$live"
candidate="$archive/live-$live/candidate.json"
approved=$(shasum -a 256 "$candidate" | cut -d' ' -f1)
echo "$approved"
node scripts/manual/decisions.mjs "$candidate" > "$archive/decisions-$live.json"
# Pause for independent review and manual decisions.
review=$(node scripts/manual/decisions.mjs "$candidate" "$archive/decisions-$live.json")
gh workflow run knowledge-propose.yml --repo "$repo" --ref main -f action=promote \
  -f mode=full -f revision="$revision" -f source_run="$live" -f digest="$approved" -f decisions="$review"
```

The isolated promotion job replays validation, decisions, witnesses and compilation. Verify the reviewed-source hash and set `KNOWLEDGE_PROMOTION` in the separate `knowledge-promotion` environment to `<promotion run ID>:<live run ID>:<candidate SHA-256>`. Approve only the inspected PR creation and then clear the variable. The only proposed change is `scripts/knowledge/generated.json`. Require independent review, current main and passing CI. After merge, ordinary builds compile `dist/knowledge.json` offline.

Review the [paired evaluation](../knowledge/evaluation/README.md) separately before 1.17.0. In the normal release PR check the version, lockfile, manifest and changelog. Run `npm test`, `npm run build`, `node scripts/generate-knowledge.mjs --release` and `npm run verify:pack`. The release PR and pre-tag job require a current approved guide. The exact tarball must pass installed consumer and browser checks. The current 1.16.1 fallback is intentional and cannot qualify 1.17.0.
