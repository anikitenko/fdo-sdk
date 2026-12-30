# Changelog

## Unreleased

* Fix JSON stores throwing `ENOTDIR` from `useStore('json')` when the storage root or an ancestor is a file; the failure is now reported by `flush()` like other write failures.
* Add optional host adapters for timestamped SSH status monitoring and streaming execution with explicit cancellation; retain buffered `ssh.exec` compatibility.
* Add opt-in `ssh.status.watch` capability and safe `CANCELLED` service error code.
* Reject JSON `flush()`/`dispose()` after failed queued writes; allow recovery after a successful full snapshot. Previously these failures were logged and swallowed.
* Document FDO wiring, output bounds, status freshness, timeout/cancellation evidence and persistent-save acknowledgements.


All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.17.0](https://github.com/anikitenko/fdo-sdk/compare/fdo-sdk-v1.16.1...fdo-sdk-v1.17.0) (2026-12-30)


### Features

* **knowledge:** add approved live proposal workflow ([ff22900](https://github.com/anikitenko/fdo-sdk/commit/ff2290074fa59913b386cbe35709de22c1f74cc4))
* **knowledge:** add bounded draft discovery workflow ([e050acf](https://github.com/anikitenko/fdo-sdk/commit/e050acf56569d22ed1eaafd59bc003e76980004a))
* **knowledge:** add claim-based collection and local qualification ([#114](https://github.com/anikitenko/fdo-sdk/issues/114)) ([1d4b11c](https://github.com/anikitenko/fdo-sdk/commit/1d4b11c71a3cacb85d462edc2ba01baaf86c0c92))
* **knowledge:** add cumulative claim review workflow ([#115](https://github.com/anikitenko/fdo-sdk/issues/115)) ([60a0449](https://github.com/anikitenko/fdo-sdk/commit/60a04493a8245691aaedad25e986c53ac57dbc4d))
* **knowledge:** add isolated single-domain diagnostics ([#111](https://github.com/anikitenko/fdo-sdk/issues/111)) ([e899933](https://github.com/anikitenko/fdo-sdk/commit/e899933cbf3e98db44181b545887acef4a036758))
* **knowledge:** capture encrypted debug traces ([#113](https://github.com/anikitenko/fdo-sdk/issues/113)) ([8c0ad4e](https://github.com/anikitenko/fdo-sdk/commit/8c0ad4e7ea092fd8c60aadedcb7125030c4eed15))
* **knowledge:** document cleanup on legacy setup failure ([9f4189e](https://github.com/anikitenko/fdo-sdk/commit/9f4189e5dc44ac801a4f11c480cda83598acf2f9))
* **knowledge:** document cleanup on legacy setup failure ([30d2979](https://github.com/anikitenko/fdo-sdk/commit/30d297939dde1f738909f7f2078404a92776ccf3))
* **knowledge:** enforce release readiness and validate installed gui… ([#109](https://github.com/anikitenko/fdo-sdk/issues/109)) ([5ebd133](https://github.com/anikitenko/fdo-sdk/commit/5ebd133ef5cfa00124a0ed44a8b59846385c7066))
* **knowledge:** quarantine invalid claims and continue collection ([#112](https://github.com/anikitenko/fdo-sdk/issues/112)) ([6bf87e6](https://github.com/anikitenko/fdo-sdk/commit/6bf87e687a2626eb782f06bb51c6d1126fe8876b))
* **knowledge:** quarantine semantic claim conflicts ([#110](https://github.com/anikitenko/fdo-sdk/issues/110)) ([2012744](https://github.com/anikitenko/fdo-sdk/commit/2012744e41abb3b21a177682621b66b631362247))
* publish a deterministic SDK knowledge contract ([99e4355](https://github.com/anikitenko/fdo-sdk/commit/99e4355bffb0f0d162ad39a94cf8f2e8e4203590))


### Bug Fixes

* **knowledge:** validate opaque reasoning envelopes ([#117](https://github.com/anikitenko/fdo-sdk/issues/117)) ([c772a55](https://github.com/anikitenko/fdo-sdk/commit/c772a55f54eb3e831504d0d59321f6672168d748))

## [1.16.1](https://github.com/anikitenko/fdo-sdk/compare/fdo-sdk-v1.16.0...fdo-sdk-v1.16.1) (2026-12-25)


### Bug Fixes

* **authoring:** harden verifier, type graph, and example tracking ([#103](https://github.com/anikitenko/fdo-sdk/issues/103)) ([c941509](https://github.com/anikitenko/fdo-sdk/commit/c94150963fc778df614b88654dc94866a921e4f5))

## [1.16.0](https://github.com/anikitenko/fdo-sdk/compare/fdo-sdk-v1.15.0...fdo-sdk-v1.16.0) (2026-12-25)


### Features

* **authoring:** generate and publish authoring API manifest ([#101](https://github.com/anikitenko/fdo-sdk/issues/101)) ([92be397](https://github.com/anikitenko/fdo-sdk/commit/92be39715ace2d38cd3eebcd79dd01fcfc3d33de))

## [1.15.0](https://github.com/anikitenko/fdo-sdk/compare/fdo-sdk-v1.14.0...fdo-sdk-v1.15.0) (2026-12-14)


### Features

* add typed AI desktop sessions and capability checks ([#98](https://github.com/anikitenko/fdo-sdk/issues/98)) ([4ee0491](https://github.com/anikitenko/fdo-sdk/commit/4ee0491c0ba6bc470300f0817e3d40b7db4b6f8d))

## [1.14.0](https://github.com/anikitenko/fdo-sdk/compare/fdo-sdk-v1.13.0...fdo-sdk-v1.14.0) (2026-12-14)


### Features

* add isolated Firefox and WebKit sessions for AI operations ([#96](https://github.com/anikitenko/fdo-sdk/issues/96)) ([023f014](https://github.com/anikitenko/fdo-sdk/commit/023f0141a7700f362c97f090f1c4f6d0bfb96d05))

## [1.13.0](https://github.com/anikitenko/fdo-sdk/compare/fdo-sdk-v1.12.0...fdo-sdk-v1.13.0) (2026-12-13)


### Features

* add host-managed AI operations and opt-in browser permissions ([#94](https://github.com/anikitenko/fdo-sdk/issues/94)) ([af5d856](https://github.com/anikitenko/fdo-sdk/commit/af5d856bbe5524cf2e9e2de828b14b31a2f22cec))

## [1.12.0](https://github.com/anikitenko/fdo-sdk/compare/fdo-sdk-v1.11.0...fdo-sdk-v1.12.0) (2026-12-13)


### Features

* add scoped process operations and correlated UI replies ([#92](https://github.com/anikitenko/fdo-sdk/issues/92)) ([5239a6a](https://github.com/anikitenko/fdo-sdk/commit/5239a6ac8391e76a9433215555aa0f1052717612))

## [1.11.0](https://github.com/anikitenko/fdo-sdk/compare/fdo-sdk-v1.10.0...fdo-sdk-v1.11.0) (2026-12-13)


### Features

* add explicit elevation options for scoped process sessions ([#90](https://github.com/anikitenko/fdo-sdk/issues/90)) ([f0058fd](https://github.com/anikitenko/fdo-sdk/commit/f0058fdf833ce6feb2f78054b7ab6d96d4b9e2ff))

## [1.10.0](https://github.com/anikitenko/fdo-sdk/compare/fdo-sdk-v1.9.2...fdo-sdk-v1.10.0) (2026-12-12)


### Features

* add backend scoped process sessions ([#88](https://github.com/anikitenko/fdo-sdk/issues/88)) ([fe1ae64](https://github.com/anikitenko/fdo-sdk/commit/fe1ae64b13e756d0b7ebb0427764029f5c0f3349))

## [1.9.2](https://github.com/anikitenko/fdo-sdk/compare/fdo-sdk-v1.9.1...fdo-sdk-v1.9.2) (2026-11-14)


### Bug Fixes

* **sdk:** improve plugin patterns and lifecycle safety ([#86](https://github.com/anikitenko/fdo-sdk/issues/86)) ([df764f0](https://github.com/anikitenko/fdo-sdk/commit/df764f08af80884c26b4bd9f3bc9e848c3e7fca6))

## [1.9.1](https://github.com/anikitenko/fdo-sdk/compare/fdo-sdk-v1.9.0...fdo-sdk-v1.9.1) (2026-11-10)


### Bug Fixes

* improve shared logic registration and example styling ([#84](https://github.com/anikitenko/fdo-sdk/issues/84)) ([c2b3425](https://github.com/anikitenko/fdo-sdk/commit/c2b3425ed74d1e756fd8ba857ded488e1b2ba7cf))

## [1.9.0](https://github.com/anikitenko/fdo-sdk/compare/fdo-sdk-v1.8.3...fdo-sdk-v1.9.0) (2026-11-10)


### Features

* add capability-approved shared plugin services ([#82](https://github.com/anikitenko/fdo-sdk/issues/82)) ([890a7bf](https://github.com/anikitenko/fdo-sdk/commit/890a7bf529c82956b99eefbc95d791c9dc18e1ac))

## [1.8.3](https://github.com/anikitenko/fdo-sdk/compare/fdo-sdk-v1.8.2...fdo-sdk-v1.8.3) (2026-10-18)


### Bug Fixes

* **ssh:** support interactive PTY sessions and optional X11 forwarding ([#80](https://github.com/anikitenko/fdo-sdk/issues/80)) ([71ce9b5](https://github.com/anikitenko/fdo-sdk/commit/71ce9b5088454720fcdfc1e8a657012f9c1ea175))

## [1.8.2](https://github.com/anikitenko/fdo-sdk/compare/fdo-sdk-v1.8.1...fdo-sdk-v1.8.2) (2026-10-18)


### Bug Fixes

* **sdk:** address remote command feedback and persistence failures ([#78](https://github.com/anikitenko/fdo-sdk/issues/78)) ([3a6b641](https://github.com/anikitenko/fdo-sdk/commit/3a6b6410ac9d187eee7d886314972a2801a852a3))

## [1.8.1](https://github.com/anikitenko/fdo-sdk/compare/fdo-sdk-v1.8.0...fdo-sdk-v1.8.1) (2026-10-18)


### Bug Fixes

* **sdk:** preserve safe SSH profile metadata from host ([#76](https://github.com/anikitenko/fdo-sdk/issues/76)) ([ed7a891](https://github.com/anikitenko/fdo-sdk/commit/ed7a891aa4d0f38c2d416ff616a9e489e710884c))

## [1.8.0](https://github.com/anikitenko/fdo-sdk/compare/fdo-sdk-v1.7.1...fdo-sdk-v1.8.0) (2026-10-17)


### Features

* **sdk:** add host-managed secrets and SSH service APIs ([#74](https://github.com/anikitenko/fdo-sdk/issues/74)) ([22afce6](https://github.com/anikitenko/fdo-sdk/commit/22afce6325eabe10326e6834898fa5eb4e54c0a7))

## [1.7.1](https://github.com/anikitenko/fdo-sdk/compare/fdo-sdk-v1.7.0...fdo-sdk-v1.7.1) (2026-10-15)


### Bug Fixes

* **examples:** correct HostsManager icon and strengthen coverage checks ([#72](https://github.com/anikitenko/fdo-sdk/issues/72)) ([18a8837](https://github.com/anikitenko/fdo-sdk/commit/18a88372475af1398b7a859abf6d2c17c2e89909))

## [1.7.1] - Unreleased

### Fixed

- Use the supported BlueprintJS v6 `globe-network` icon in the packaged HostsManager example.
- Validate packaged example metadata against the SDK runtime validator during release checks.
- Expand Git operations and service content hub tests with handler validation, broker failures and degraded-service scenarios.

This patch preserves public APIs and requires no plugin code migration.

## [1.7.0](https://github.com/anikitenko/fdo-sdk/compare/fdo-sdk-v1.6.0...fdo-sdk-v1.7.0) (2026-10-15)


### Features

* **ui:** expand authoring components and add static preview gallery ([#70](https://github.com/anikitenko/fdo-sdk/issues/70)) ([7e7e8ba](https://github.com/anikitenko/fdo-sdk/commit/7e7e8bad5426834f72b79205f381b793c34f8179))

## [1.6.0](https://github.com/anikitenko/fdo-sdk/compare/fdo-sdk-v1.5.4...fdo-sdk-v1.6.0) (2026-10-14)


### Features

* **ui:** add scoped dialog, confirmation dialog and popover components ([#68](https://github.com/anikitenko/fdo-sdk/issues/68)) ([69012f1](https://github.com/anikitenko/fdo-sdk/commit/69012f1335183e482aad6a96802b051512bb481c))

## [1.5.4](https://github.com/anikitenko/fdo-sdk/compare/fdo-sdk-v1.5.3...fdo-sdk-v1.5.4) (2026-04-18)


### Bug Fixes

* **examples:** extra test missing ([d23f9fa](https://github.com/anikitenko/fdo-sdk/commit/d23f9faacc7569a73d67b39b2e3111ece778a643))

## [1.5.3](https://github.com/anikitenko/fdo-sdk/compare/fdo-sdk-v1.5.2...fdo-sdk-v1.5.3) (2026-04-18)


### Bug Fixes

* **examples:** one test missing ([#65](https://github.com/anikitenko/fdo-sdk/issues/65)) ([c872611](https://github.com/anikitenko/fdo-sdk/commit/c8726118b340bd7a364c591d18f037af58285e11))

## [1.5.2](https://github.com/anikitenko/fdo-sdk/compare/fdo-sdk-v1.5.1...fdo-sdk-v1.5.2) (2026-04-11)


### Bug Fixes

* **examples:** stabilize learning examples for fdo ([#63](https://github.com/anikitenko/fdo-sdk/issues/63)) ([af15931](https://github.com/anikitenko/fdo-sdk/commit/af15931a66105c1d96a5d2e29a3900be1c59b603))

## [1.5.1](https://github.com/anikitenko/fdo-sdk/compare/fdo-sdk-v1.5.0...fdo-sdk-v1.5.1) (2026-04-08)


### Bug Fixes

* **examples:** stabilize learning examples for fdo runtime and docs ([#61](https://github.com/anikitenko/fdo-sdk/issues/61)) ([5451640](https://github.com/anikitenko/fdo-sdk/commit/5451640bb7b25992883a76449a69bef9c3e893ce))

## [1.5.0](https://github.com/anikitenko/fdo-sdk/compare/fdo-sdk-v1.4.0...fdo-sdk-v1.5.0) (2026-04-06)


### Features

* **capabilities:** add declared capability preflight diagnostics for plugins ([#59](https://github.com/anikitenko/fdo-sdk/issues/59)) ([b5040f5](https://github.com/anikitenko/fdo-sdk/commit/b5040f5110b9ac04b09afd1e6964d8e7c5947829))

## [1.4.0](https://github.com/anikitenko/fdo-sdk/compare/fdo-sdk-v1.3.3...fdo-sdk-v1.4.0) (2026-04-06)


### Features

* **workflows:** add scoped operator workflow primitives, typed results, and diagnostics ([75996af](https://github.com/anikitenko/fdo-sdk/commit/75996afa5e50cfb85c4a655e00b01bac8237ff85))

## [1.3.3](https://github.com/anikitenko/fdo-sdk/compare/fdo-sdk-v1.3.2...fdo-sdk-v1.3.3) (2026-04-06)


### Bug Fixes

* **ci:** publish directly from release-please and remove redundant publish workflow ([350a111](https://github.com/anikitenko/fdo-sdk/commit/350a111acdbd647cb4368777e9ad4a9e8f646d87))

## [1.3.2](https://github.com/anikitenko/fdo-sdk/compare/fdo-sdk-v1.3.1...fdo-sdk-v1.3.2) (2026-04-06)


### Bug Fixes

* **ci:** publish on release-please releases and package tags ([7d49bce](https://github.com/anikitenko/fdo-sdk/commit/7d49bce8670ce3dbfb4623cd052a9e1515c33983))

## [1.3.1](https://github.com/anikitenko/fdo-sdk/compare/fdo-sdk-v1.3.0...fdo-sdk-v1.3.1) (2026-04-06)


### Bug Fixes

* **ci:** trigger publish workflow for release-please package tags ([267d0e8](https://github.com/anikitenko/fdo-sdk/commit/267d0e87c77f02411274ab7d30f692134bd8219f))

## [1.3.0](https://github.com/anikitenko/fdo-sdk/compare/fdo-sdk-v1.2.0...fdo-sdk-v1.3.0) (2026-04-06)


### Features

* **docs:** align sdk authoring guidance around the phase 1 operator golden path ([#52](https://github.com/anikitenko/fdo-sdk/issues/52)) ([1cc14f4](https://github.com/anikitenko/fdo-sdk/commit/1cc14f4dbe8cd2151946b07179e0f181af6b026b))

## [1.2.0](https://github.com/anikitenko/fdo-sdk/compare/fdo-sdk-v1.1.3...fdo-sdk-v1.2.0) (2026-04-06)


### Features

* **operator:** finalize higher-level operator UX ([#50](https://github.com/anikitenko/fdo-sdk/issues/50)) ([6d7729c](https://github.com/anikitenko/fdo-sdk/commit/6d7729cefd0be6ade062e4efb5824e6136edc8e6))

## [1.1.3](https://github.com/anikitenko/fdo-sdk/compare/fdo-sdk-v1.1.2...fdo-sdk-v1.1.3) (2026-04-06)


### Bug Fixes

* **logging:** and logging and extend capabilities ([#46](https://github.com/anikitenko/fdo-sdk/issues/46)) ([1e3121d](https://github.com/anikitenko/fdo-sdk/commit/1e3121d7590f30e057554ad1b57a28f78ecb10fd))

## [1.1.2](https://github.com/anikitenko/fdo-sdk/compare/fdo-sdk-v1.1.1...fdo-sdk-v1.1.2) (2026-03-29)


### Bug Fixes

* **build:** always publish dist type declarations with pack verification ([#44](https://github.com/anikitenko/fdo-sdk/issues/44)) ([8d3627f](https://github.com/anikitenko/fdo-sdk/commit/8d3627fef758262b9b9dcd910017eb481e55768a))

## [1.1.1](https://github.com/anikitenko/fdo-sdk/compare/fdo-sdk-v1.1.0...fdo-sdk-v1.1.1) (2026-03-29)


### Bug Fixes

* **examples:** remove console logging and fix runtime issues ([#42](https://github.com/anikitenko/fdo-sdk/issues/42)) ([5e452ae](https://github.com/anikitenko/fdo-sdk/commit/5e452ae64749d71943b64844bac1b5961d4290b1))

## [1.1.0](https://github.com/anikitenko/fdo-sdk/compare/v1.0.22...v1.1.0) (2026-03-29)


### Features

* Implement enhanced error handling with decorators ([ed9b98f](https://github.com/anikitenko/fdo-sdk/commit/ed9b98f6a5667626edb33743f712560ad838a298))
* Implement enhanced error handling with decorators ([77edc9f](https://github.com/anikitenko/fdo-sdk/commit/77edc9fbc1ac636aa46a2cfd57150a6db4220530))
* initialize spec-kit structure with copilot integration ([ba8054e](https://github.com/anikitenko/fdo-sdk/commit/ba8054e33de408bade3a073e1943231cc3186e1d))


### Bug Fixes

* correct constitution dates to 2025-10-27 ([2c95634](https://github.com/anikitenko/fdo-sdk/commit/2c956343f09258c66169f53ad47f99a927f9af0b))
* remove duplicate memory/constitution.md from root ([d596aba](https://github.com/anikitenko/fdo-sdk/commit/d596aba484e614cc29864eb05355dceddc50f2fd))

### Added

- Host privileged action SDK contracts and root exports for FDO host integration:
  - `validateHostPrivilegedActionRequest`
  - `createHostsWriteActionRequest(request)`
  - `createFilesystemMutateActionRequest(request)`
  - `createFilesystemScopeCapability(scopeId)`
- New capability typing for scoped privileged filesystem access:
  - `system.hosts.write`
  - `system.fs.scope.<scope-id>`
- New privileged action typing:
  - `system.hosts.write`
  - `system.fs.mutate`
- Developer UX helpers for privileged request construction and validation:
  - `validatePrivilegedActionRequest`
  - `requireFilesystemScopeCapability`
- Example plugin for privileged request flow:
  - `examples/08-privileged-actions-plugin.ts`

### Changed

- Strengthened host privileged action validator rules with deterministic errors:
  - action enum enforcement
  - action-specific payload shape checks
  - absolute-path enforcement for filesystem mutate operations
  - operation allowlist (`mkdir`, `writeFile`, `appendFile`, `rename`, `remove`)
  - encoding allowlist (`utf8`, `base64`) for write/append operations
  - scope format validation (`^[a-z0-9][a-z0-9._-]*$`)
- Updated privileged action contract docs with `createBackendReq` + `correlationId` usage and stable response envelope guidance.

## [Unreleased]

### Changed

- Release automation is managed by Release Please (`.github/workflows/release-please.yml`), including automated versioning and changelog updates on release PRs.
- Added first-class network capability helpers:
  - `createNetworkScopeCapability(scopeId)`
  - `requireNetworkScopeCapability(scopeId, action)`
  - `createNetworkCapabilityBundle({ transports, scopeId })` object signature (array signature remains supported for backward compatibility)
- Added first-class render-on-load authoring helpers:
  - `defineRenderOnLoad(source, options?)`
  - `defineRenderOnLoadActions({ handlers, bindings, ... })`
  - `createRenderOnLoadActionsSource({ handlers, bindings, ... })`
  - `resolveRenderOnLoadSource(output)`
  - `getRenderOnLoadMonacoTypeDefinitions()`
  - `getRenderOnLoadMonacoHints()`
- `renderOnLoad()` now supports synchronous string, function, or `defineRenderOnLoad(...)` module payloads, normalized by SDK transport serialization.
- Updated plugin-init capability validation to accept `system.network.scope.<scope-id>` IDs.
- Added `extractPrivilegedActionRequest(...)` to safely unwrap privileged requests from direct request objects, backend envelopes, or `UI_MESSAGE` success payloads shaped like `{ ok, result: { correlationId, request } }`.
- Added `requestPrivilegedActionFromEnvelope(...)` as the canonical privileged transport pipeline helper (`envelope -> extract -> request -> formatted error`), with optional `throwOnError` mode.
- Updated low-level privileged examples and operator fixtures to extract the validated request object before calling the raw `requestPrivilegedAction` host bridge.
- Deprecated passing full backend envelope objects directly into the raw `requestPrivilegedAction` bridge. Migration snippet:

```ts
const envelopeOrRequest = await window.createBackendReq("UI_MESSAGE", {
  handler: "plugin.buildPrivilegedRequest",
  content: {},
});

const requestPayload = extractPrivilegedActionRequest(envelopeOrRequest);
const response = await window.createBackendReq("requestPrivilegedAction", requestPayload);
```
- Added `runCapabilityPreflight(...)` for deterministic declared-vs-granted capability diagnostics and remediation generation, and integrated declared-capability preflight into `PluginRegistry` diagnostics/init logging.
- Added `createPluginDoctorReport(...)` for host-side structured diagnostics triage (severity findings, remediation strings, and normalized status).
- Added docs snippet CI verification support in `verify:docs`:
  - fenced snippets tagged with `verify` are compile-checked
  - fenced snippets tagged with `verify runtime` also run a sandbox runtime smoke check
- Added SDK/FDO handshake contract helpers:
  - `getSdkHandshake()` with `sdkVersion`, `apiVersion`, `capabilitySchemaVersion`, and `featureFlags`
  - `getSdkFeatureFlags()` for feature-flag-only checks
- Included handshake payload in diagnostics (`PluginRegistry.getDiagnostics()`), so hosts can gate compatibility without ad hoc version probing.
- Added code-based remediation template helpers for host “copy exact fix” UX:
  - `getDiagnosticFixTemplate(code)`
  - `listDiagnosticFixTemplates()`
  - `formatDiagnosticExactFix(code)`
- Added migration codemod command surfaces for legacy plugin updates:
  - `fdo-sdk migrate ...` (bin command)
  - `npm run migrate -- ...` (repo script)
- Added programmatic codemod helper `applySdkMigrationCodemod(source)` and migration rules for:
  - legacy privileged envelope extraction fallback chain
  - deprecated `PluginRegistry.configureCapabilityPolicy(...)`

## [1.0.19] - 2025-11-11

### Changed

- Updated electron dependency from 35.1.0 to 35.7.5 to fix security vulnerability (GHSA-vmqv-hx8q-j7mg)
- Updated brace-expansion dependency to fix Regular Expression Denial of Service vulnerability
- Fixed trailing commas in tsconfig.json for better JSON compliance
- Enhanced package.json with improved keywords for better npm discoverability
- Added `prebuild` script to automatically generate TypeScript declarations before building
- Added `prepublishOnly` script to ensure tests pass and build succeeds before publishing
- Added Node.js and npm engine requirements (Node >=18.0.0, npm >=9.0.0) for compatibility clarity

### Documentation

- Updated README.md with comprehensive development workflow documentation
- Added documentation for all npm scripts including coverage and publishing workflows

## [1.0.18] - 2025-11-11

### Added

- **DOMTable class** for creating HTML table structures
  - `createTable()` - Create table element
  - `createTableHead()` - Create thead element
  - `createTableBody()` - Create tbody element
  - `createTableFoot()` - Create tfoot element
  - `createTableRow()` - Create tr element
  - `createTableHeader()` - Create th element with scope support
  - `createTableCell()` - Create td element with colspan/rowspan support
  - `createCaption()` - Create caption element

- **DOMMedia class** for creating media elements
  - `createImage()` - Create img element with src, alt, width, height, and loading attributes

- **DOMSemantic class** for creating semantic HTML5 elements
  - `createArticle()` - Create article element
  - `createSection()` - Create section element
  - `createNav()` - Create nav element
  - `createHeader()` - Create header element
  - `createFooter()` - Create footer element
  - `createAside()` - Create aside element
  - `createMain()` - Create main element

- **Enhanced DOMNested class** with additional list types
  - `createOrderedList()` - Create ol element
  - `createDefinitionList()` - Create dl element
  - `createDefinitionTerm()` - Create dt element
  - `createDefinitionDescription()` - Create dd element

- **Enhanced DOMInput class** with select dropdown support
  - `createSelect()` - Create select element with onChange handler support
  - `createOption()` - Create option element with value and selected attributes
  - `createOptgroup()` - Create optgroup element for grouping options

- **Example plugin** (`examples/dom_elements_plugin.ts`) demonstrating all new DOM element capabilities

- **Comprehensive test coverage** for all new DOM classes and methods
  - Unit tests for DOMTable, DOMMedia, DOMSemantic
  - Enhanced tests for DOMNested and DOMInput
  - Integration tests demonstrating real-world usage

### Changed

- Updated README.md with comprehensive documentation of new DOM element capabilities
- Updated index.ts to export new DOM classes (DOMTable, DOMMedia, DOMSemantic)

### Technical Details

- All new DOM classes extend the base DOM class and follow existing architecture patterns
- Full TypeScript type safety with strict mode enabled
- JSDoc documentation with @uiName tags for all public methods
- CSS-in-JS integration via goober for styling support
- Custom attributes support for all new elements
- Event handler support for interactive elements
- Maintains backward compatibility with existing DOM classes

## [1.0.15] - Previous Release

- Initial release with core DOM classes (DOMText, DOMButton, DOMInput, DOMLink, DOMNested, DOMMisc)
- Plugin framework with FDO_SDK base class
- IPC communication system
- Storage backends (StoreDefault, StoreJson)
- Logging and system integration utilities
