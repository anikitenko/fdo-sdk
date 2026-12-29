# SDK authoring knowledge

The SDK publishes two optional JSON exports for tools such as FDO. They add curated authoring constraints and small TypeScript recipes. The existing authoring API remains authoritative for exports, types, environments, deprecations and verified examples. No host capability or permission is granted by these files.

## Loading in FDO

Resolve these subpaths from the **same installed SDK** as the plugin authoring API, using the package-scoped resolver and real-path containment checks in FDO's `installedAuthoringContracts.js`.

- `@anikitenko/fdo-sdk/knowledge.json`
- `@anikitenko/fdo-sdk/knowledge.schema.json`
- `@anikitenko/fdo-sdk/authoring-api.json`
- `@anikitenko/fdo-sdk/authoring-api.schema.json`
- `@anikitenko/fdo-sdk/package.json`

Require canonical package-relative paths. Check real paths and reject links, traversal, nonregular files and escapes before each read. Read bounded, local JSON as data. Do not import the runtime, execute recipes, fetch schemas or evaluate workspace code. Trust the installed release through the package lock and provenance. A digest in the same package checks consistency only.

1. Treat missing knowledge as absent. Treat unknown schema versions as unsupported. Version 1 of this consumer contract accepts knowledge and authoring schema version `1.0.0`. Validate both documents with their respective Draft 2020-12 schemas. Limit knowledge to 64 KiB.
2. Require `sdk.name` and `sdk.version` to match both the actual package and `authoringApi.package` exactly. Compare `sdk.sdkApiVersion` and `sdk.contentsSha256` to the authoring package fields. The runtime API version and JSON schema versions evolve independently of npm versions.
3. Compare lowercase SHA-256 of the **original bytes** of the knowledge schema, in-package authoring API and authoring schema with `schemaSha256`, `sdk.authoringApiSha256` and `sdk.authoringSchemaSha256`. The detached release manifest includes tarball fields and has different bytes. To recompute the SDK contents digest, sort package-relative POSIX paths for package.json and every .js, .mjs, .cjs and .d.ts under dist by ASCII. Hash the concatenation of each path, NUL, lowercase hexadecimal file SHA-256 and LF. JSON metadata and source maps under dist are excluded. The detached authoring API binds the entire compressed archive separately.
4. Reject duplicate IDs within a collection, ambiguous aliases, dangling references and altered recipe or example bytes. Resolve each example by authoring ID, require passed TypeScript verification and verify its path and digest before use. Resolve symbol IDs and optional members against the installed API and declarations. Type-only symbols cannot be imported at runtime.
5. On invalid data, stale identity, unsupported versions, no match or insufficient budget, withhold the optional guidance and keep the existing authoring API and host safeguards. Record a diagnostic without source text. Include both new files, authoring files and the exact SDK identity in cache invalidation. Avoid carrying a previous selection across package changes.

## Selecting guidance

Select a concept explicitly by ID, or lowercase the intent, convert underscores to hyphens and tokenize with `[a-z0-9-]+`. Match whole terms against `concepts[].aliases` and contiguous token sequences against `phrases`. The words retry, failed, requests, plugin and markup alone are insufficient. For example, “retry failed backend requests” selects the bridge, while “retry save” selects persistence. Deduplicate matches and references. Start with the narrowest relevant concept. Each concept lists `symbolIds`, `ruleIds`, `exampleIds` and `recipeIds`. A rule's `subject` is an authoring symbol ID optionally followed by `#member`. Class members are in the manifest. Interface members such as StoreLifecycle.flush may require the symbol's declarationPath. Use SDK declarations for full signatures.

Keep the complete rule group for each selected concept before adding any optional examples or recipes. Drop a group if its required rules will not fit. Relations distinguish requirements, recommendations, prohibitions, host grants and configuration. The `json` condition applies to JSON storage only. Keep grants, configuration and the flush barrier together for persistence, even for narrow retry queries. Example verification means typechecking only. The host supplies the iframe bridge. A host may further restrict execution or require different UI wiring.

Rule evidence references `sources` by ID. Each records the whole file's SHA-256 and a heading, member, top-level JSON pointer or line prefix. Repository evidence is for maintainer review at the matching source revision. Consumers need no repository checkout. Recipe hashes cover the exact UTF-8 source string including the final newline. Treat snippets as display text for review.

## Confirming a save

Require an explicitly persistent store and a callable flush before making a persistence claim. StoreDefault advertises `persistent: false` and its flush resolves. Unknown store names can also fall back to memory. Report a session-only fallback clearly.

StoreJson serializes each mutation synchronously and keeps at most one active and one replaceable pending snapshot. A flush waits for the write covering the revision current at the call. A later full snapshot may cover that revision. Two same-turn saves can therefore both finish their barriers with only the last value written. A successful barrier does not prove that each intermediate value reached disk.

Use the `flush` recipe with one owner for every mutation of that key. It checks `capabilities.persistent === true` and a callable flush, tracks an attempt per store, and returns `superseded` for an obsolete attempt. A rejection can leave memory ahead of disk. Keep only the latest outstanding intent, issue a new mutation and await its barrier on retry. Ignore stale completions in the UI too. If each individual value must be written, serialize same-key mutations through completion. A flush gives the backend's write guarantee only.

## Host and runtime boundaries

- Instantiate one plugin in the entrypoint once the host supplies its messaging port. The base constructor registers the instance before subclass fields finish initialization. The host invokes synchronous init. Register handlers and acquire stores there. Exporting a class alone does not start the plugin.
- The backend registers an explicit nonempty application name. The host supplies the iframe's `window.createBackendReq`. Use `UI_MESSAGE` with that exact name and an explicit `content` payload. Require a recognized, nonempty intent before acting. The bridge recipe separates backend registration from a self-contained iframe request. Pass the host window to the request function from an iframe handler. Never import backend code in the frame.
- In `src/Communicator.ts`, `registerEventHandlers` dispatches only `payload.content` to ordinary handlers. A missing or empty name can select `defaultHandler` in the SDK. A host bridge can apply a different fallback, including a privileged request path, and may substitute the envelope if content is omitted. The diagnostics name has special routing. The current registry can resolve inherited object names such as `toString`. Use fixed application names and never assume every missing name yields null.
- Validate the exact success shape and expected value. Ordinary missing or throwing handlers can yield null. Malformed inputs can return an error object. Host denial and disposal can resolve to `{success:false,error}`. Handle rejection, malformed replies, mismatched values and all error shapes without reporting success.
- Serialized setup takes zero arguments. A bound action receives `{event, element, window, document}`. Use self-contained functions, stable per-view keys and explicit non-submit buttons. Setup can return cleanup. Binding does not wait for asynchronous setup to finish. Late cleanup is run if the view was already disposed.
- Invoke a function initializer once or evaluate a generated script expression once. Retain its returned cleanup until teardown. Call it or dispose the key before replacing elements, then bind the replacement. Same-key remount and pagehide also detach the listeners. Ignore late work after disposal.
- The `static-preview` prohibition covers only the static markup representation. Do not evaluate arbitrary plugin code to produce it. Interactive views can bind actions and mount controllers separately at runtime.

## Upgrading FDO

The first targeted release is 1.17.0. After publication, change the exact 1.16.1 dependency to 1.17.0 in FDO with `npm install --save-exact @anikitenko/fdo-sdk@1.17.0`. Review package.json and package-lock.json, including resolved URL and integrity. Update the exact version assertion in `tests/unit/coding-evidence.test.js` and review the separate pins in `examples/desktop-studio/package.json` and `examples/userscript-studio/package.json`. This additive JSON contract requires no change to the API, handshake or capability versions in `contracts/plugin-host.json`.

Rebuild the packaged main-process dependency copy. Check development and packaged installations resolve the same version and both new exports. Extend the installed contract reader and `installedSdkKnowledgeIdentity` before enabling selection. Test absent, malformed, stale and unsupported cases plus host policy precedence. Revert both dependency files and invalidate caches for rollback. Keep historical evaluation pins intact. Older consumers can ignore the new exports.
