# Operating the SDK Knowledge Factory

[SDK Knowledge Factory](../../.github/workflows/knowledge-propose.yml) is optional and dispatch-only. Any SDK build, test, pack or release can run without a provider credential. The [consumer contract](../../docs/SDK_KNOWLEDGE.md) defines the fallback. The [compiler guide](../knowledge/README.md) covers release checks and historical fixtures.

Start with the [December recovery and next dispatch](RECOVERY.md) for the two paid generations. The [claim contract](CLAIMS.md) also covers the earlier offline requalification and isolated pilot. Full and incremental workflows use `factory-v6` with `CLAIM_CONTRACT=claim-v2`. Use that value for local rehearsal and specify `REASONING` for live profiles. `claim-v1` selects historical v5. Omission and diagnostics select v4. Leave `migration` off except for the exact two-run bridge.

## Before enabling live dispatch

Require independent review of main, the compiler and all workflow code, action pins, dependencies, SDK excerpts, output schema and spending rules. Use fresh GitHub-hosted runners and restrict dispatch and environment administration to trusted maintainers. Protect main and require ordinary PR checks. Configure branch-only deployment to main, required reviewers and no bypass in **both** protected environments. For this single-maintainer repository, designate the maintainer as the environment reviewer and permit self-review so that the dispatcher can approve the waiting deployment. Keep spend approval and snapshot promotion separate. A solo deployment click is a maintainer decision. Arrange independent technical review separately. Keep live generation and 1.17.0 on hold until that review.

- `knowledge-proposals` holds the environment secret `OPENAI_API_KEY` for a restricted project and a temporary environment variable `KNOWLEDGE_APPROVAL`. Give this job read-only repository access. Leave `knowledge-mock` free of approval variables and secrets.
- `knowledge-promotion` holds only the temporary environment variable `KNOWLEDGE_PROMOTION`. Enable GitHub Actions to create PRs under repository settings. Only this job requests write access. It consumes one verified JSON file, without checking out or executing repository code.
- Leave these variables absent between runs. Never put keys or approvals in repository or organization variables, workflow inputs, artifacts or logs. Disable runner debug logging. Check artifact visibility, provider processing and retention terms, spend alerts, project limits, model access and the protection rules before dispatch. Leave live disabled if any check is uncertain.

## Offline rehearsal

See the [mixed-response results and release controls](INGESTION-REHEARSAL.md).

Use the pinned Node 24.22.3 toolchain, Bash, jq, sha256sum, a clean checkout and a fresh ignored `knowledge-candidates/` directory created by preflight. Run the following in a keyless shell from the SDK root.

```sh
set -eu
npm ci --ignore-scripts --no-audit --no-fund
npm --offline run build
npm --offline run verify:authoring-api
npm --offline run verify:knowledge
npm --offline test
npm --offline run test:factory
export REVIEWED_REVISION=$(git rev-parse HEAD)
export CLAIM_CONTRACT=claim-v2 GENERATION=full MODE=mock GITHUB_RUN_ID=1 MODEL='' RATE='' EXPIRES=''
node scripts/manual/factory.mjs preflight
export INPUT_DIGEST=$(shasum -a 256 knowledge-candidates/plan.json | cut -d' ' -f1)
node scripts/manual/factory.mjs mock
export RESULT_DIGEST=$(shasum -a 256 knowledge-candidates/responses.json | cut -d' ' -f1)
node scripts/manual/factory.mjs validate
```

Inspect the compact `candidate.json` as data. Its mock rows exercise the pipeline and cannot be promoted. The [mixed rehearsal](mixed-cases.mjs) injects an in-memory Responses transport into the protected runner. It checks all 59 current packets, mixed content, exclusion review, separately approved repair and a packed consumer. The [transaction tests](transport-cases.mjs) and [checkpoint tests](checkpoint-cases.mjs) cover ambiguity, timeout, refusal, overspend and recovery. They cannot verify model access, actual charges or provider compatibility.

## Optional Debug Mode

Debug is off by default. It adds private evidence to the existing mock, full, incremental, diagnostic and repair paths. It does not change the prompt, request budget, retry policy, validation decisions or promotion rules. Keep GitHub runner and step debug logging **off**. The factory's `debug` input is separate.

### Hosted capture

1. Once, outside the checkout, create a dedicated local key. Use a **new** directory and keep the PEM private. Store only the single base64 line printed by the last command as the GitHub Actions **repository variable** `KNOWLEDGE_DEBUG_PUBLIC_KEY`.

   ```sh
   umask 077
   mkdir "$HOME/factory-private" &&
     openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -out "$HOME/factory-private/debug.pem"
   openssl pkey -in "$HOME/factory-private/debug.pem" -pubout -outform DER | openssl base64 -A
   ```

2. Select **debug** on the usual keyless preflight. Verify `plan.debug` against the SHA-256 of the public key, printed locally by `openssl pkey -in "$HOME/factory-private/debug.pem" -pubout -outform DER | openssl dgst -sha256`. A hosted mock with debug enabled can rehearse encryption and download without provider access. For a separately authorized live run select **debug** again, verify the new plan and fingerprint and use the usual fresh protected approval. A changed key or toggle changes the plan digest. Missing or invalid hosted keys, or failure to initialize the encrypted destination, stop before sending.
3. Download the **knowledge-debug** artifact within one day even if collection failed. Extract the `.jwe` files together into `$HOME/factory-private/encrypted`. From the same reviewed checkout run the following with Node 24.22.3. Use a fresh output directory for each run.

   ```sh
   dir="$HOME/factory-private"
   node scripts/manual/factory-debug.mjs decrypt "$dir/encrypted" "$dir/debug.pem" "$dir/decoded"
   node scripts/manual/factory-debug.mjs replay "$dir/decoded"
   ```

Replay needs no key or network. It reprocesses the original bytes, metering and SDK validation in order using the saved inventory and preceding accepted rows. It checks the request hash, failure and disposition. Its compact output identifies the failed predicate and pointer. Inspect the corresponding private `000.json`, `001.json`, etc. for expected and actual values. Use `request.body` for the exact posted JSON object, including instructions and packet input. `responseBase64` holds original response bytes. `provider.texts` includes partial output text. Provider pointers are relative to the response and candidate pointers to the extracted JSON. An empty pointer refers to the root. A transport failure can have no response bytes. Replay checks the recorded transport outcome without opening a socket.

For local private capture set `KNOWLEDGE_DEBUG=true` before both commands in the keyless mock rehearsal, with no public key configured. Run `node scripts/manual/factory-debug.mjs replay knowledge-candidates/debug`. The new directory uses mode 0700 and files use 0600. Live dispatch still requires the protected workflow.

### Boundaries

Hosted capture writes only compact JWE files with fresh AES-256-GCM keys wrapped by RSA-OAEP-256. The private key never enters Actions. The shared context is capped at 16 MiB, each of at most 128 attempt files at 1 MiB before encryption. Request, response and candidate limits still apply. Oversized or interrupted streams can retain only a bounded prefix. The only response header values collected are the bounded provider request ID and a JSON content-type check. Credential reflections cause withholding and prevent exact replay. No raw exception messages enter traces. Treat decrypted data as sensitive, untrusted evidence. Keep it outside the repository and never upload it. Compare the trace plan hash to the approved run. Debug files are never direct recovery, promotion or release inputs. The separate keyless requalification lane can audit pinned original receipts and produce a fresh review artifact.

An abrupt runner loss can leave only a reservation or no upload. Reconcile usage before any independent future decision. Run 52592806782 reported 4,096 output tokens and `refusal-or-incomplete` on its second request. That evidence does not establish the failed predicate. The synthetic truncation and refusal cases are independent fixtures. Debug cannot reconstruct a historical reply or authorize another attempt.

## Single-domain diagnostic after independent review

Keep live spending on hold until separately authorized. A diagnostic is a new, paid experiment if dispatched live. It cannot resume a run, seed generation, approve a snapshot or authorize release.

1. In **Actions → SDK Knowledge Factory → Run workflow**, select main. Enter `action=preflight`, `mode=diagnostic`, `domain=ai-browser-sessions`, `revision=<reviewed 40-character main SHA>`, `model=<exact approved ID>`, `rate=<input nanoUSD/token>,<output nanoUSD/token>,<ceiling microUSD>` and `expires=<10-digit future Unix seconds within 24 hours>`. Leave `source_run`, `digest` and `decisions` empty. Only a single exact inventory ID is allowed. Leave `domain` empty in every other mode.
2. Review the keyless `public-context/plan.json` and `inputs.json` before they expire in one day. The latter contains the full inventory for symbol resolution. The plan seals that inventory and selects exactly one unchanged request. Compare its request SHA-256 against the corresponding v4 preflight at the same revision and model. V5 and v6 use distinct discovery prompts from diagnostics. For local reconstruction below use `GENERATION=diagnostic` and `DIAGNOSTIC_DOMAIN=ai-browser-sessions`. Validation includes the full symbol index but cannot assess collisions against other model responses that were never requested.
3. **Only with separate paid authorization**, dispatch `action=live` with the other inputs unchanged. Check the new run ID, plan, SHA-256, request identity, rates, expiry and maximum one request. Set the protected `knowledge-proposals` variable `KNOWLEDGE_APPROVAL` to `<new run ID>:<new live plan SHA-256>` and approve the waiting deployment. Clear it on completion or cancellation. The runner allows one POST, 45 seconds per request, a 60-second inference deadline bounded by expiry, the same token limits as full generation, and zero retries. No automatic follow-up occurs.
4. Download `domain-diagnostic/diagnostic.json` and `usage/ledger.json` within seven days. Compare the report SHA-256 to the job log and its plan and request hashes to the reviewed plan. Check `records[0].status`, `error` if present, and billing. A received control can succeed. Quarantine or hard rejection fails the job. No diagnostic dispatch uploads a replay checkpoint, domain response envelope or promotion candidate. If a runner is lost before upload, reconcile reserved spend manually. Never rerun an ambiguous attempt.

At commit `2012744`, offline reconstruction with `gpt-6-luna` and the illustrative historical rate triple `125,500,10000` produced 36,843 request bytes, 45,035 reserved input tokens, 4,096 output tokens and a 7,678 microUSD ceiling. Recheck current pricing and plan limits before authorizing anything. The browser packet offers zero typed behavioral questions and no test sequences. It supports declaration-backed concepts, abstentions and an illustrated reference to the exported launcher with one matching example citation. The [offline tests](checkpoint-cases.mjs) demonstrate this response without inventing behavioral guarantees. The current prompt includes a structured label grammar. Historical byte counts and approvals cannot be reused.

## First full generation after independent review

Use **Actions → SDK Knowledge Factory → Run workflow**, always on main. Record the exact lowercase 40-digit commit SHA from the reviewed head as `revision`. Leave `source_run` and `digest` blank for fresh generation. These fields identify the exact artifact for promotion or a separately reviewed continuation.

1. Dispatch `action=mock`, `mode=full`, `revision=<reviewed SHA>` and leave pricing fields blank. Review the full inventory, domain count, omissions, abstentions, validation and coverage. Stop on discrepancies.
2. Verify the exact [model](https://developers.openai.com/api/docs/models), [pricing](https://developers.openai.com/api/docs/pricing) and [Responses](https://developers.openai.com/api/reference/resources/responses/methods/create) compatibility for the project and tier. Require strict structured output, no tools, no truncation, explicit reasoning effort, exact returned ID and tier, one assistant text and numeric usage. For v6 use an approved model and the exact Standard global rates in [factory-plan.mjs](factory-plan.mjs). Verify them again before each dispatch. The three supported IDs are `gpt-6-luna`, `gpt-6.1-terra` and `gpt-6.2-sol`. Choose `reasoning=low`, `medium` or `high`. Only Luna accepts `none` in this contract. A reasoning response may include a single opaque reasoning item before the message. No probe, alias substitution, fallback model or price lookup occurs. An exact ID alone cannot establish immutable model weights.
3. Dispatch `action=preflight`, `mode=full` at that revision. Set `model` to the exact reviewed ID. Set `rate` to three comma-separated positive integers in the order `inputNanoUsd,outputNanoUsd,maxRunMicroUsd`. Multiply each upper USD price per million tokens by 1,000 and round up. Account for cache writes, surcharges and the longest input. Assume no cache discount. One USD is 1,000,000 microUSD. Set `expires` to a 10-digit Unix timestamp in seconds within 24 hours, leaving enough time for review and the run. There is no price default. The upper input and output rates in nanoUSD per token are respectively `250,500`, `2500,5000` and `5000,10000` for the three models above. Stop for changed rates or applicable premiums. This action cannot post to the provider.
4. Review the `public-context` artifact. Check the exact SDK commit, plan, packet hashes, evidence snippets, omitted samples, model, rates, limits, expiry and ceiling. Ensure every transmitted excerpt is safe to disclose. The plan lists every request hash. To inspect the exact requests locally, use the snippet below. Never commit these files.
5. With authorization to start a paid run, dispatch `action=live` with the same `mode=full`, revision, model, rate and expiry. Leave the protected `propose` job waiting. This run has a **new** run ID and plan digest. Inspect this run's plan again, compare the packet and request hashes to the dry run, and check the SHA-256 of the downloaded `plan.json` against the trusted preflight log.
6. Before deployment approval set `KNOWLEDGE_APPROVAL` in `knowledge-proposals` to `<live run ID>:<this run's plan SHA-256>`. The named reviewer checks the binding and remaining time and approves the waiting deployment. Remove the variable immediately when `propose` ends, fails or is cancelled. Cancel the job to revoke active authorization. Runner environment variables are fixed for that job.
7. Check the usage ledger and reconcile billing, including any interruption. Review the independent validation output. A completed collection produces an unapproved artifact with status `unapproved` or `quarantined`. Proceed to separate promotion only for a successful original run on unchanged main.

To reconstruct the exact requests offline before approval, place the two regular files from this trusted run's `public-context` artifact under `knowledge-candidates/` in a clean checkout at the reviewed commit. Set `CLAIM_CONTRACT=claim-v2`, `REVIEWED_REVISION`, `GENERATION=full`, `MODE=live`, `GITHUB_RUN_ID`, `MODEL`, `REASONING`, `RATE` and `EXPIRES` to that run's inputs. Run before expiry. This prints hashes and sizes only. Inspect the requests locally in a debugger if needed.

```sh
node --input-type=module <<'NODE'
import assert from "node:assert/strict";
import fs from "node:fs";
import { makePlan } from "./scripts/manual/factory-plan.mjs";
import { hash } from "./scripts/manual/proposal-contract.mjs";
const read = file => fs.readFileSync("knowledge-candidates/" + file, "utf8");
const { plan, requests } = makePlan(JSON.parse(read("inputs.json")), process.env);
assert.equal(JSON.stringify(plan), read("plan.json"));
for (const {domain, body} of requests) console.log(domain, hash(body), Buffer.byteLength(JSON.stringify(body)));
console.log(hash(plan), plan.totals);
NODE
```

For later maintenance use `mode=incremental` with a previously approved source. Selection includes changed packets and dependent projected recipes whose required rules need replacement. It retains other unchanged evidence and provenance. A zero-request selection refuses to spend. Skip generation if all evidence is current. Use full regeneration for removal-only changes that need reconciliation, or for a new baseline. Re-review all joins, stale and removed claims.

## Separate candidate approval and PR

Inspect [review-only discoveries](../knowledge/README.md#behavioral-verification-and-discoveries) in `report.units` (`report.discoveries` in v4). Review-only units require explicit exclusion from distribution. Keep promising observations and alternative vocabulary with their original evidence for separate review. The promotion and generated release gates run the cited Vitest suites in the current checkout and require passing results at the actual assertion locations.

1. The maintainer opens the successful validation job on the trusted main run. Download `unapproved-candidate` and compare **the raw candidate.json SHA-256**, not the ZIP digest, with the trusted validation log. Require current main, original run attempt, live profile, expected model and matched plan. Inspect the entire candidate, evidence selectors, citations, reconciliation, omissions, additions, changes, removals, abstentions, unresolved risks and unsupported domains. Require precise scope and executable checks for behavioral claims. Automated schema and identity checks cannot establish semantic truth. Reject weak, contradictory or unsafe output. Never execute response content.
2. Require `report.executionComplete` and `report.mechanicallyValid`. Investigate every exclusion when `report.semanticallyValid` is false. Require [essential coverage](../knowledge/README.md#minimum-useful-coverage). Check the required behavior IDs, ordered compositions and actual assertion bodies. In a trusted checkout, run `node scripts/manual/decisions.mjs candidate.json > decisions.json`. Inspect every record in `report.preview` against its evidence and the host contract. Set its corresponding decision in `decisions.json` to `accept` or `reject`. A rejection blocks promotion. Check the receipt owners, including any inherited from earlier approvals. Review each same-packet replacement or removal in `claimReview.superseded` and explicitly choose `supersede` only if justified. In `claimReview.units` confirm each verified unit with `accept` and each rejected or review-only unit with `exclude`. Keep the JSON compact or indented with two spaces. For a mixed collection, verify every omitted domain against `report.coverage.excluded`, the original receipt and the gap report. Set its decision to `exclude` only if the omission is acceptable. Missing or pending exclusions block promotion. Leave the original candidate untouched. Run `node scripts/manual/decisions.mjs candidate.json decisions.json` to check every row, hash and approval. Retain the decision file for audit. Use its printed digest for the next step.
3. After explicit approval dispatch `action=promote` with `revision=<same SHA>`, `source_run=<live run ID>`, `digest=<approved candidate.json SHA-256>`, `decisions=<printed decision digest>`. Leave model, rates and expiry blank. Generation mode comes from the artifact. The read-only job verifies the original workflow and conclusion, independently reconstructs inputs, re-meters responses, replays validation and compiles the exact proposed source. No promotion uses a provider key.
4. Inspect the `reviewed-source` artifact, its full claim decision list and log hash. Before approving the waiting `knowledge-promotion` deployment set `KNOWLEDGE_PROMOTION` there to `<promotion run ID>:<live run ID>:<approved candidate.json SHA-256>`. Approve only the reviewed deployment and remove the variable immediately after completion or cancellation.
5. Only a new `knowledge-update/<live run ID>` branch can be created. A fixed Git tree adds the regenerated `scripts/knowledge/generated.json` to the reviewed commit. No downloaded patch or model path is applied. Existing branch creation fails. Review prior closed PRs for duplicate use of a deleted branch. If branch creation succeeds but PR creation fails, inspect the orphaned branch before any manual recovery. The workflow never updates main, merges, tags or publishes.
6. Require a current base and normal SDK checks on the exact PR head. For a workflow-token-created PR, use GitHub’s separate **Approve workflows to run** button when shown. Review the proposed code first. Check that ordinary CI, including `test:factory`, actually runs and passes. This approval permits CI execution only. It does not approve spending, accept the guide, or authorize merge. Keep the existing token and normal required checks. No extra credential is needed for this click. If main moved, reject the stale promotion. Only reviewed, merged source enters ordinary offline release compilation. Hold the first feature release until the independent generation, installed package and evaluation reviews have passed.

## Budgets and failure handling

- The digest covers the endpoint, model, revision, run ID, mode, previous snapshot, source and contract fingerprints, packet and request identities, rate quote, expiry, request limits and totals. There are at most 128 serial requests, one per selected packet. Each serialized HTTP body is at most 57,344 bytes. The conservative input estimate is one token per byte plus 8,192 for framing, at most 65,536. The output limit is 4,096 tokens with no reasoning or 8,192 including reasoning for the other efforts. Each HTTP response is capped at 65,536 bytes and candidate data at 24,576 bytes.
- Reserve each request's ceiling before sending. Compute microUSD by rounding up `(estimatedInputTokens × inputNanoUsd + outputTokenLimit × outputNanoUsd) / 1000` per request. Reject estimates above USD 1 per request, the supplied run ceiling, or USD 25 per run. The run also reserves finite token totals. These are client-side admission checks. Actual tokens and billing are determined by the provider. Compare ledger counts and estimates with the project invoice. A timeout or missing usage means unknown spend.
- The dependency-free runner rechecks the exact plan, approval binding, remaining budget, expiry and remote main before sending. The read-only GitHub token is scoped to a separate head check. One HTTPS POST per selected domain, no redirects, zero retries, exclusive attempt marker, 45 seconds per attempt with no reasoning or 120 seconds otherwise. V6 repair has a 12-minute run deadline. Ordinary generation has 60 minutes. Expiry can shorten either. Stop on source or packet identity drift, ambiguous completion, invalid usage, timeout, refusal, malformed provider envelopes, internal integrity failures or exceeded limits. Already accepted work remains intact. A force-stopped runner may fail to upload its last checkpoint.
- The seven-day `usage` ledger holds bounded metadata with attempted domains, statuses, usage where available and hashes. Only completed, bounded, metered receipts and their reviewable candidates form the one-day `domain-responses` artifact. No raw provider headers or provider error bodies are stored. An incomplete review may produce rejection details but cannot pass promotion. The seven-day `unapproved-candidate` artifact binds the full plan, normalized responses, accounting and review. Preserve required audit material outside npm and the checkout before expiry.
- A completed response envelope can be validated again **offline only**. In a clean checkout at the reviewed commit, rebuild the SDK, restore the regular `responses.json` under a fresh `knowledge-candidates/` directory and set `INPUT_DIGEST` and `RESULT_DIGEST` from trusted job logs. Restore `MODE`, `GENERATION`, `GITHUB_RUN_ID` and `REVIEWED_REVISION`. Run `node scripts/manual/factory.mjs validate`. This spends nothing and cannot turn a failed Actions run into a promotable run. Never retry an ambiguous paid attempt. A new dispatch needs a fresh plan, rate verification and approval.

## Completed receipts and content quarantine

The [transport](proposal-transport.mjs) requires a single completed assistant message, the reviewed model and tier, bounded bytes and exact usage within the reserved limits. An ambiguous provider transaction stops the run. The [collector](factory-receipts.mjs) then treats the inner text as untrusted data. It never runs model output. Each completed slot is billed once and receives one disposition.

| Ledger status | Retained for review |
| --- | --- |
| `received` | A normalized candidate with evidence and a candidate digest |
| `abstained` | An explicit abstention with the affected symbol IDs |
| `quarantined` | A reason, phase, schema-relative JSON Pointer and digest of the withheld text |

Malformed or noncanonical JSON, foreign schema references, withheld content and size failures isolate the packet. V5 and v6 retain a normalized discovery receipt and the original text digest for bounded schema-valid replies. The validator isolates missing evidence, conflicting claims, invalid terminology and their dependents in `report.units`. The status and semantic flags describe the projected domains. Check `counts.units` separately even when no domain is quarantined. The original request manifest stays fixed. Each remaining independent slot still needs the original authorization, current main, remaining budget and unexpired deadline. No request receives any previous output. A mismatched domain identity, unexpected validator exception or failed checkpoint write stops collection.

`domain-diagnostic/diagnostic.json` is capped at 5 MiB. Match its packet and request hashes to the reviewed plan. Its records contain only trusted slot identifiers, usage, hashes, statuses and validator metadata. They omit model-authored handles, labels, source excerpts and candidate bodies even for successful controls. An empty pointer identifies the root. A rejection's `textSha256` hashes the JSON serialization of the inner text string. The discarded content cannot be recovered or reinterpreted from that digest. Preserve the original trusted artifact hashes, receipts, ledger and review files together.

Successful collection can have `executionComplete=true`, `mechanicallyValid=true` and `semanticallyValid=false`. The validator independently checks every retained candidate against the SDK, re-meters every receipt and verifies the closed metadata of discarded rows. Review `report.rejected`, `coverage.domains`, `coverage.excluded`, `coverage.gaps`, `quality.gaps` and pending discoveries. Quarantined packets and unverified discoveries supply no claims, links or essential coverage. A successful job grants no approval. Every claim and exclusion requires a separate maintainer decision bound to the immutable candidate. The source seal includes the exclusion decision digest and the installed v2 guide retains its claim-only decision digest.

## Repairing a completed collection

Repair is optional and incurs no automatic request. Missing required behavior or workflow coverage blocks first release even with signed-off exclusions. To review the smallest eligible set on the same revision, download the latest successful original live generation artifact, check its log digest and replay it in the same built checkout.

```sh
node scripts/manual/decisions.mjs --repair candidate.json > repair.json
# Review the selection and set each intended domain decision to "repair".
node scripts/manual/decisions.mjs --repair candidate.json repair.json
```

V6 selects only packets needed to fill missing conditions, evidence links or ordered workflows. An unrelated quarantine requires review and never triggers a paid request by itself. Check every packet, required declaration, witness list and link. Resolve any blocked obligations before spending. The decision binds the candidate digest and the exact original plan and receipts. Pending, omitted or extra domain decisions fail. Keep the decision file and original bytes. An already complete, clean collection has no repair plan.

For a keyless preflight, supply the original mode and revision, the separately reviewed model and reasoning effort, `source_run`, original candidate `digest`, the printed repair `decisions` digest, a fresh run ID, quote and expiry. For local rehearsal place the immutable file at `knowledge-candidates/previous/candidate.json` and use the corresponding environment variables `GENERATION`, `MODEL`, `REVIEWED_REVISION`, `SOURCE_RUN`, `APPROVE_DIGEST`, `DECISIONS_SHA`, `GITHUB_RUN_ID`, `REASONING`, `RATE` and `EXPIRES` with `MODE=live` and the **preflight** command only. Review the residual packet list and totals. Any later paid execution requires its own run-specific plan digest and protected spend approval. A diagnostic, mock, failed generation or stale predecessor cannot supply this candidate.

The repair plan binds the previous artifact and includes the original receipts for offline replay. Only the listed SDK packets are sent. Every verified applicable claim survives omission, abstention and unrelated rejection. All receipts retain their own run, model and pricing. V6 reports the dispatch in `accounting`, previous generations and resumed slots in `retainedAccounting`, and the sum in `cumulativeAccounting`. Recheck the entire merged graph, changes, remaining gaps and behavior witnesses. The new candidate needs fresh claim and exclusion decisions. A repair decision cannot promote it.

## Auditing and continuing an interruption

Each attempted slot is recorded before opening a socket. Each completed response occupies one ordered slot, received, abstained or quarantined. All consume budget. Audit reconstructs membership, disposition, diagnostic, candidate digest and accounting from the ordered prefix. A resumed plan identifies previously consumed slots as `reused` or `quarantined`. An attempted slot with no usable receipt is `blocked`. Only `request` slots are unsent. Prior quarantine decisions remain in effect. A completed collection needs the same independent review as a fresh run. The runner atomically replaces a bounded `checkpoint.json` (5 MiB) containing the plan, accounting ledger and normalized completed responses. It attempts to upload `interrupted-checkpoint` for seven days on failure or cancellation. If the runner disappears before upload, stop and reconcile costs. No checkpoint means no continuation.

1. Download the artifact from the interrupted live dispatch. Check the raw file SHA-256 against its trusted job log. Inspect the ordered slots and hashes. The ledger reports actual usage where available, the corresponding rounded estimate, cumulative reserved tokens and microUSD for attempted slots, uncertain reservations, and the ceiling for unattempted work. An ambiguous attempt remains fully reserved even when its estimated charge is unknown. Keep the original logs and check project billing.
2. To audit offline, use a fresh, keyless checkout at that commit and the same build as above. Put the file at `knowledge-candidates/previous/checkpoint.json`. Set `SOURCE_RUN` to the prior run ID, `APPROVE_DIGEST` to the checked file hash, `GITHUB_RUN_ID` to a fresh decimal rehearsal ID, `MODE=live`, and the exact prior `REVIEWED_REVISION`, `GENERATION`, `MODEL` and `REASONING`. Leave migration off on continuation, even for interrupted repairs. Set fresh `RATE` and `EXPIRES` for the remaining requests and run `node scripts/manual/factory.mjs preflight`. This action never connects to the provider. Recheck the prior plan, usage, evidence and normalized responses. `plan.resume.blocked` lists attempted slots without a usable result. The residual totals count only the unsent suffix.
3. A timeout, HTTP 429, provider error, mismatched packet identity or uncertain completion blocks further live continuation. Never retry that slot or promote an incomplete run. The same applies to any stale packet, changed model, revision or previous source, failed audit or missing checkpoint. Reconcile the incident before considering any independent future rebuild.
4. If interruption occurred **between** requests with an intact verified prefix and remaining work, dispatch `action=preflight` with `source_run` and `digest` from step 2 and the reviewed inputs. Use the latest interrupted live run for this exact workflow and main commit. The workflow rejects a stale predecessor, incomplete visible dispatch history or more than four continuations. No more than 100 dispatches on the same commit can be inspected for this guard.
5. After review dispatch `action=live` with those same inputs. Require the usual new run-specific plan digest, protected approval, expiry and residual ceiling. Previously sent requests are skipped. Each reused response keeps its original model, run, plan and pricing, and the new plan binds the exact predecessor checkpoint. Review and promotion use only a complete, independently replayed artifact from a successful new run. Historical attempts, including failures, remain separately auditable.

## Historical failure on main at 5ebd133

[Run 52572609318](https://github.com/anikitenko/fdo-sdk/actions/runs/52572609318) reported one provider response for `ai-browser-sessions`, 9,003 input and 1,743 output tokens, and an estimated USD 0.001997. The runner stopped with `invalid-domain-claim` and category `contradict`. The other 58 packets were unsent. The prior code rejected the prefix before appending the normalized row. The exact assertion is unknown. The [synthetic regression](checkpoint-cases.mjs) deliberately claims and abstains on the exported browser launcher. It is not a reconstruction.

Preserve the original logs, approval history and any surviving artifacts byte-for-byte in the restricted historical archive. Record their original hashes and reconcile usage with billing. Do not alter the old checkpoint, reuse the approval, rerun the job or request a 58-packet continuation. There is no recoverable first candidate. The historical `factory-v3` protocol changed continuation rules. Current review and repair reject those older plans. Continuation and repair cannot switch contract versions.

## Historical failure on main at 2012744

[Run 52579002981](https://github.com/anikitenko/fdo-sdk/actions/runs/52579002981) reported one response for `ai-browser-sessions`, 9,003 input and 1,808 output tokens and an estimated USD 0.002030. Request SHA-256 was `143c594b6debf3661d3c1d400f539e71b44370dbe168d1ab4ae14f1fdab58040`. The runner reported `invalid-domain-claim` with an empty response prefix and 58 unsent packets. The precise claim is unknown. Preserve both historical runs unchanged. Neither approval nor checkpoint authorizes another request. Review the offline reproducer and the single-domain procedure above before considering a new spending decision. A full run needs its own separate review and authorization.

## Historical diagnostic 52585078796

[Run 52585078796](https://github.com/anikitenko/fdo-sdk/actions/runs/52585078796) returned one completed, metered `ai-browser-sessions` response. The old validator reported `unsafe-label`, phase `authority`, pointer `/aliases/0/terms/0`, claim ID `inspect-before-launch`. The alias text was withheld. The triggering word or phrase is unknown. The synthetic labels in the rehearsal exercise the current contract. They do not reconstruct the response. Preserve the diagnostic and its original records unchanged. It cannot seed a recovery, repair or approval.

## Historical pilot

The earlier curated and two-topic proposal workflow is archived for comparison. Its grammar, recipes and [decision record](../knowledge/provenance/52512319958.md) never seed generated knowledge.

### Hosted solo-maintainer smoke

On 2026-12-29, [run 52512319958](https://github.com/anikitenko/fdo-sdk/actions/runs/52512319958) completed preflight, one direct `gpt-6-luna` request and independent automated validation for `draft-v1` / `frontend-lifecycle` on main at `140230df214ea8e12d5a698459ee7766f442df7b`. The result was `unverified-needs-human-review`. The [maintainer decision](../knowledge/provenance/52512319958.md) was separate.

The historical rate triple `125,500,10000` meant 125 nanoUSD per input token, 500 nanoUSD per output token and a 10,000 microUSD admission ceiling. These values applied only to that quote and are **not defaults**. The maximum estimate was `(49,152 × 125 + 1,024 × 500) / 1,000 = 6,656` microUSD. Reported usage of 3,861 input and 350 output tokens gave a rounded estimate of 658 microUSD. Only project billing establishes the actual charge.

Earlier runs [52507722126](https://github.com/anikitenko/fdo-sdk/actions/runs/52507722126) and [52511807252](https://github.com/anikitenko/fdo-sdk/actions/runs/52511807252) had an empty `KNOWLEDGE_APPROVAL`. The [transport check](proposal-transport.mjs) rejected both before the provider POST. A failure after sending can still incur charges.
