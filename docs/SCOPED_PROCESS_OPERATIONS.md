# Scoped process operations v1

Use this backend API when a plugin owns a foreground process with setup and cleanup.
A UI handler can acknowledge Connect or Disconnect while the host waits for
administrator consent. See the [typed example](../examples/scoped-process-operation.ts).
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

Return only the operation ID or sanitized status to the UI. Track the highest
revision for each ID and ignore older snapshots. On a reload, list operations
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
The host separately bounds authorization and total cleanup time.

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
  cleanup even after a failure. Preserve the original failure separately.
- Only `stopped`, `cancelled`, `exited` and `failed` are terminal. Report
  unconfirmed termination as a failure. Return the retained outcome on repeated
  stop. Keep elapsed time, zero-based step index, primary exit code or signal,
  failure stage and cleanup failures available for diagnostics. Retain bounded
  terminal snapshots without retaining command lines, credentials or raw output.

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
