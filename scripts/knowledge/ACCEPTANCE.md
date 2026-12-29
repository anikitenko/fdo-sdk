# Knowledge Factory local acceptance record

These results cover the uncommitted correction on top of `eeb18adf9d9d49db1d745dd957d5092efed7c165`, SDK 1.16.1, Node 24.22.3 and Chrome 159.0.8154.113. They authorize no spending, promotion, tag or publication. The actual source remains [not_generated](generated.json). All generated examples in these checks came from disposable test doubles.

## Focused follow-up

| Condition | Reproduction | Production path checked |
| --- | --- | --- |
| Evolving SDK fixtures | The old factory suite on a tree already using `drainQueue` passed 29/30. The #106 no-op version change was masked by different build bytes in one layout. A common temporary parent reproduced the identical-hash failure at 29/30 on #106. | [Factory tests](../manual/factory-cases.mjs) assert a real version change, derive the next patch and rename the resolved queue declaration and its references. |
| Recoverable release | Both new tests failed against the old workflow. A moved main blocked the pending ancestor and an existing tag bypassed recovery. | [Stateful tests](release-cases.mjs) run the same [reconciler](../reconcile-release.mjs) as the workflow with simulated GitHub and npm responses, real archive bytes and persistent test state. |
| Witness applicability | Replacing a throw with a silent return broke the executable test while the old inventory still offered the throw outcome. | [Inventory cases](inventory-cases.mjs) run original, contradictory and updated test/implementation pairs. Updated behavior reaches review without satisfying the old requirement. The synthetic positive approval ran 15/15 cited tests across eight files. |
| Open discovery | The old provider schema rejected a real selection-after-destroy observation and two alternative labels as malformed. | [Acceptance cases](acceptance-cases.mjs) cover the sequence, terminology and an additional two-step storage composition. [Transport tests](../manual/checkpoint-cases.mjs) demonstrate that a valid suggestion allows the next request. These proposals cannot modify the approved graph. |

The isolated release tree used the package, lockfile, manifest and changelog delta from PR #106 at `03b278486a62dea730c9ae5e0cd308d8b49ec000`. The renamed tree changed both occurrences of the private writer in `src/StoreJson.ts`. SDK coverage on all three trees was identical. The real 1.17.0 pre-tag command rejected the ungenerated artifact. No release API was invoked.

| Local tree | Build | SDK tests | Knowledge tests | Factory tests |
| --- | --- | ---: | ---: | ---: |
| Baseline 1.16.1 | Passed | 1,210/1,210 | 86/86 | 38/38 |
| Actual #106 delta, 1.17.0 | Passed | 1,210/1,210 | 86/86 | 38/38 |
| 1.16.1 with the queue callback already renamed | Passed | 1,210/1,210 | 86/86 | 38/38 |

To reproduce the version regression, apply the four release metadata changes to a disposable copy of the patched tree. Use the same parent directory for the checkout and `TMPDIR` and the same dependency location for both builds. Run the gates below there. In another copy start with the private callback renamed, rebuild and run the same gates. The old hash-only assertion could pass accidentally with different dependency layouts. The replacement asserts the version itself changed before checking package identity.

## Counterexamples

The initial acceptance run had 14 failing tests and one passing positive control. Follow-up tests exposed six more failures in public receipt validation, labels and recipe order. The release, inventory, recovery and judge suites were also exercised against the earlier implementation. These are overlapping reproductions, so there is no combined count of distinct bugs.

| Finding | Before | After and executable evidence |
| --- | --- | --- |
| P0 adequacy | 59 responses, 58 abstentions, one concept named “the”, no rules or recipes and 514 uncovered symbols could pass | The run remains inspectable and mechanically valid. It has zero accepted claims. Promotion, first release and evaluation refuse it. [Acceptance cases](acceptance-cases.mjs) and [quality contract](../lib/knowledge-quality.mjs) |
| P0 behavioral truth | Citations allowed persistent memory, disabled selection, successful failed barriers, one permission and asynchronous init | Scoped positive and negative outcomes require the matching implementation and executable assertions, with individual decisions before acceptance. Inversions and changed assertions fail. [Acceptance cases](acceptance-cases.mjs) |
| P1 expressiveness | Missing spans obscured JSON save and flush, both grants, init and pagehide. Type-only and controller receivers were conflated | Extraction follows declarations and returned controllers. Typed store operations are allowed on instances. Invoking a type-only export is rejected. [Inventory cases](inventory-cases.mjs) |
| P1 release | Wrong tag convention and no shared pre-tag identity | [Workflow cases](release-cases.mjs) exercise dispatch, moved main, component tag races, tarball substitution and maintenance. The local PR #106 tree at `03b278486a62dea730c9ae5e0cd308d8b49ec000` with this patch built 1.17.0 and failed pre-tag review as expected. The [promotion test](../manual/factory-cases.mjs) also rebinds a reviewed synthetic snapshot. |
| P1 optional generation | Renaming the private queue helper broke extraction. A follow-up regression also caught a mock dependent on the old spelling | The actual `pump` to `drainQueue` mutation invalidates 7/59 domains and leaves 52 unchanged. The SDK falls back to empty stale guidance. The rehearsal remains usable. A stale 1.17.0 fails and 1.17.1 maintenance can use fallback. [Inventory](inventory-cases.mjs) and [promotion](../manual/factory-cases.mjs) |
| P1 evaluation | Three broken answers passed. Guide references lacked authority | All three fail on the intended checks in Chrome. A non-actionable freeze fails. Both arms include the same 26 authoritative declarations. [Shift Handoff cases](evaluation/evaluation-cases.mjs) |
| P2 installed reader | A wrong schema digest, broken package binding, invented symbol and dangling links escaped validation | Corruptions in a real packed guide installed into an isolated package directory yield authoring-only fallback. Tests also alter the physical package, schemas and manifest. [Reader cases](acceptance-cases.mjs) |
| P2 interrupted runs | No durable response prefix. An invalid first candidate allowed later spending | Persist each reservation and normalized response. Delay, HTTP 429, expiry, first-response rejection, interruption before request 59 and loss of reply 59 are covered. Only an unsent suffix can receive new approval. [Recovery cases](../manual/checkpoint-cases.mjs) |
| Ordinary CI | Factory suite absent | [CI](../../.github/workflows/ci.yml) runs the offline factory suite. A sole maintainer may need the separate **Approve workflows to run** click for token-created PRs. Preserve required checks. |

## Local gates

Run in a trusted checkout with locked dependencies and a local Chrome executable. The install rehearsal requires a populated offline npm cache.

```sh
npm --offline run test:coverage
npm --offline run test:examples
npm --offline run test:stability
npm --offline run build
npm --offline run verify:docs
npm --offline run verify:types:local
npm --offline run test:knowledge
npm --offline run test:factory
FDO_RELEASE_OFFLINE=1 npm --offline run verify:pack
```

- SDK passed 1,210/1,210 tests in 84/84 files. Coverage was 4,498/4,831 statements, 3,397/3,843 branches, 1,002/1,063 functions and 3,677/3,853 lines. Resource stress completed three sessions.
- Final knowledge tests passed 86/86, including 30/30 acceptance cases. Factory passed 38/38 across 11 evaluation, 11 release, eight checkpoint and eight generation cases. Historical proposal self-tests passed 12/12. Local workflow verification parsed three workflows and syntax-checked 52/52 shell blocks. GitHub dispatch, permissions and remote release operations remain untested.
- The 1.16.1 tarball SHA-256 was `a4e313e4aa7367953f6c0376b7cae17bc0db53590deff98aae2926a0911fbf4c`. All 166/166 entries matched the workspace. The 621-byte v2 guide had no snapshot or records. A fresh offline npm install added 42 packages, fell back to 515 authoritative symbols and passed 29/29 overlay and 72/72 component checks. The synthetic generated archive SHA-256 was `2d162030b358692d1ba42906ed71dfe3081df4717e418ae4c3f056079e4c07fa`. It also matched 166/166 entries, installed 42 packages and passed 101/101 Chrome checks. Both archives passed 9/9 detached authoring checks. The Git dependency required anonymous HTTPS resolution with credential helpers disabled. Both installs used npm offline mode and no overrides.
- The [mock baseline](README.md#offline-baseline-on-1161) covers 9/9 required behaviors and 3/3 compositions. Only 7/59 domains have actionable rules and 352/515 symbols still lack a primary concept. All 77 proposed claims are pending in the unapproved report. The promotion simulation records separate synthetic decisions in a disposable checkout only.
- Both trusted [Shift Handoff controls](evaluation/README.md) passed 18/18 with zero unexecuted. The guide-on request contained 23 record IDs and 39 citations. Request sizes were 19,594 bytes off and 42,452 bytes on. No AI improvement was measured.

## Mock accounting

At synthetic rates of 125 and 500 nanoUSD per input and output token, the 59-request plan bounded 2,383,913 input and 241,664 output tokens. Each completed double reported 1,000 input and 600 output tokens. These figures are simulated and carry no pricing or billing claim. Actual provider requests and spend were zero.

| Stop point | Completed usage estimate in microUSD | Cumulative reserved ceiling in microUSD | Result |
| --- | ---: | ---: | --- |
| Invalid first response | 425 | 7,679 | Reject and stop before request two |
| Before sending request 59 | 24,650 | 412,484 | Audit 58 responses and review a new one-request plan |
| Reply 59 lost | 24,650 | 418,849 | 6,365 uncertain, no replay or promotion |

Proceed to independent re-review. The only recommended hosted exercise is the [keyless full mock](../manual/README.md) on a reviewed main revision. Live generation, live evaluation and release 1.17.0 remain on hold.
