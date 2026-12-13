# Assistant operations for plugins

Use [the typed example](../examples/ai-assistant-operation.ts) in the plugin backend. The host must implement the versioned adapter. On older hosts the SDK reports `HOST_UNSUPPORTED`. Existing `host.ai` presets and direct request handlers retain their previous permissions and behavior.

## Request the smallest set of grants

| Operation | Required capabilities in addition to `system.ai` |
| --- | --- |
| List configured assistants | `system.ai.assistants.list` |
| Generate text without tools | `system.ai.request` |
| Request analysis of a selected tab | `system.ai.request`, `system.ai.browser.inspect` |
| Request an interaction | All inspection grants plus `system.ai.browser.interact` |

Use `createAICapabilityBundle(["assistants.list", "browser.inspect"])` to include prerequisites. A grant allows a plugin to ask. Core must still obtain user consent for a tab and require separate approval for each interaction.

1. Call `listAIAssistants()` and present the names, models and supported modes. An empty list means no assistants are configured. An empty modes array means the configured assistant is unavailable for these operations.
2. Pass the chosen `assistantId`, a nonempty `prompt` and an optional `access` mode to `startAIOperation`. The default is `text`. Use `inspect` for read-only analysis. Request `interact` only for a user-initiated workflow that needs to change the page. Keep the returned handle in the backend.
3. Return the operation ID to the UI. Poll `handle.status()` with backoff, stopping on a terminal phase or disposal. Offer `handle.cancel()` while work is pending. Its receipt confirms delivery of the cancellation request. A completion may race with cancellation.
4. Render completed text as untrusted data. Never auto-execute generated code, insert it as markup, or persist page snapshots. Ask the developer to review generated code and its permissions.

Handle `AIOperationError.code` for control failures and `status.code` for failed operations. Refresh the picker on `ASSISTANT_STALE`. Ask the developer to check assigned tools on `MCP_UNAVAILABLE`. Discard `STALE_STATUS` replies. Never retry a start automatically. A lost acknowledgement can coincide with a real action. The SDK attempts cancellation using the original operation ID.

## Core adapter contract

Bind `PluginRegistry.configureAIOperations({ requestV1 })` to the authenticated worker during bootstrap. Use the exported `AIHostRequest` and `AIHostResponse` types. Each control request has a five-second deadline and an AbortSignal for local transport cleanup. Resolve start before waiting for user approval or inference. Core owns the full operation deadline. On worker teardown, grant revocation or loss of the selected tab, Core must stop affected work and close its tools. Replacing the adapter invalidates old SDK handles.

| Request | Successful reply with `ok: true` |
| --- | --- |
| `list` | Up to 100 unique assistants. Include id, name, provider, model, purpose, default and supported modes. |
| `start` | Echo the SDK-generated operation ID, exact assistant ID and access mode. Bind them to the worker. Reject stale selection and duplicate starts. |
| `status` | Return the same identity, nonnegative monotonically increasing revision, successful snapshot count and phase. Repeated revisions represent identical state. |
| `cancel` | Echo the operation ID. Accept repeated cancellation for the owning worker, including after revocation, without disclosing output. |

Use `{ ok: false, code }` for a control failure. Use stable failure codes from the SDK. Never include credentials, raw provider errors, MCP configuration or tool results in diagnostics. The SDK accepts prompts up to 131072 UTF-16 code units and completed text up to 524288. Assistant IDs are opaque strings of 1–128 ASCII letters, digits, underscores, periods, colons or hyphens. Restrict display fields to 256 characters.

Active phases are `queued`, `awaiting-approval`, `awaiting-tab`, `inspecting`, `generating` and `cancelling`. Terminal phases are `completed` with text, `failed` with a code, and `cancelled`. Only count successful, user-authorized snapshots of the selected tab. Browser modes require at least one before completion. A text operation must have zero snapshots.

### Host enforcement

- Authenticate each call and recheck declarations, grants, assistant identity and tool assignments before dispatch and delivery. Never reuse another assistant, plugin session or tab. Isolate requests from unrelated tools, hooks and credentials.
- Require explicit consent identifying the plugin, assistant, browser operation and information shared. Pin access to the selected tab and stop on an unexpected target change. Treat all page content as untrusted input. Minimize shared data and exclude credentials and session material.
- Enforce a read-only tool allowlist with validated arguments. For Playwright snapshots reject file output and unrestricted evaluation. Block navigation, other tabs, resources, storage, shell and filesystem access. For interaction mode require a host-owned confirmation of each proposed action and its target. A plugin cannot approve actions.
- Build progress from verified tool events. Neither model output nor a configured server proves inspection. Host enforcement and live browser support require a compatible Core release.
