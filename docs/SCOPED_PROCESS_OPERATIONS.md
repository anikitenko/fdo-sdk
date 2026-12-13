# Scoped process operations v1

Use this backend API for a finite command, a local service, a tunnel or any
other scoped foreground process. Setup, cleanup, readiness and elevation are optional.
A UI handler can acknowledge Connect or Disconnect while the host waits for
administrator consent. See the [tunnel, preview service and compiler examples](../examples/scoped-process-operation.ts).
This API requires a host that implements operations v1. Existing
[process sessions](./HOST_PRIVILEGED_ACTIONS_CONTRACT.md#backend-process-sessions)
keep their existing spawn and confirmed-stop semantics.

## Calling the SDK

| Backend call | Result inside a successful response |
| --- | --- |
| `requestScopedProcessOperationStart(plan)` | Receipt with an operation ID, plus a backend-only session if output was requested |
| `getScopedProcessOperationStatus(id)` | Current snapshot with monotonically increasing revision on state changes |
| `listScopedProcessOperations()` | Up to 64 active and recently finished snapshots owned by this installation |
| `cancelScopedProcessOperation(id)` | Acknowledgement snapshot, including while waiting for approval |
| `requestScopedProcessOperationStop(id)` | Acknowledgement snapshot, including while cleanup is running |

Return only the operation ID or sanitized status to the UI. The SDK keeps up to
64 sanitized snapshots per adapter. Late or duplicate revisions return a copy of
the latest snapshot. A terminal operation cannot go back to an active phase.
Each change to state or diagnostic evidence needs a higher revision.
Elapsed time alone may increase within the same revision. Keep the same revision guard in the UI across asynchronous renders. On a reload, list operations
before offering Connect again. Keep one status request in flight, stop polling
terminal operations, and back off on transport errors. Surface one actionable
failure until the state changes. A lost start receipt has its operation ID in
`correlationId`. Query that ID or list operations before retrying. A timeout
does not imply that a child never started.

The SDK limits each control reply to five seconds. This leaves time within the
current 15-second UI deadline. The host must acknowledge before waiting for
approval, readiness, process exit or cleanup. Each command's `timeoutMs` starts
after spawn. Omit it on the primary for an unbounded foreground session.
Setup and cleanup use bounded per-command budgets under each scope ceiling.
The host separately bounds each stage, including authorization and total cleanup.

The optional `plan.timeouts` requests independent positive integer budgets in
milliseconds up to 2,147,483,647. Host policy supplies bounded defaults, caps
each request and rejects unsupported budgets before execution. The SDK enforces
the control deadline. The host enforces execution deadlines.

| Budget | Starts when | Failure code |
| --- | --- | --- |
| `approval` | OS authorization begins | `APPROVAL_TIMEOUT` |
| `start` | Launch begins after consent | `START_TIMEOUT` |
| `readiness` | Spawn succeeds with a `readyWhen` marker | `READINESS_TIMEOUT` |
| `setup` | The first setup step starts | `SETUP_TIMEOUT` |
| `stop` | Termination begins | `STOP_TIMEOUT` |
| `cleanup` | Cleanup begins | `CLEANUP_TIMEOUT` |
| `release` | Authorization release begins | `RELEASE_TIMEOUT` |

The earliest applicable deadline wins. A readiness deadline does not limit the
lifetime of a healthy service. Bound each step by its remaining stage budget.
Timeout or cancellation during approval prevents a late grant from starting a
process. Expire that grant and report release failure if necessary.

## Plan and lifecycle

- Submit one primary and up to 16 setup and 16 cleanup commands. Each requires an
  absolute executable and a process scope. Supply literal arguments and a
  permitted working directory. Omitted working directories inherit the host cwd.
  The host resolves and validates the effective plan before showing it to the user.
- A primary starts in `accepted`, can wait in `authorizing`, then enters `starting`.
  With `readyWhen`, enter `waiting-ready` until the first complete stdout or stderr
  line containing that literal. Match before output delivery, including when
  `output` is false. Buffer split lines separately per stream, discard incomplete
  lines after gaps and trigger once. Without a marker, spawn establishes readiness.
- Run `setup` in order, then enter `running`. A setup failure stops further setup
  and initiates shutdown. Stop and cancel are idempotent. Cancel pending consent,
  prevent new setup steps, account for any step already in flight, and move
  through `stopping` and `cleanup`. The host owns this transition on unexpected
  exit, revocation, unload, worker loss and host shutdown too.
- Run cleanup once in declaration order. A step with `ifSetupSucceeded: 0`
  only runs if setup step zero succeeded. Use this to remove only resources
  created by this operation. `ignoreNonzeroExit` applies only to normal nonzero
  cleanup exits. Record denials, timeouts and signals. Continue subsequent
  cleanup even after a failure while the budget and policy permit it. Record
  skipped steps if ownership is absent or the budget is exhausted. Enter
  `releasing` while ending any authorization. Preserve the original failure separately.
- Only `stopped`, `cancelled`, `exited` and `failed` are terminal. Report
  unconfirmed termination as a failure. Return the retained outcome on repeated
  stop. Keep elapsed time, zero-based step index, primary exit code or signal,
  failure stage and cleanup failures available for diagnostics. Retain bounded
  terminal snapshots without retaining command lines, credentials or raw output.

## Failure diagnostics and recovery

Both session and operation calls return `ScopedProcessResponse<T>`. On rejection
inspect `code`, optional `reason` and `correlationId`. For example a broker can
return `code: "SCOPE_VIOLATION"` with `reason: "CWD_OUTSIDE_ALLOWED_ROOTS"`.
The SDK recognizes top-level reasons and `details.scopeViolation.reason`.
Show a specific remedy only when a known reason was supplied. A generic denial
alone cannot identify whether the executable, working directory, argument,
environment or timeout policy was responsible. The SDK discards broker messages
and raw details. New, unrecognized failure codes become `UNKNOWN_FAILURE` so
other operations remain visible. Reject structurally invalid snapshots and
never infer that a failed list means no process is running.

For every operation the host reports primary exit information and a bounded
history in `steps` (up to 80 records). Use `stage`, `elapsedMs`, zero-based
`stepIndex` for setup or cleanup, `outcome`, and the applicable code, reason,
exit code or signal. Record `succeeded`, `failed`, `skipped`, `ignored` or
`cancelled`. Only a normal nonzero cleanup exit explicitly tolerated by the
plan may be `ignored`. For example, if registration succeeded and mounting
failed, unregister the resource, skip unmounting it and still attempt the
remaining eligible steps. Keep lifecycle diagnostics separate from live output.

| Status field | Host evidence |
| --- | --- |
| `failure` | Original failure, including the stage and specific code such as `PROCESS_SPAWN_ENOENT` or `PROCESS_SPAWN_PERMISSION_DENIED` |
| `stopFailure` | Later shutdown failure, even when setup already failed |
| `cleanupFailures` | Individual cleanup failures with step numbers and exit information |
| `authorization`, `releaseFailure` | Approval state, including expiry, revocation and failed release |
| `terminationConfirmed`, `orphaned` | Whether the supervisor proved the child is gone or never spawned, and whether it lost ownership |
| `retrySafe` | Explicit host confirmation that a new operation will not duplicate work or conflict with retained resources |

Only offer a retry after reconciliation and explicit `retrySafe: true`. The SDK
requires a terminal phase, confirmed termination, `orphaned: false`, inactive
authorization and no unresolved shutdown errors. An absent field is unknown.
Do not auto-restart a failed command. A supervisor that loses a worker must
retain ownership, stop the child and release authorization. If it cannot prove
termination, report `failed` with `terminationConfirmed: false`. Keep any
orphan visible during reconciliation. Never transfer authority to a new worker.

Concurrent stop calls for the same ID share the in-flight request within a
worker. Repeated requests after the acknowledgement still reach the host.
The host must serialize cancel, stop, natural exit and shutdown per operation
and run cleanup only once, even across workers.

## Approval for one connection

Every command needs `system.process.exec`, `system.process.start` and its
`system.process.scope.<id>`. Each elevated command also requires
`system.process.start.elevated`. Reuse requires **all** of the following.

1. The plan explicitly sets `reuseElevation: true`.
2. The plugin has the additional `system.process.session.elevated` grant.
3. The user enabled **Reuse administrator approval for this connection** for
   each participating elevated scope. Default this setting to off.
4. The platform supports constrained reuse and the user approves this plan.

Preview the commands, scope, permitted arguments, purpose and lifetime with
sensitive fields masked. The plugin explanation is optional single-line text.
The preference only permits requesting reuse. It never stores a password or
preauthorizes another connection. Core must enforce a fixed command plan,
bind authority to the authenticated worker, installation and operation, and
revalidate policy on each step. No arbitrary commands, transferable elevation
tokens or changes to the approved plan. End authority after bounded cleanup.
On revocation or expiry deny further unauthorized steps and report any incomplete
cleanup. Reconnect requires fresh consent. Reject unsupported reuse explicitly.
Offer a separate per-command flow only after the user chooses it.

## Core integration

The backend bootstrap supplies the existing `request` and an optional
`requestOperationV1(message, correlationId)` to
`PluginRegistry.configureScopedProcesses`. Old hosts return `HOST_UNSUPPORTED`
through the SDK. No automatic retry, direct execution or fallback to legacy Start.

- The wire request is `ScopedProcessOperationRequest`. Echo the separate
  correlation ID on every reply, including errors. Return
  `{ok: true, correlationId, result}` or `{ok: false, correlationId, code}`.
  For start, the correlation ID is the fresh operation ID. Reserve it before
  replying. Reject conflicting starts with `OPERATION_CONFLICT`. Other calls
  each have a new correlation ID. Enforce ownership even if an ID is known.
  Use `OPERATION_NOT_FOUND` for inaccessible or expired IDs.
- A start result is `{operationId}` plus a reserved `sessionId` when output
  is enabled. Support the existing process event stream immediately, returning
  pending while awaiting spawn. Settle it even on cancelled or failed startup.
  Its terminal event describes the primary only. Acknowledging or unsubscribing
  must not discard operation status or skip cleanup. A legacy Stop on the
  primary must also initiate operation cleanup.
- Keep operation status independent of the worker UI queue. Authenticate the
  caller on every request. On endpoint loss the host remains responsible for
  cleanup, including operations without output. A replacement worker can
  reconcile its own installation's outcomes without inheriting authority.
- For UI correlation, Core sends an optional outer `requestId` on a
  `UI_MESSAGE` envelope (1–128 ASCII letters, digits, dots, underscores,
  colons or hyphens). The SDK echoes it beside `response` on success or error.
  Match by worker session and request ID. Drop stale or late replies. The host
  must establish echo support before multiplexing. Keep legacy untagged
  requests serialized with their existing late-reply protections.
