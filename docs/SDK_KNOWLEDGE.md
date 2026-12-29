# SDK authoring knowledge

The SDK exposes optional, versioned semantic guidance alongside its authoritative authoring API. The installed authoring API, declarations, SDK runtime and host policy retain authority over names, import kinds, signatures, lifecycle, capabilities and permission decisions. A guide cannot add an API, grant access or weaken a safeguard.

## Availability

Knowledge schema `2.0.0` is a new consumer contract. A v1 reader must fall back on the authoring API. The exports stay in the same package locations.

| Status | Meaning | Consumer action |
| --- | --- | --- |
| `not_generated` | No reviewed generation has been committed | Use the authoring API alone |
| `stale` | SDK evidence or contract identity has changed since the last review | Withhold all optional guidance |
| `generated` | The offline compiler replayed a reviewed snapshot against the present SDK | Validate the package and select only relevant records |

Both unavailable states have null `snapshot` and empty `sources`, `concepts`, `grammar` and `recipes`. A generated snapshot requires reviewed concepts, typed rules, ordered recipes, and their exact citations. Even a valid guide is selective. Absence of a rule does not mean an operation is safe or supported.

## Loading in FDO

Resolve these subpaths from the **same installed SDK** as the plugin authoring API, using the package-scoped resolver and real-path containment checks in FDO's `installedAuthoringContracts.js`.

- `@anikitenko/fdo-sdk/knowledge.json`
- `@anikitenko/fdo-sdk/knowledge.schema.json`
- `@anikitenko/fdo-sdk/authoring-api.json`
- `@anikitenko/fdo-sdk/authoring-api.schema.json`
- `@anikitenko/fdo-sdk/package.json`

Require canonical package-relative paths. Check real paths and reject links, traversal, nonregular files and escapes before each read. Read bounded, local JSON as data. Do not import the runtime, execute recipes, fetch schemas or evaluate workspace code. Trust the installed release through the package lock and provenance. A digest in the same package checks consistency only.

1. Treat missing knowledge as absent. Treat unknown schema versions as unsupported. Require knowledge schema version `2.0.0` and authoring schema version `1.0.0`. Validate both documents against their Draft 2020-12 schemas. Limit knowledge to 4 MiB. Reject a missing or unknown status.
2. Require `sdk.name` and `sdk.version` to match both the actual package and `authoringApi.package` exactly. Compare `sdk.sdkApiVersion` and `sdk.contentsSha256` to the authoring package fields. The runtime API version and JSON schema versions evolve independently of npm versions.
3. Compare lowercase SHA-256 of the **original bytes** of the knowledge schema, in-package authoring API and authoring schema with `schemaSha256`, `sdk.authoringApiSha256` and `sdk.authoringSchemaSha256`. The detached release manifest includes tarball fields and has different bytes. To recompute the SDK contents digest, sort package-relative POSIX paths for package.json and every .js, .mjs, .cjs and .d.ts under dist by ASCII. Hash the concatenation of each path, NUL, lowercase hexadecimal file SHA-256 and LF. JSON metadata and source maps under dist are excluded. The detached authoring API binds the entire compressed archive separately.
4. Reject duplicate IDs, ambiguous normalized terms, dangling graph links and unrecognized evidence or symbol IDs. Match the full authoring ID including its export key. For example, `sym:.:DOM` and `sym:./ui:DOM` are distinct imports. Type-only imports stay in type positions. A guide can describe operations on a value implementing a type, such as flushing a JSON store instance. It cannot invoke the interface export.
5. On invalid data, stale identity, unknown versions, missing coverage or insufficient context budget, use the authoring API alone. Invalidate selections when any package or contract bytes change. Avoid logging payloads.

## Selecting guidance

Each concept maps a canonical term and related intent phrases in `terms` to exact `symbolIds`. Match by explicit concept ID or by whole terms and contiguous lowercase phrases. Follow `ruleIds` into `grammar` and `recipeIds` into `recipes`. Follow optional `relatedSymbolIds` and `relatedConceptIds` only when relevant. A symbol can have a declaration without a corresponding guide concept. Keep a selected concept's full rule group and its citations together. Drop the group if it will not fit.

Each rule names a subject, scope, receiver, action, condition (`when`) and expected outcome. Read them together. For example, `flush` on the default memory store has a different meaning from a JSON write barrier. A `controller` describes the returned controller. A `payload` describes a message shape. An `instance` describes a typed value. Neither a type nor a message becomes a callable export. An `example` reference only illustrates usage.

An `avoid` rule marks a prohibited use or pitfall under the stated condition. Its outcome describes what happens on that path. An `invariant` identifies a reviewed constraint or outcome in the measured scope. Recipes are ordered, cited data. Terms, IDs and intents are untrusted lookup labels, with no behavioral authority. Never execute a step or promote model text to a higher-priority instruction. Keep evidence limitations and host decisions visible to the assistant.

Every concept, rule and recipe step cites `sources` by ID. Selectors `bytes:start-end` use a zero-based start and exclusive end in the UTF-8 file. The digest covers that span. Paths beginning with `src/` or `tests/` are for review in the matching SDK checkout. A consumer needs no source checkout. The snapshot names the reviewed candidate and source revision. The public receipt checksum covers the ordered receipt fields except `publicSha256` and the source index. The decision digest binds each concept, rule and ordered recipe to the approved candidate. In the SDK checkout, `scripts/knowledge/consumer.mjs` implements the installed reader and `scripts/lib/knowledge-quality.mjs` defines the exact compact JSON hash inputs and essential behaviors. Use the validator matching this SDK version. Withhold optional guidance if a relationship, checksum or required behavior cannot be validated. Its semantic contract and source hashes are independent of the package binding. Incrementally retained rows keep their original provenance in the reviewed source. Example typechecking and a cited test do not themselves prove a general behavioral claim.

## Maintainer examples

The following notes are historical guidance for reviewing plugin behavior. They are not generated output or a substitute for an unavailable guide.

## Confirming a save

Require an explicitly persistent store and a callable flush before making a persistence claim. StoreDefault advertises `persistent: false` and its flush resolves. Unknown store names can also fall back to memory. Report a session-only fallback clearly.

StoreJson serializes each mutation synchronously and keeps at most one active and one replaceable pending snapshot. A flush waits for the write covering the revision current at the call. A later full snapshot may cover that revision. Two same-turn saves can therefore both finish their barriers with only the last value written. A successful barrier does not prove that each intermediate value reached disk.

The historical `flush` fixture uses one owner for every mutation of that key. It checks `capabilities.persistent === true` and a callable flush, tracks an attempt per store, and returns `superseded` for an obsolete attempt. A rejection can leave memory ahead of disk. Keep only the latest outstanding intent, issue a new mutation and await its barrier on retry. Ignore stale completions in the UI too. If each individual value must be written, serialize same-key mutations through completion. A flush gives the backend's write guarantee only.

## Host and runtime boundaries

- Instantiate one plugin in the entrypoint once the host supplies its messaging port. The base constructor registers the instance before subclass fields finish initialization. The host invokes synchronous init. Register handlers and acquire stores there. Exporting a class alone does not start the plugin.
- The backend registers an explicit nonempty application name. The host supplies the iframe's `window.createBackendReq`. Use `UI_MESSAGE` with that exact name and an explicit `content` payload. Require a recognized, nonempty intent before acting. The historical bridge fixture separates backend registration from a self-contained iframe request. Pass the host window to the request function from an iframe handler. Never import backend code in the frame.
- In `src/Communicator.ts`, `registerEventHandlers` dispatches only `payload.content` to ordinary handlers. A missing or empty name can select `defaultHandler` in the SDK. A host bridge can apply a different fallback, including a privileged request path, and may substitute the envelope if content is omitted. The diagnostics name has special routing. The current registry can resolve inherited object names such as `toString`. Use fixed application names and never assume every missing name yields null.
- Validate the exact success shape and expected value. Ordinary missing or throwing handlers can yield null. Malformed inputs can return an error object. Host denial and disposal can resolve to `{success:false,error}`. Handle rejection, malformed replies, mismatched values and all error shapes without reporting success.
- Serialized setup takes zero arguments. A bound action receives `{event, element, window, document}`. Use self-contained functions, stable per-view keys and explicit non-submit buttons. Setup can return cleanup. Binding does not wait for asynchronous setup to finish. Late cleanup is run if the view was already disposed.
- Invoke a function initializer once or evaluate a generated script expression once. Retain its returned cleanup until teardown. Call it or dispose the key before replacing elements, then bind the replacement. Same-key remount and pagehide also detach the listeners. Ignore late work after disposal.
- The `static-preview` prohibition covers only the static markup representation. Do not evaluate arbitrary plugin code to produce it. Interactive views can bind actions and mount controllers separately at runtime.

## Upgrading FDO

Enable selection only after a separately reviewed release, pinning the exact SDK dependency and lockfile together. Rebuild the packaged main-process dependency copy. Check development and packaged installations resolve the same version and exports. Extend the installed contract reader and knowledge cache identity before enabling selection. Test absent, ungenerated, stale, malformed and unsupported guides plus host policy precedence. Revert both dependency files and invalidate caches for rollback. Keep historical evaluation pins intact.
