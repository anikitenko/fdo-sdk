# SDK for FlexDevOPs Application modules

## Overview

The FDO SDK provides a toolkit for building application modules (plugins) for the FlexDevOps (FDO) desktop application ecosystem.

The important runtime detail is that FDO plugins do not render by dropping raw HTML directly into the host DOM. A plugin's `render()` output is consumed by the FDO iframe host pipeline, transformed, and mounted inside a React-hosted sandboxed iframe. In practice, the SDK's DOM helpers generate JSX-like UI strings for that host pipeline.

Plugin development therefore spans two different runtimes:

- Plugin backend/runtime: your plugin class, handlers, storage, logging, and initialization run in the plugin process.
- Plugin UI/runtime: rendered UI code runs inside the sandboxed iframe host, where FDO injects browser-side helpers and selected UI libraries.

Third-party import rule:
 
- Backend/runtime plugin code can import npm dependencies that are bundled into the plugin artifact.
- Iframe UI/runtime code (`render()` output and `renderOnLoad()` code) must not rely on arbitrary `import`/`require` of npm packages at runtime.
- In iframe UI/runtime, use host-injected globals documented by FDO/SDK (for example `Notyf`, `hljs`, `ace`, `Split`, and `window.*` helpers).
- Treat non-injected third-party UI imports as unsupported unless FDO host explicitly adds and documents them.

The supported lifecycle contract is synchronous:

- `init()` performs setup
- `render()` returns a UI string
- `renderOnLoad()` optionally returns an on-load string
- the SDK serializes those values for host transport separately

DOM helper rule:

- if `render()` uses SDK DOM helpers that generate goober-backed classes/styles, wrap the final helper output with `renderHTML(...)`
- this is mandatory for styled DOM-helper output, because helper-generated class names are only useful when the extracted CSS is emitted with the markup
- returning raw DOM-helper markup without `renderHTML(...)` can leave the UI unstyled even though class names are present
- DOM helpers emit raw HTML attribute names such as `class`, `for`, and `readonly`; JSX-style aliases such as `className`, `htmlFor`, and `readOnly` are accepted as input for compatibility and normalized to HTML output
- if both the HTML form and JSX-style alias are provided for the same attribute, the HTML form wins explicitly (`class` over `className`, `for` over `htmlFor`, `readonly` over `readOnly`)

Plugin metadata is also part of the host contract. In particular, `metadata.icon` must be a valid BlueprintJS v6 icon name because FDO uses BlueprintJS v6 in the host application.

For the detailed render/runtime contract, see [docs/RENDER_RUNTIME_CONTRACT.md](./docs/RENDER_RUNTIME_CONTRACT.md).

Further documentation:

- safe authoring guide: [docs/SAFE_PLUGIN_AUTHORING.md](./docs/SAFE_PLUGIN_AUTHORING.md)
- operator plugin guidance: [docs/OPERATOR_PLUGIN_PATTERNS.md](./docs/OPERATOR_PLUGIN_PATTERNS.md)
- examples and fixtures guide: [docs/EXAMPLES_AND_FIXTURES.md](./docs/EXAMPLES_AND_FIXTURES.md)
- API stability policy: [docs/API_STABILITY.md](./docs/API_STABILITY.md)
- [SDK knowledge contract and FDO integration](./docs/SDK_KNOWLEDGE.md)

## Features

### DOM Element Generation

The SDK provides extensive DOM element creation capabilities through specialized classes:

- **DOMTable**: Create HTML tables with thead, tbody, tfoot, tr, th, td, and caption elements
- **DOMMedia**: Create media elements including images with accessibility support
- **DOMSemantic**: Create semantic HTML5 elements (article, section, nav, header, footer, aside, main)
- **DOMNested**: Create container elements including ordered lists (ol), definition lists (dl, dt, dd), and more
- **DOMInput**: Create form inputs including select dropdowns with options and optgroups
- **DOMText**: Create text elements (headings, paragraphs, spans, etc.)
- **DOMButton**: Create button elements with event handlers
- **DOMLink**: Create anchor elements
- **DOMMisc**: Create miscellaneous elements like horizontal rules

All DOM classes support:
- Custom CSS styling via goober CSS-in-JS in the iframe UI runtime
- Custom classes and inline styles
- Custom HTML attributes
- Event handlers
- Accessibility attributes

### Plugin Framework

- **FDO_SDK Base Class**: Abstract base class with lifecycle hooks (init, render)
- **IPC Communication**: Message-based communication between plugin workers and main application
- **Data Persistence**: Plugin-scoped storage backends (in-memory, JSON file-based)
- **Capability-Gated Integration**: Host-granted capabilities for privileged SDK paths
- **Contract Validation**: Runtime validators for metadata, host/UI envelopes, and privileged action payloads

### Injected Libraries

The FDO application injects several helper functions and UI libraries into the iframe UI runtime:

- **CSS Frameworks**: Pure CSS, Notyf notifications, Highlight.js themes
- **JavaScript Libraries**: FontAwesome icons, Split Grid, Highlight.js, Notyf, ACE Editor, Goober (CSS-in-JS)
- **Helper Functions**: Backend communication, DOM utilities, event management

These injected globals are not guaranteed in backend/bootstrap/error-fallback paths. For complete documentation on available libraries and usage examples, see [Injected Libraries Documentation](./docs/INJECTED_LIBRARIES.md).

## Getting Started

### Installation

```bash
npm install @anikitenko/fdo-sdk
```

This package is intended for FDO plugin development. Import the root package entry from TypeScript plugin code:

```typescript
import { FDO_SDK, FDOInterface, PluginMetadata } from "@anikitenko/fdo-sdk";
```

Distribution mode:

- The published runtime artifact is Node/CommonJS-oriented (`dist/fdo-sdk.bundle.js`).
- The package does not expose a browser-global SDK contract; FDO host/runtime wiring is the supported path.
- `electron` is declared as a peer dependency (not bundled as an SDK runtime dependency).
- `docs/` and `examples/` are included in the published package for offline reference.

### Creating a Plugin

```typescript
import { FDO_SDK, FDOInterface, PluginMetadata } from "@anikitenko/fdo-sdk";

export default class MyPlugin extends FDO_SDK implements FDOInterface {
    private readonly _metadata: PluginMetadata = {
        name: "My Plugin",
        version: "1.0.0",
        author: "Your Name",
        description: "Plugin description",
        icon: "cog"
    };

    get metadata(): PluginMetadata {
        return this._metadata;
    }

    init(): void {
        this.log("MyPlugin initialized!");
    }

    render(): string {
        return `<div>Hello World</div>`;
    }
}

new MyPlugin();
```

### Example Usage

See `examples/fixtures/minimal-plugin.fixture.ts` for the primary minimal plugin scaffold: metadata, `init()`, and `render()` only, with no extra bridge or UI-helper concepts mixed in.
See `examples/01-basic-plugin.ts` for the teaching-oriented basic lifecycle example.

See `examples/05-advanced-dom-plugin.ts` for the numbered DOM-helper learning example.

See `examples/08-privileged-actions-plugin.ts` for the low-level host privileged action request flow using `requestPrivilegedAction(...)` with correlation IDs and stable response envelope handling.

See `examples/09-operator-plugin.ts` for a curated operator helper example for a known tool family built on scoped host process execution.

See `examples/10-system-file-plugin.ts` for the next logical low-level filesystem example after `/etc/hosts`: a scoped `system.fs.mutate` flow targeting another system file (`/etc/motd`) through the same host-mediated privileged transport path.

For public SDK guidance, follow the fixture-first and curated-helper-first recommendation order documented in [docs/OPERATOR_PLUGIN_PATTERNS.md](./docs/OPERATOR_PLUGIN_PATTERNS.md).

The SDK also provides curated operator presets for common DevOps/SRE tooling such as Docker, kubectl, Helm, Terraform, Ansible, AWS CLI, gcloud, Azure CLI, Podman, Kustomize, GitHub CLI, Git, Vault, and Nomad, while still supporting generic custom scopes for host-specific tools.

For production-oriented scaffolding, also use these operator fixtures:

- `examples/fixtures/operator-kubernetes-plugin.fixture.ts`
- `examples/fixtures/operator-terraform-plugin.fixture.ts`
- `examples/fixtures/operator-custom-tool-plugin.fixture.ts`

## Capability And Privileged Actions Model

The SDK uses explicit host-granted capabilities from `PLUGIN_INIT.content.capabilities` (validated at runtime).

Core capabilities:

- `storage.json` - required for `PluginRegistry.useStore("json")`
- `sudo.prompt` - required for `runWithSudo(...)`
- `system.clipboard.read` - required for host-mediated clipboard reads
- `system.clipboard.write` - required for host-mediated clipboard writes
- `system.hosts.write` - required for host-mediated hosts updates and scoped privileged fs API
- `system.fs.scope.<scope-id>` - host-defined scoped permission for `system.fs.mutate`
- `system.process.exec` - required for host-mediated process execution
- `system.process.scope.<scope-id>` - host-defined scoped permission for `system.process.exec`
- `system.process.start` - start a scoped foreground process
- `system.process.start.elevated` - request administrator approval for an elevated command
- `system.process.session.elevated` - request reuse of approval within one fixed operation, subject to host and user consent

For assistant selection, optional browser permissions, progress and cancellation, see
[AI operations](docs/AI_OPERATIONS.md), the [shared tab example](examples/ai-assistant-operation.ts)
and the [isolated Firefox and WebKit example](examples/ai-isolated-browser.ts).

For command lifetimes, readiness, rollback and safe recovery, see
[scoped process operations](docs/SCOPED_PROCESS_OPERATIONS.md) and the
[typed examples](examples/scoped-process-operation.ts).

Privileged action contracts:

- `system.clipboard.read`
- `system.clipboard.write`
- `system.hosts.write`
- `system.fs.mutate`
- `system.process.exec`

Public helpers exported from root package:

- `validateHostPrivilegedActionRequest(...)`
- `createClipboardReadActionRequest(...)`
- `createClipboardWriteActionRequest(...)`
- `createHostsWriteActionRequest(...)`
- `createFilesystemMutateActionRequest(...)`
- `createFilesystemScopeCapability(...)`
- `createProcessExecActionRequest(...)`
- `createProcessScopeCapability(...)`
- `createPrivilegedActionBackendRequest(...)`
- `requestPrivilegedAction(...)`
- `createClipboardReadRequest(...)`
- `createClipboardWriteRequest(...)`
- `requestClipboardRead(...)`
- `requestClipboardWrite(...)`
- `createScopedProcessExecActionRequest(...)`
- `requestScopedProcessExec(...)`
- `createProcessCapabilityBundle(...)`
- `createWorkflowCapabilityBundle(...)`
- `createFilesystemCapabilityBundle(...)`
- `describeCapability(...)`
- `parseMissingCapabilityError(...)`
- `getOperatorToolPreset(...)`
- `listOperatorToolPresets(...)`
- `createOperatorToolCapabilityPreset(...)`
- `createOperatorToolActionRequest(...)`
- `requestOperatorTool(...)`
- `createWorkflowRunActionRequest(...)`
- `createScopedWorkflowRequest(...)`
- `requestScopedWorkflow(...)`

Design rule:

- plugin runtime filesystem writes remain constrained by host policy (`PLUGIN_HOME`)
- external privileged writes must be host-mediated, scoped, and auditable
- external command execution must be host-mediated, scoped, and auditable
- first-slice scoped workflows reuse existing process capabilities (`system.process.exec` plus `system.process.scope.<scope-id>`) rather than adding a second broad workflow permission

## Operator-Style Plugins

The SDK is intended to support operator-style plugins, not just small UI widgets.

Typical examples:

- Docker Desktop-like plugins
- Kubernetes dashboards
- Helm release managers
- Podman / container-runtime consoles
- Terraform / infrastructure operator panels
- local cluster or dev-environment controllers

Recommended backend model for these plugins:

- plugin UI remains inside the iframe runtime
- operational actions go through host-mediated privileged contracts
- process execution uses `system.process.exec` plus a narrow scope such as `system.process.scope.docker-cli`
- filesystem mutations use `system.fs.mutate` plus a narrow scope such as `system.fs.scope.<scope-id>`
- plugins should declare expected capabilities in code via `declareCapabilities()` so host preflight checks can run before rare action paths are triggered

Do not model these plugins around generic unrestricted shell access.

Preferred pattern:

- define a host scope for each tool family
- allow exact executables, cwd roots, env keys, timeout ceilings, and argument patterns
- audit every privileged request with plugin identity and correlation id
- use `requestScopedWorkflow(...)` when a plugin needs a typed multi-step preview/apply or inspect/act flow instead of plugin-private orchestration
- expect workflow step results to expose typed process outcome data (`command`, `args`, `exitCode`, `stdout`, `stderr`, `durationMs`) rather than opaque blobs
- implement `declareCapabilities()` for operator plugins so declared vs granted capabilities can be compared during preflight and diagnostics

Rule of thumb for many commands:

- one command: `requestOperatorTool(...)`
- many independent inspections gathered by one backend method: loop in backend code
- one named troubleshooting runbook or inspect/act sequence: `requestScopedWorkflow(...)`

For example, an AWS troubleshooting plugin that needs 10+ CLI calls should not default to ten UI actions or raw shell chaining. Keep orchestration in backend code, declare capabilities for `aws-cli`, and promote the sequence to `requestScopedWorkflow(...)` once it becomes one logical operator run rather than a bag of unrelated commands.

Examples of suitable process scopes:

- `system.process.scope.docker-cli`
- `system.process.scope.kubectl`
- `system.process.scope.helm`
- `system.process.scope.terraform`
- `system.process.scope.ansible`
- `system.process.scope.aws-cli`
- `system.process.scope.gcloud`
- `system.process.scope.azure-cli`
- `system.process.scope.podman`
- `system.process.scope.kustomize`
- `system.process.scope.gh`
- `system.process.scope.git`
- `system.process.scope.vault`
- `system.process.scope.nomad`

This keeps the plugin ecosystem expressive enough for serious operational tooling while keeping FDO host as the real security boundary.

For operator UX and diagnostics, the SDK also provides structured capability remediation helpers so hosts, AI tools, and plugins can distinguish missing broad capabilities from missing narrow scope capabilities without ad hoc regex logic.

For a dedicated authoring guide, see [docs/OPERATOR_PLUGIN_PATTERNS.md](./docs/OPERATOR_PLUGIN_PATTERNS.md).

## Universal Secrets and SSH

Plugin backend code can use `this.secrets` for host-managed universal secret storage and `this.ssh` for builtin SSH execution against authorized connection profiles. Declare the required secret operations and SSH capabilities through `declareCapabilities()`. The FDO host must configure the backend service transport; calls fail closed until host support is installed. Secrets are separate from JSON storage. Optional `ssh.watchStatus()` and `ssh.start()` adapters add fresh connection observations, live output and explicit cancellation when wired by FDO; see the [Remote Commands host handoff](docs/FDO_HOST_REMOTE_COMMANDS_HANDOFF.md). For [persistent save acknowledgement](docs/SDK_KNOWLEDGE.md#confirming-a-save), require a persistent store and a callable flush. Confirm only the current intent after its covering write succeeds.

See [secrets and SSH usage and protocol](./docs/SECRETS_AND_SSH.md) and [FDO host implementation handoff](./docs/FDO_HOST_SECRETS_SSH_HANDOFF.md).

## Storage Notes

- `PluginRegistry.useStore("default")` returns an in-memory store scoped to the active plugin.
- `PluginRegistry.useStore("json")` returns a JSON-backed store scoped to the active plugin.
- JSON persistence now requires an explicit storage root from the host via `PluginRegistry.configureStorage({ rootDir })` or the `FDO_SDK_STORAGE_ROOT` environment variable.
- If no storage root is configured, requesting the JSON store throws instead of silently writing to `process.cwd()`.

## Logging Notes

- Log files are written under a configurable root directory via `FDO_SDK_LOG_ROOT` (or fallback `./logs`).
- In FDO host runtime, log files are written directly into the host-provided plugin log directory.
- Lifecycle/IPC logs now include structured event fields and correlation IDs for host-side aggregation.

Plugin author logging API:

- `this.log(message)` basic log entry
- `this.info(message, ...meta)` info log
- `this.warn(message, ...meta)` warning log
- `this.debug(message, ...meta)` debug log
- `this.verbose(message, ...meta)` verbose log
- `this.silly(message, ...meta)` low-priority trace log
- `this.error(error)` error log
- `this.event(name, payload)` structured event log, returns a correlation ID
- `this.getLogDirectory()` resolved directory for this plugin's log files

Example:

```typescript
class ExamplePlugin extends FDO_SDK {
  init(): void {
    this.info("Plugin init started", { plugin: this.metadata.name });
    const correlationId = this.event("plugin.init.custom", { phase: "start" });
    this.debug("Custom init event emitted", { correlationId });
    this.info(`Log directory: ${this.getLogDirectory()}`);
  }
}
```

In FDO host runtime, logs are typically written under:

- `PLUGIN_HOME/logs/`

Plugin identity is still attached in structured log metadata (`pluginId`, `component`, `sessionId`), but the filesystem layout is flat inside the host-provided log directory.

## Host Diagnostics Notes

- The SDK exposes a reserved diagnostics handler: `PluginRegistry.DIAGNOSTICS_HANDLER` (`"__sdk.getDiagnostics"`).
- Hosts can query runtime health/capabilities/notifications via a `UI_MESSAGE` request without adding custom plugin handlers.
- Diagnostics include capability grant and usage/denial counters for permission auditing.

Example host request payload:

```typescript
const request = {
  message: "UI_MESSAGE",
  content: {
    handler: "__sdk.getDiagnostics",
    content: { notificationsLimit: 20 }
  }
};
```

## Development

### Building

```bash
npm run build        # Build webpack bundle and emit TypeScript declarations
npm run build:bundle # Build runtime bundle only
npm run build:types  # Generate TypeScript declarations only
npm run verify:knowledge # Replay generated knowledge after the full build
npm run verify:pack  # Verify declarations, knowledge, SDK fixtures and npm pack contents
```

Build artifacts required for publish:

- `dist/fdo-sdk.bundle.js`
- `dist/dom-metadata.json`
- `dist/authoring-api.json`, `dist/knowledge.json` and their schemas
- `dist/@types/**` (including `dist/@types/index.d.ts`)

### Testing

```bash
npm test             # Run Vitest tests
npm run test:knowledge # Run offline contract tests after the full build
npm run test:factory   # CI runs the offline transport, release and Chrome plugin rehearsals
npm run test:coverage # Run tests with coverage report
npm run coverage:open # Open coverage report in browser
```

### Publishing

The package includes strict verification gates before publishing:

- `prepack` runs `build` and `verify:types:local`
- `prepublishOnly` runs tests, example type checks, build, and `verify:pack`

`verify:pack` fails if:

- `dist/@types/index.d.ts` is missing
- no declaration files are present under `dist/@types/`
- `package.json.types` or `exports["."].types` do not resolve to existing files
- `npm pack --dry-run --json` does not include declaration files
- knowledge replay, schema validation or historical recipe checks against the installed SDK fail

#### SDK Knowledge Factory

Generation is a separate manual operation. Normal builds compile the reviewed source offline. A fresh checkout publishes explicit `not_generated` metadata until an approved snapshot is merged. Use the [knowledge consumer contract](docs/SDK_KNOWLEDGE.md) for fallback and selection. The maintainer runbook lives in `scripts/manual/README.md` in the repository.

#### Release Automation

- CI runs on PRs and main pushes, including the credential-free factory tests.
- Release Please maintains the version and changelog PR. For a token-created PR, click **Approve workflows to run** if GitHub shows that prompt. Wait for all required checks on its exact head.
- The main-only release workflow verifies the merged release PR, including the knowledge policy, detached authoring manifest, fresh installation and browser checks. It creates the component tag and GitHub release at the verified merge SHA. Publication downloads and checks the same archive before sending it to npm with provenance.

For an additive minor release, keep the `feat` Conventional Commit type on the merge to main. Check the generated release PR updates the package, lockfile, Release Please manifest and changelog together. Keep main at the release merge until verification and tagging finish. The initial 1.17.0 release requires a reviewed guide with essential behavioral coverage.

## Documentation

- Full API documentation is available in the TypeScript declaration files
- All public methods include JSDoc comments with usage examples
- See the `examples/` directory for working plugin implementations
- See [docs/RENDER_RUNTIME_CONTRACT.md](./docs/RENDER_RUNTIME_CONTRACT.md) for backend-vs-iframe runtime rules and render pipeline expectations
- See [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) for SDK runtime/lifecycle/message/storage architecture
- See [docs/BUNDLE_BOUNDARY_REVIEW.md](./docs/BUNDLE_BOUNDARY_REVIEW.md) for current FDO-aligned dependency/bundle boundary decisions
- See [docs/API_STABILITY.md](./docs/API_STABILITY.md) for stable vs internal API rules and semver expectations
- See [docs/SAFE_PLUGIN_AUTHORING.md](./docs/SAFE_PLUGIN_AUTHORING.md) for backend/UI/runtime-safe authoring practices, logging, and storage usage
- See [docs/OPERATOR_PLUGIN_PATTERNS.md](./docs/OPERATOR_PLUGIN_PATTERNS.md) for Docker/Kubernetes/Helm/Terraform style plugin patterns
- See [docs/EXTENSION_POINTS.md](./docs/EXTENSION_POINTS.md) for supported plugin extension points and anti-patterns
- See [docs/HOST_PRIVILEGED_ACTIONS_CONTRACT.md](./docs/HOST_PRIVILEGED_ACTIONS_CONTRACT.md) for privileged action request/response contracts, scope model, and host enforcement guidance

## License

ISC

### Reliable authoring and Live UI

See [authoring contract and style ownership](docs/AUTHORING_AND_LIVE_UI.md), [working overlay patterns](docs/OVERLAY_PATTERNS.md), and [compatibility/migration notes](docs/AUTHORING_COMPATIBILITY.md). Run `npm run verify:pack` for the installed-tarball and real-Chrome release gate.

### SDK UI components

[Dialog, Confirmation Dialog, Popover, Progress Bar and Toast](docs/UI_COMPONENTS.md) offer separate HTML composition and scoped frontend controllers. See the [generated API reference](docs/UI_COMPONENT_API.generated.md) and [component example](examples/14-sdk-ui-components.ts).

The [authoring components guide](docs/AUTHORING_COMPONENTS.md) covers persistent alerts, scoped toast queues, async action buttons, tabs, disclosures/accordions and the generated static preview gallery.

Interactive SSH PTY sessions and opt-in X11 forwarding are documented in [SSH terminals](docs/SSH_TERMINALS.md), with an [FDO host wiring handoff](docs/FDO_HOST_TERMINAL_X11_HANDOFF.md). These require a compatible host adapter; existing noninteractive execution is unchanged.
