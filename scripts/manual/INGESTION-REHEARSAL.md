# Knowledge Factory offline rehearsal

**2026-12-29 · Offline checks passed. Live spending and release remain on hold.**

The controls demonstrate collection, repair and release binding with synthetic data. A real release still requires a reviewed live artifact, maintainer decisions and the existing release checks.

The working tree based on `e899933cbf3e98db44181b545887acef4a036758` used the SDK inventory of 515 public symbols and 59 packets. The [rehearsal](mixed-rehearsal.mjs) exercised the protected runner, Responses parser, metering, checkpoint writer, independent replay, review and executable behavior checks. A local in-memory HTTP double supplied synthetic responses and a fixed head. The reviewer decisions were test data. No provider, repository service or registry received a request.

## Collection

All 59 serialized requests matched the reviewed manifest in order, once each. The simulated provider returned 59 bounded completed receipts. Of these, 51 contained reviewable proposals, one was an explicit abstention and seven were quarantined. There were no retries, unknown costs or unsent slots. The original unapproved artifact held 70 pending claims and no accepted claims.

| Synthetic packet | Rejection | Candidate pointer |
| --- | --- | --- |
| ai-desktop-sessions | Unknown alias target | `/aliases/0/ruleId` |
| ai-operations | Foreign evidence ID | `/concepts/0/evidence/0` |
| ai-tooling | Missing exact declaration | `/concepts/0/symbolIds/3` |
| atomic | Contradictory abstention | `/concepts/0/symbolIds/0` |
| blueprint-icons | Instruction outside the label grammar | `/aliases/0/terms/0` |
| capabilities | Additional property | Root |
| clipboard-tooling | Invalid candidate JSON | Root |

The browser packet accepted data-only terminology. A storage alias set and a new controller observation remained pending and unverified. Neither appeared in the approved source or installed guide. No rejected candidate text survived in the artifacts. These constructed cases do not identify the withheld alias from diagnostic run 52585078796.

| Synthetic accounting | Requests | Input tokens | Output tokens | Reserved microUSD | Estimated microUSD |
| --- | ---: | ---: | ---: | ---: | ---: |
| Original collection | 59 | 59,000 | 35,400 | 428,625 | 25,075 |
| Separately authorized repair | 7 | 7,000 | 4,200 | 49,523 | 2,982 |
| Combined | 66 | 66,000 | 39,600 | 478,148 | 28,057 |

The fixture used 125 then 126 nanoUSD per input token and 500 per output token. Costs round up per request. The [transaction](transport-cases.mjs), [factory](factory-cases.mjs) and [checkpoint](checkpoint-cases.mjs) tests separately stopped on ambiguous, oversized, incomplete or over-budget transactions, expired or invalid approval, source and packet drift and attempted slots without trusted receipts. A lost reply to request 59 left its full reservation uncertain and prohibited retry.

## Two independent review controls

- **Explicit exclusions** preserved 52 rows, including the abstention, and approved 70 claims in an isolated checkout. Omitting even one exclusion decision or approving only the claims failed. All seven excluded packets remained absent from the guide. A separate essential storage abstention blocked approval and produced a one-packet repair plan.
- **Targeted repair** kept those 52 original rows and their provenance byte-for-byte. It sent only the seven quarantined packets under a new decision, run, digest, ceiling and approval. The original candidate remained unchanged. The repaired guide passed all nine essential behavior groups and three ordered workflows with 58 concepts, 16 rules, three recipes and 198 citations. A further interruption control retained two repair receipts and sent only the remaining five under fresh approval.
- **Coverage limits** remained visible. The repaired fixture had seven actionable domains and 352 symbols without a primary concept. A valid release control establishes the minimum coverage contract. It does not establish exhaustive SDK documentation, real model quality or live compatibility.

The decision and promotion CLIs compiled both alternatives in isolated copies. The 1.17.0 control used the repaired snapshot and the repository's [version-only delta](../knowledge/release-106.json). The checked-in source stayed at `not_generated`. Repeating the fixture inside the generated copy gives different candidate hashes because the prior source is part of the plan.

| Baseline rehearsal identity | SHA-256 |
| --- | --- |
| Mixed candidate | `bd161c75796181bcb7eea46001e477fc465eeac452d71fc23bcc9a2821dba389` |
| Explicit claim and exclusion decisions | `6f3fbe0dcfed652d9193aafc2fa35f79a95b9f0c0186d0a9cd69534ff15f7ec2` |
| Repaired candidate | `f7a02a71a5cdb51465abbbb44c6847ea6cb09baac87b0a7f5a15775399b798c4` |
| Repaired source file | `450da3e9f6ef3937dbe5f1928d4f8a2f616e0267cf2dd67812d16bd601e01b3a` |
| Repaired snapshot seal | `30f7015cf47085b9994a2cf2cd7884f6f8f7afcfbe9f025dd381fcd7928b37db` |

## Offline regression

Node 24.22.3 and npm 11.19.1 used fresh offline lockfile installs in isolated working copies. The [CI](../../.github/workflows/ci.yml) checks included HEAD message lint, coverage, example typechecking, build, low-descriptor stress, docs, local and packed types, knowledge replay, release policy, knowledge and factory suites, detached authoring manifest, exact tarball recheck and installed consumers. The browser harness used locally installed dependencies. A separate clean consumer installed the exact archive and 42 packages from the offline cache using locked dependencies, replayed knowledge and loaded both CommonJS and ESM. Hosted reporting and artifact upload steps were omitted.

| Check | 1.16.1 baseline | 1.17.0 generated |
| --- | ---: | ---: |
| SDK tests | 1,210 passed | 1,210 passed |
| Line coverage | 95.43% | 95.43% |
| Knowledge tests | 86 passed | 86 passed |
| Factory and release tests | 74 passed | 73 passed, 1 conditional skip |
| Detached authoring checks | 9 passed | 9 passed |
| Chrome overlay and component checks | 101 passed | 101 passed |
| Installed guide | `not_generated` | `generated` |

Both archive digests matched before and after the installed checks.

| Archive | SHA-256 |
| --- | --- |
| 1.16.1 | `e365b6a2cf34061ad9b7d35dffb2ccc19ef0bdc0692f7a5c668d620606ebce49` |
| 1.17.0 | `55d3310276bb5f4bf83513b5e9ecec29ef1ba074a1ca80af064f2bfc969d2dd7` |

The conditional skip covers the unavailable-guide fallback and passed on the baseline. All 12 historical pilot tests also passed separately. Run `npm --offline run build` followed by `npm --offline run test:factory` to repeat the mixed and negative controls with installed dependencies. See the [operator guide](README.md#repairing-a-completed-collection) for review, repair and interruption rules.
