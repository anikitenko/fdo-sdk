# Maintaining SDK knowledge

The public consumer contract is in [SDK_KNOWLEDGE.md](../../docs/SDK_KNOWLEDGE.md). This maintainer guide stays outside npm.

## Scope decision

Use the smaller, SDK-only scope of B. The released format adapts the reviewed grammar, groups closely related concepts, uses the authoring API for facts and links, and uses a declarative click binding in the short setup recipe. It omits the longer composition guide and assumptions tied to a particular FDO revision. Historical model-proposed aliases are withheld pending fresh maintainer review. This compilation has no model inputs.

| Historical evidence on 1.16.1 | A | B | C |
| --- | --- | --- | --- |
| Planner, 24 checks | Typecheck failed, 24 unexecuted | 10 passed, 4 failed, 10 unexecuted | No run |
| Inspection, 25 held-out predicates | 12 passed, 1 failed, 12 unexecuted | 25 passed | 25 passed |
| Inspection guidance tokens | 1,604 | 3,816 | 5,189 |

The interrupted Planner evaluation leaves open questions. Inspection gave B and C the same result. B used 1,373 fewer guidance tokens. One held-out task cannot establish general superiority or predict the performance of this release. Do not treat incomplete checks as failures or passes.

The original operator records remain separate. Audit anchors are the Planner freeze `20d97df8b60d03e18548089bd1a873c8f29adeb96755d6ee14a59f9907f3a95d`, Inspection seal `b65cf568a74328333fcc711646f3c2ad5fd8243775334cbb1f200c313d87ac97`, reviewed B binding `af460d21f248b605879a86e946e4fc683de0d71d10f7c4bac70648590c98adf2` and C binding `efb31ac3986fc72a0f8c1f9a4941938b51a2525c266ac0b9545e216454b1dd95`. Keep evaluator archives, requests, outputs, approvals, ledgers, reports and historic scripts in their existing private locations. No build or release step needs them.

## Deterministic path

Use the release toolchain (Node 24 and locked development dependencies). Work from the SDK root.

1. Edit only reviewed source in `scripts/knowledge/grammar.json` and `scripts/knowledge/recipes/`. Cite a concrete selector for each rule. Keep examples as authoring IDs. Require a new behavior check when adding a recipe. Review the semantics of changed evidence even when a selector still resolves.
2. Run `npm run build`. The webpack build cleans dist. The final step typechecks the recipes against emitted declarations and generates knowledge after the verified authoring API. No Git metadata, timestamps, provider, tokenizer, FDO checkout or evaluator are inputs. Never stage dist. For grammar changes alone with current prerequisites, use `npm run build:knowledge`.
3. Run `npm run verify:knowledge` for a read-only byte comparison and `npm run test:knowledge` for schema, reference, mutation, replay and package policy tests. Run the normal SDK gates including `npm test`, `npm run test:examples`, `npm run verify:docs`, `node scripts/stress-plugin-resources.cjs` after build, and `npm run verify:pack`. The latter includes an installed consumer and real browser, plus the offline contract gates.
4. For an exact local rehearsal, use the commands below with trusted, reviewed source. Use a fresh output directory. The offline switch extracts the archive into an isolated consumer and links dependencies already on disk. It cannot certify a fresh dependency install. CI requires normal npm installation.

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

The consumer resolves the public JSON paths, compiles examples and trusted recipes, and runs lifecycle, messaging, JSON write failure, retry, reopen and browser teardown checks. Never run these tests against untrusted generated programs.

## Optional proposal review

This path is manual and independent of installation, compilation, tests, CI and release-please. The only implemented generator is a scripted, offline mock. Run `node scripts/manual/knowledge-proposal.mjs self-test` explicitly to exercise synthetic approval and rejection controls.

1. On the reviewed main revision, inspect `node scripts/manual/knowledge-proposal.mjs digest`. Check the full bounded request, exact commit, profile SHA-256 and request SHA-256. Require independent approval for that input.
2. Before any dispatch, protect the `knowledge-proposals` environment with required reviewers, restrict to main and prevent self-review. Set its non-secret `KNOWLEDGE_MOCK_APPROVAL` variable to `mock:<profile SHA-256>:<40-character revision>:<request SHA-256>`. Dispatch the mock workflow manually with the same revision and request digest. Remove the approval after use. The check is stateless. Matching approval can be reused across runs or fresh workspaces until removed. Exclusive file creation only prevents a local overwrite. Required reviewers and branch restrictions are external settings that must be confirmed by the operator before dispatch. The workflow cannot attest that they are configured.
3. The read-only workflow exports a short-lived JSON proposal. A separate job rechecks the revision, digest, shape, bounds, alias uniqueness and rule membership without the approval. To repeat validation locally use `node scripts/manual/knowledge-proposal.mjs validate PATH_TO_PROPOSAL_JSON`. Only alias suggestions are allowed. No candidate directory is a compiler input.
4. A maintainer must check relevance, evidence, ambiguity and retrieval impact. Reject bad suggestions. For an accepted alias, manually edit the appropriate concept in a reviewed PR, add regression coverage and repeat all gates. A valid proposal never authorizes inclusion.

Any future AI transport requires a separate reviewed implementation and explicit approval of provider, model, allowed public input, request digest, data handling, budget and expiry before use. Keep it manual and isolated. Never grant candidate data execution, release or write access. Never reuse experiment approvals.

## Minor release procedure

Keep version files at 1.16.1 in this feature PR. Preserve a Conventional Commit such as `feat(knowledge): publish versioned SDK authoring guidance` when merging to main. The root Node release-please configuration should then propose 1.17.0. Inspect its generated PR for package.json, both package-lock.json version entries, .release-please-manifest.json and CHANGELOG.md. Check that CI regenerates and verifies the exact 1.17.0 binding and that the minor contains no breaking changes. Resolve any unexpected version or failed gate before merging the release PR.

Merging that PR triggers tagging and publication. The publish job runs only when release-please reports a created release. Both CI and release verify docs, build one final archive, compare packaged documentation, verify the detached manifest, and run the installed consumer and browser against that same archive. The release job rechecks the digest immediately before provenance publication. Never publish the local rehearsal archive or hand-edit a version, tag or changelog to force this path.
