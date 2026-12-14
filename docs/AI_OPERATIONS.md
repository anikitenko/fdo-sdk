# Assistant operations for plugins

Use [the typed example](../examples/ai-assistant-operation.ts) in the plugin backend. The host must implement the versioned adapter. On older hosts the SDK reports `HOST_UNSUPPORTED`. Existing `host.ai` presets and direct request handlers retain their previous permissions and behavior.

## Request the smallest set of grants

| Operation | Required capabilities in addition to `system.ai` |
| --- | --- |
| List configured assistants | `system.ai.assistants.list` |
| Generate text without tools | `system.ai.request` |
| Request analysis of a selected tab | `system.ai.request`, `system.ai.browser.inspect` |
| Request a temporary Firefox or WebKit session | All inspection grants plus `system.ai.browser.launch` |
| Request an application session | `system.ai.assistants.list`, `system.ai.request`, `system.ai.desktop` |
| Request an interaction | All inspection grants plus `system.ai.browser.interact` |

Use `createAICapabilityBundle(["assistants.list", "browser.inspect"])` to include prerequisites. A grant allows a plugin to ask. Core must still obtain user consent for a tab and require separate approval for each interaction.

1. Call `listAIAssistants()` and present the names, models and supported modes. An empty list means no assistants are configured. An empty modes array means the configured assistant is unavailable for these operations.
2. Pass the chosen `assistantId`, a nonempty `prompt` and an optional `access` mode to `startAIOperation`. The default is `text`. Use `inspect` for read-only analysis. Request `interact` only for a user-initiated workflow that needs to change the page. Keep the returned handle in the backend.
3. Return the operation ID to the UI. Poll `handle.status()` with backoff, stopping on a terminal phase or disposal. Offer `handle.cancel()` while work is pending. Its receipt confirms delivery of the cancellation request. A completion may race with cancellation.
4. Render completed text as untrusted data. Never auto-execute generated code, insert it as markup, or persist page snapshots. Ask the developer to review generated code and its permissions.

Handle `AIOperationError.code` for control failures and `status.code` for failed operations. Refresh the picker on `ASSISTANT_STALE`. Ask the developer to check assigned tools on `MCP_UNAVAILABLE`. Discard `STALE_STATUS` replies. Never retry a start automatically. A lost acknowledgement can coincide with a real action. The SDK attempts cancellation using the original operation ID.

## Launch an isolated browser

The [isolated browser example](../examples/ai-isolated-browser.ts) uses a separate launch grant. Existing browser grants do not allow launch. The default is read-only. Add `browser.interact` only if the developer also needs to approve individual actions.

1. Call `listAIBrowserEngines(assistantId, access)` after the developer selects an assistant. Show Firefox and WebKit separately from existing shared tabs. WebKit here is a Playwright engine with its own temporary data. It cannot attach to a personal Safari session.
2. On explicit selection call `launchAIBrowserSession({ assistantId, engine, access })`. Core asks the developer to enter and approve the page. Plugins cannot pass URLs, executable paths, profiles, extension settings, tokens or consent. Keep the handle in the backend.
3. Poll `session.status()` with backoff. Show the origin when ready. Stop polling on `failed` or `closed`. Ignore `STALE_STATUS`. Never switch engines or fall back to an existing tab. On control failure, disconnect before requesting a new launch.
4. On Generate, call `session.start(prompt)` only after observing `ready`. Poll and cancel the returned operation as above. A completed or cancelled request leaves the session available for follow-ups. Keep generated userscripts inert. Testing a script requires a separate user action outside this API.
5. Call `session.disconnect()` on explicit disconnect, disposal or selection change. It also cancels pending approval or launch. Retry disconnect if the receipt is lost. The local handle immediately stops accepting work.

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

### Isolated browser adapter

Use the same authenticated adapter and control deadlines. An older adapter must reject unknown actions. Never route a session request to an ordinary tab picker or a text request.

| Request | Host behavior and successful reply with `ok: true` |
| --- | --- |
| `browser.list` | Echo `assistantId` and `access`. Return `engines` with exactly one entry per engine. Probe without launching, installing, accessing a profile or requiring an extension. |
| `browser.launch` | Reserve the SDK-generated `browserSessionId` for this worker. Echo that ID, `assistantId`, `engine` and `access` immediately. Reject duplicate IDs. Collect consent asynchronously. |
| `browser.status` | Verify ownership by ID. Echo the four launch fields, a nonnegative increasing `revision` and phase. Repeated revisions must be identical. |
| `browser.start` | Accept only for a live, approved session with matching worker, assistant and access. Echo `browserSessionId` with the usual operation identity on start and every operation status. Use ordinary `status` and `cancel` by operation ID. Never return `awaiting-tab` for this operation. |
| `browser.disconnect` | Cancel pending consent and operations, release tools and close the isolated browser. Echo the session ID. Support repeated requests by the owner even after revocation. Ensure a late launch cannot recreate the session. |

The per-engine status is `available`, `not-installed`, `missing-dependencies`, `unsupported-platform`, `assistant-unsupported` or `disabled`. Core owns OS-specific guidance. Keep local paths, environment values and raw diagnostics out of replies.

- Move from `awaiting-approval` through `launching` to `ready` with a canonical HTTP(S) `origin` only. Polling can skip intermediate phases. Use `failed` with a stable code for denial or failure, and `closed` for closure. Never return the full target URL.
- Identify the plugin, assistant, engine, access mode and destination in host UI. Allow only the developer-approved initial HTTP(S) navigation. Reject embedded credentials. Create a fresh temporary context with no personal data or extension configuration. Enforce the selected page and approved origin through redirects, navigation and every tool call. Stop on origin change, unexpected page replacement or closure. Keep the read-only restrictions and per-action approvals above.
- On denial, launch failure, revocation, disconnect, plugin close or worker loss, invalidate the session, cancel outstanding work and remove temporary data even if the SDK cannot send a disconnect. Never pass profile paths, Playwright handles, cookies or extension tokens across the bridge.

### Core integration checks

Repeat on supported macOS, Windows and Linux hosts for each engine. These checks require Core support beyond the SDK adapter tests.

- Verify availability and setup guidance with an absent binary, missing dependencies and a working installation. Launch with the extension disabled. Confirm that no alternative browser opens on failure.
- Use a disposable page. Check rejection before launch, approval, same-origin navigation, cross-origin redirects and closure. Verify a second session cannot see the first session’s storage.
- Confirm read-only inspection, approval of each individual interaction, cancellation during launch and generation, and inert draft output.
- Disconnect, revoke access and close the plugin at different stages. Confirm the browser exits, temporary data is removed and no late result reaches the plugin. Confirm existing shared tabs remain untouched.

## Desktop sessions

Use the [backend example](../examples/ai-desktop-session.ts) with a host advertising the optional `aiDesktopSessions` feature (API 1.2, capability schema 1.1). Declare `createAICapabilityBundle(["desktop"])`. Browser grants do not confer desktop access.

1. Call `listAIDesktopChoices()` and let the user select an assistant, assigned server and application. Pass only `assistantId`, `serverId` and `target` to `openAIDesktopSession()`. Keep one handle per conversation. Listing and opening do not start the server.
2. Call `session.send(prompt)` for each user request. A prompt can contain up to 1,200 characters. For example, send “Open Terminal”, wait for completion, then send “Run ls” on the same handle. The optional second argument requests screenshots for that turn only. Images can include the entire display. Desktop text may include private fields from other applications.
3. Poll `session.status()` until `completed`, `cancelled` or `failed`. Use `steps` and `endedAt` for progress, `answer` on completion and `code` on failure. Render replies as text. A rejected request throws `AIOperationError`. Check status after an uncertain send. Never automatically repeat input.
4. Offer `session.cancel()` during a turn. Call `session.close()` on removal and plugin disposal. Closing disconnects the session's server. Cancellation cannot undo an action.

Core must scope session IDs to the authenticated worker, recheck declarations and grants, and verify the assignment and target. It owns approval for every turn and input action. The MCP connection may stay open between approved turns. Plugins never supply a command line, credentials or direct tool calls to this API.
