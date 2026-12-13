# Host Privileged Actions Contract

This document defines the SDK-side contract for host-mediated privileged operations.

## Backend secrets, SSH and reusable connection profiles

Universal secrets and builtin SSH use a separate authenticated backend service bridge. Their canonical contract is [Universal secrets and builtin SSH](./SECRETS_AND_SSH.md); the implementation message is [FDO host secrets and SSH handoff](./FDO_HOST_SECRETS_SSH_HANDOFF.md). These services are not additions to the iframe privileged-action request union or validator below.

The contract includes base-plus-operation permissions (`secrets.use` and `ssh.use`), host-owned storage and profiles, credential references, trust verification, profile reuse for Git with separate consumer authorization, Git transport requirements, and minor release compatibility. The SDK facade requires host implementation. Current FDO hosts provide profile-backed Git through the existing Git operator path. This SDK does not ship a Git transport or a dedicated Git client; see the canonical service contract for host grants and profile matching.

## Backend process sessions

For long approval waits, background setup, cleanup and status recovery, see
[scoped process operations v1](./SCOPED_PROCESS_OPERATIONS.md).

`requestScopedProcessExec` remains a buffered, completion-based operation.
Use `requestScopedProcessStart(scopeId, payload, options?)` for a foreground child
that must stay alive while the plugin observes output. This backend-only API uses
the private worker bridge, not the iframe privileged-action union.

On hosts that support native elevation, pass `{ elevated: true }` and grant
`system.process.start.elevated` in addition to the ordinary Start grants.
Use `elevationMessage` to explain why this launch needs administrator access.

```ts
await requestScopedProcessStart(scopeId, payload, {
    elevated: true,
    elevationMessage: "Create the network interface for this VPN connection.",
});
```

The message is optional, single-line plain text (1–240 UTF-16 code units).
Core must identify it as the plugin’s explanation and display it during
authorization. Where the system prompt has fixed text, including Windows UAC,
Core shows the explanation immediately before the native prompt. Cancellation
returns `CANCELLED`, OS denial returns `ACCESS_DENIED`, and a missing plugin
grant returns `CAPABILITY_DENIED`.

- Require `system.process.start`, `system.process.exec` and
  `system.process.scope.<scopeId>`. Existing process bundles do not add Start.
- Payload fields are `command`, `args`, `cwd`, `env`, `timeoutMs`, `input` and
  `reason`. Stdin is UTF-8 and closes after that initial input. Shell execution,
  interactive stdin, `dryRun` and `encoding` are unsupported.
- Options are `output?: boolean` (default false) and `correlationId?: string`.
  Correlation IDs use 1–80 ASCII letters, digits or hyphens.
- Start returns `ScopedProcessResponse<ScopedProcessSession>` after spawn.
  Readiness can occur later. Never automatically retry a lost Start.
  A `SCOPE_VIOLATION` can include a safe `reason` such as
  `CWD_OUTSIDE_ALLOWED_ROOTS` when the broker supplies it. See
  [failure diagnostics](./SCOPED_PROCESS_OPERATIONS.md#failure-diagnostics-and-recovery).
- A session contains an opaque `sessionId`, an `exited` promise, optional
  single-consumer `events: AsyncIterable<ScopedProcessEvent>`, and
  `unsubscribe(): Promise<void>`. Keep handles in the backend. An iframe handler
  may return plain state or the ID, not the handle, promise or iterator.
- Output events contain `type: "output"`, `sessionId`, `stream`,
  a per-stream `sequence` and UTF-8 text `data`. Chunks are not lines.
  Readiness parsing belongs to the plugin; reassemble partial lines.
- Queues retain 128 KiB of raw output at each of the host and SDK, at most 256
  data records each, plus one in-flight packet of at most 32 KiB.
  Slow consumers lose oldest data and receive `type: "gap"` with `stream`,
  `fromSequence`, `toSequence` and exact `droppedBytes`. A gap resets that stream's
  UTF-8 decoder. Reset application line buffers too.
- Final output and decoder tails precede `type: "terminal"` with `result`.
  The independent bounded pump resolves `exited` even when nobody drains events.
  Unsubscribe or iterator return clears output without stopping the child or
  exit observation. There is no resubscription.
- `requestScopedProcessStop(sessionId)` returns
  `PrivilegedActionResponse<ScopedProcessTerminal>` only after confirmed close.
  Repeated Stop returns the same retained outcome, without new approval.
- Terminal fields are `sessionId`, `reason: "exited" | "stopped" | "unloaded" |
  "timeout"`, `exitCode: number | null` and `signal: string | null`.
  Nonzero independent exits are terminal data, not launch errors.
  The first observed exit or accepted termination request fixes the reason.
- Scope allowlists, argument/cwd/env validation, confirmation and existing
  timeout ceilings still apply. TERM escalates to force-kill after one second;
  unconfirmed termination after two seconds is `PROCESS_STOP_FAILED`, not success.
  A session controls only the direct foreground child, never detached descendants.
- The host terminates children on unload, disable, worker/bridge loss or shutdown,
  independently of plugin cleanup or renderer presence. SDK disposal also requests
  Stop. Clearing an active bridge invalidates handles with `UNAVAILABLE`; cleanup
  can reject when termination confirmation is no longer reachable.
- Limits are eight unacknowledged sessions per worker and 64 host-wide.
  The SDK acknowledges outcomes only after storing them. Acknowledged Stop
  outcomes remain for five minutes, up to 128 per instance; eviction safely returns
  `SESSION_NOT_FOUND`. Copied or stale-instance IDs return the same error.
- Missing optional host support returns `HOST_UNSUPPORTED`; bridge loss returns
  `UNAVAILABLE`. Neither falls back to Exec or raw spawning. Error text, host
  previews and audit omit args, env, stdin, reasons and raw output.

See [the local readiness example](../examples/scoped-process-session.ts).
Host bootstrap installs `PluginRegistry.configureScopedProcesses({ request })`
before initialization. Plugins must not configure their own trusted transport.
The host implements `process.start`, `process.next`, `process.exited`,
`process.unsubscribe`, `process.ack` and `process.stop` with plain IPC records.
Publish the additive SDK first; pin and recheck Core next; release Core before
enabling session-using plugins. Merging, version selection and publication belong
to the maintainer.

## Goal

Allow narrowly scoped privileged operations without granting plugins broad filesystem escape from `PLUGIN_HOME`.

## Current Actions

- `system.clipboard.read`
- `system.clipboard.write`
- `system.hosts.write`
- `system.fs.mutate`
- `system.process.exec`
- `system.workflow.run`

Validated by SDK helper:

- `validateHostPrivilegedActionRequest(...)`
- helpers for developer UX:
  - `createClipboardReadActionRequest(request)`
  - `createClipboardWriteActionRequest(request)`
  - `createFilesystemScopeCapability(scopeId)`
  - `createHostsWriteActionRequest(request)`
  - `createFilesystemMutateActionRequest(request)`
  - `createProcessScopeCapability(scopeId)`
  - `createProcessExecActionRequest(request)`
  - `createClipboardReadRequest(reason?)`
  - `createClipboardWriteRequest(text, reason?)`
  - `requestClipboardRead(reasonOrOptions?, options?)`
  - `requestClipboardWrite(text, reasonOrOptions?, options?)`
  - `formatPrivilegedActionError(response, options?)`
  - `getInlinePrivilegedActionErrorFormatterSource()`

## Request Shape

```ts
type ClipboardReadRequest = {
  action: "system.clipboard.read",
  payload: {
    reason?: string
  }
}
```

```ts
type ClipboardWriteRequest = {
  action: "system.clipboard.write",
  payload: {
    text: string,
    reason?: string
  }
}
```

```ts
type HostsWriteRequest = {
  action: "system.hosts.write",
  payload: {
    records: Array<{
      address: string;   // IPv4/IPv6
      hostname: string;  // DNS-style host token
      comment?: string;
    }>,
    dryRun?: boolean,
    tag?: string
  }
}
```

## Recommended Response Envelope

Hosts should return a stable envelope with correlation for all privileged actions:

```ts
type PrivilegedActionResponse =
  | { ok: true; correlationId: string; result?: unknown }
  | { ok: false; correlationId: string; error: string; code?: string };
```

## Plugin-Side Usage Pattern

```ts
const request = createFilesystemMutateActionRequest({
  action: "system.fs.mutate",
  payload: {
    scope: "etc-hosts",
    dryRun: true,
    operations: [{ type: "writeFile", path: "/etc/hosts", content: "# managed", encoding: "utf8" }]
  }
});

const response = await requestPrivilegedAction(request, {
  correlationIdPrefix: "etc-hosts",
});

if (response?.ok) {
  // success path
} else {
  const message = formatPrivilegedActionError(response, {
    context: "Filesystem mutate action failed",
  });
  // deterministic error path with correlationId + error + code + process details when present
}
```

For `renderOnLoad()` string runtimes, use the inline-source helper:

```ts
const formatPrivilegedActionErrorSource = getInlinePrivilegedActionErrorFormatterSource();
return `
(() => {
  const formatPrivilegedActionError = ${formatPrivilegedActionErrorSource};
  // use formatPrivilegedActionError(response, { context, fallbackCorrelationId })
})();
`;
```

If you need the stable request envelope without sending it yet:

```ts
const payload = createPrivilegedActionBackendRequest(request, {
  correlationIdPrefix: "etc-hosts",
});
```

If your iframe UI fetches that envelope through `UI_MESSAGE`, prefer the canonical pipeline helper:

```ts verify
import { requestPrivilegedActionFromEnvelope } from "@anikitenko/fdo-sdk";

async function runPrivilegedPipeline() {
  const envelopeOrRequest = await window.createBackendReq("UI_MESSAGE", {
    handler: "plugin.buildPrivilegedRequest",
    content: {},
  });

  const { response, errorMessage } = await requestPrivilegedActionFromEnvelope(envelopeOrRequest, {
    context: "Privileged action failed",
  });

  if (!response.ok) {
    console.error(errorMessage);
  }
}
```

If you need low-level control, call `extractPrivilegedActionRequest(...)` + `window.createBackendReq("requestPrivilegedAction", requestPayload)` manually.

The helper safely unwraps all currently supported shapes:

```text
input.result.request
input.request
direct request
```

Compatibility fallback if you are not using the helper yet:

```ts
const requestPayload = envelope?.result?.request ?? envelope?.request ?? envelope;
const correlationId = envelope?.result?.correlationId ?? envelope?.correlationId;
```

The stable rule for envelope-based handlers is:

- backend handler may return `{ correlationId, request }`
- `UI_MESSAGE` transport may wrap that again as `{ ok, result: { correlationId, request } }`
- raw host privileged-action bridge should receive `request`
- preserve `correlationId` in UI diagnostics separately if you need it for fallback/error display

Deprecated behavior:

- passing the full backend envelope directly into `requestPrivilegedAction` is deprecated
- this compatibility may exist temporarily in some hosts, but SDK examples should not rely on it
- a future major release may remove compatibility for forwarding raw envelope objects

```ts
type FilesystemMutateRequest = {
  action: "system.fs.mutate",
  payload: {
    scope: string, // host-defined scope id, e.g. "etc-hosts"
    operations: Array<
      | { type: "mkdir"; path: string; recursive?: boolean; mode?: number }
      | { type: "writeFile"; path: string; content: string; encoding?: "utf8" | "base64"; mode?: number }
      | { type: "appendFile"; path: string; content: string; encoding?: "utf8" | "base64" }
      | { type: "rename"; from: string; to: string }
      | { type: "remove"; path: string; recursive?: boolean; force?: boolean }
    >,
    dryRun?: boolean,
    reason?: string
  }
}
```

```ts
type ProcessExecRequest = {
  action: "system.process.exec",
  payload: {
    scope: string,      // host-defined scope id, e.g. "docker-cli"
    command: string,    // absolute executable path
    args?: string[],
    cwd?: string,       // absolute path
    env?: Record<string, string>,
    timeoutMs?: number,
    input?: string,
    encoding?: "utf8" | "base64",
    dryRun?: boolean,
    reason?: string
  }
}
```

```ts
type WorkflowRunRequest = {
  action: "system.workflow.run",
  payload: {
    scope: string,      // host-defined scope id, e.g. "terraform"
    kind: "process-sequence",
    title: string,
    summary?: string,
    dryRun?: boolean,
    steps: Array<{
      id: string,
      title: string,
      phase?: "inspect" | "preview" | "mutate" | "apply" | "cleanup",
      command: string,  // absolute executable path
      args?: string[],
      cwd?: string,
      env?: Record<string, string>,
      timeoutMs?: number,
      input?: string,
      encoding?: "utf8" | "base64",
      reason?: string,
      onError?: "abort" | "continue"
    }>,
    confirmation?: {
      message: string,
      requiredForStepIds?: string[]
    }
  }
}
```

## Capability Requirement

- For `system.clipboard.read`, host should require:
  - broad feature capability: `system.clipboard.read`
- For `system.clipboard.write`, host should require:
  - broad feature capability: `system.clipboard.write`
- Host should only execute this action when capability `system.hosts.write` is granted for that plugin.
- For `system.fs.mutate`, host should require both:
  - broad feature capability: `system.hosts.write` (or host-defined equivalent for privileged FS API)
  - scope capability: `system.fs.scope.<scope-id>`
- For `system.process.exec`, host should require both:
  - broad feature capability: `system.process.exec`
  - scope capability: `system.process.scope.<scope-id>`
- For `system.workflow.run`, first-slice host policy should reuse the same capability pair:
  - broad feature capability: `system.process.exec`
  - scope capability: `system.process.scope.<scope-id>`

## Security Requirements For Hosts

- use the Electron clipboard API only in the trusted host process or another explicitly trusted host boundary
- do not grant plugins raw clipboard access without host mediation
- consider clipboard read more sensitive than clipboard write and gate it independently
- log/audit clipboard reads with plugin identity, correlation id, and reason when available
- log/audit clipboard writes with plugin identity, correlation id, and reason when available
- enforce explicit user confirmation for non-dry-run writes
- avoid shell interpolation; write through structured file logic
- constrain writes to `/etc/hosts` only
- support tagged sections to avoid uncontrolled file mutation
- log/audit each request and outcome with plugin identity and correlation id
- for `system.workflow.run`, log/audit:
  - workflow correlation id
  - workflow id
  - plugin identity
  - scope id
  - workflow title/kind
  - per-step stepId/title/status
  - per-step correlation id when available
  - confirmation decision for approval-gated steps
- keep an allowlist mapping from `scope` -> permitted absolute roots and operation types
- reject any operation whose target path is outside the mapped scope roots
- keep an allowlist mapping from `scope` -> permitted executable absolute paths, cwd roots, env keys, timeout policy, and argument patterns
- reject any process execution request outside the mapped command policy
- reject any workflow step outside the mapped process policy for the selected scope

## Workflow Response Expectations

For `system.workflow.run`, hosts should return:

- the stable privileged response envelope with workflow-level `correlationId`
- a normalized workflow summary
- per-step results with typed process result data where available:
  - `command`
  - `args`
  - `cwd`
  - `exitCode`
  - `stdout`
  - `stderr`
  - `durationMs`
  - `dryRun`

When a workflow is partial or failed, hosts should preserve:

- failed `stepId`
- failed step `title`
- step-level `correlationId` when available
- stable `error` and `code`

This is required so hosts and SDK-side diagnostics helpers can render useful failure summaries without log scraping.

## Recommended Host Scope Model

1. Define host policy scopes (for example `etc-hosts`, `usr-local-bin`), each with:
   - allowed absolute root paths
   - allowed operation set
   - confirmation policy
2. Grant plugins explicit scope capabilities using `system.fs.scope.<scope-id>`.
3. Evaluate every `system.fs.mutate` operation against the selected scope before any write.
4. Keep plugin runtime sandbox (`PLUGIN_HOME`) unchanged; privileged writes stay host-mediated only.

## Docker-Style Plugin Guidance

For plugins that behave more like Docker Desktop:

1. Prefer `system.process.exec` over raw shell access.
2. Grant:
   - `system.process.exec`
   - `system.process.scope.docker-cli`
3. Host policy for `docker-cli` should allow only:
   - exact executable paths such as `/usr/local/bin/docker` or host-specific equivalents
   - approved subcommands / argument shapes
   - bounded execution time
   - explicit cwd rules
4. Do not expose unrestricted shell evaluation as a plugin capability.

## General Operator Plugin Guidance

This process-scope model is not Docker-specific.

The same host-mediated pattern should be used for:

- Kubernetes dashboards (`system.process.scope.kubectl`)
- Helm managers (`system.process.scope.helm`)
- Terraform/operator consoles (`system.process.scope.terraform`)
- other serious local operations tooling

AI assistants and plugin authors should prefer:

- scoped privileged actions
- exact tool-family scopes
- allowlisted binaries and argument policies

AI assistants and plugin authors should avoid recommending:

- generic shell execution
- unrestricted process spawning
- broad "admin" or "root" style plugin permissions
