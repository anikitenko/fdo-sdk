# Shift Handoff paired evaluation

[The challenge](task.md) asks for a standalone plugin with a synchronous lifecycle, public metadata, capability declarations, message validation, persistent JSON storage and a remountable UI. A dispatcher must be able to retry a failed write and see the last persisted duty code after a fresh process starts. Delayed bridge replies must not change a newer or disposed view.

## Offline rehearsal

Use the locked SDK toolchain on Node 24 after `npm run build`. The judge uses the release verifier's headless Chrome runner. Set `FDO_CHROME_PATH` to a local Chrome or Chromium executable if it is outside the standard macOS or Linux locations. Run from the repository root.

```sh
node --test scripts/knowledge/evaluation/evaluation-cases.mjs
out=$(mktemp -d)
node scripts/knowledge/evaluation/rehearse.mjs rehearse "$out/mock"
```

The rehearsal runs the factory's mock responses through the real compiler in a temporary package copy. It uses `npm pack --offline --ignore-scripts`, checks the archive inventory, extracts to fresh package directories and links locally installed dependencies. It validates the installed JSON exports by replaying the compiler. No mock changes the committed source, repository dist or published SDK. The mock guide exercises selection and packaging only.

The script writes the exact compact Responses bodies to `off.json` and `on.json` and records hashes, selected IDs and path, selector and digest for each citation in `audit.json`. Each arm receives the same trusted [control answer](control.ts) from a test double. `mock-scores.json` records individual results. The tests also score deliberately broken answers. They substitute `data-id` for an ID, switch handlers after the first request, accept extra success fields, misreport a refusal, leak a listener, update a detached view and introduce a type error. Equal control scores establish rehearsal consistency only. No model produced these answers and no benefit of guidance has been measured.

## Freeze a real pair after promotion

Once the reviewed source is merged, build and verify the corresponding release archive. In the trusted checkout with that exact build run the following command. The output directory must be new.

```sh
node scripts/knowledge/evaluation/rehearse.mjs freeze "$out/pair" "$archive"
```

This command only freezes requests. It checks the archive against local release bytes before loading any SDK runtime and replays the compiler against installed exports. It refuses an unavailable, ungenerated or stale guide, and refuses empty or oversized selections. It never fills a gap with hand-written guidance. Keep the frozen bodies, audit, exact tarball and matching checkout together outside Git and npm.

Both requests contain the same task, installed public declarations and authoring semantics. They have the same model ID, default tier, reasoning effort, disabled tools, 65,536-byte maximum request size, 6,000 output token limit and disabled truncation. The byte limit applies to the complete serialized request. Only the on arm receives a guide. Neither request includes the control answer or behavioral judge. Tests verify the two inputs are identical after removing this one field.

The installed guide must first pass the [release quality check](../../lib/knowledge-quality.mjs). [Selection](rehearse.mjs) prioritizes concepts with evidence-backed rules and recipes applicable to this plugin. A group includes linked concepts, rules, complete recipes and citations. For each proposed selection, resolve every primary, related, evidence, rule and recipe-step symbol through the installed entrypoint and declaration graph. Both arms receive this same expanded authority. A group is dropped if its records and declarations together exceed the shared limit.

The final selection must still cover registration, configuration, resource ownership, message dispatch, frontend bindings and teardown, persistent writes and failed-write recovery. Require the reviewed resource-lifetime, persistent-write and retry recipes. A missing group, broken reference or lack of space for essential guidance prevents a freeze. Unrelated tab or dialog checks do not substitute for these behaviors.

## Independent assessment

A future paid trial requires separate review and authorization. Freeze both arms and the judge before seeing responses. Use fresh independent sessions in randomized order, one exact request per arm, no hints, retries, tools, extra context or repairs. Verify the returned model and request digest, preserve answer hashes and usage, and mark a missing response unexecuted. Keep arm labels hidden from the judge until scoring is complete. Record any source or protocol change as a new trial.

[The judge](judge.mjs) runs strict TypeScript compilation and seventeen behavior gates. It exercises SDK registration, Communicator dispatch through a simulated host port, both missing storage grants separately, a real filesystem obstruction followed by retry, a controlled flush barrier, save after restart and a second restart.

Headless Chrome parses the actual plugin markup in a disposable profile with page requests blocked. The judge evaluates the serialized initializer and clicks the rendered button. It forwards the first browser request through the SDK and verifies that a fresh process recovers that exact duty code. It checks every outgoing envelope, exact success and failure replies, out-of-order results in both directions, same-key remount, cleanup, late replies and pagehide. Chrome's listener inventory must return to baseline after teardown.

The first failure stops the run. Report passed, failed and unexecuted separately out of 18 for each arm. Compare per-gate differences and flag any regression. The browser bridge and host port are controlled fixtures. One task cannot establish general improvement.

`scoreTrusted(archiveBytes, source)` is the arm-blind scoring entry point. Use it only with reviewed code. The subprocesses and browser profile do not isolate hostile code. Future model answers require independent safety review and a disposable, credential-free, network-disabled execution environment with read-only dependencies and judge. Never execute raw model output on a maintainer machine or release runner.
