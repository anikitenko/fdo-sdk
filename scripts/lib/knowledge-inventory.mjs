// Only trusted SDK inputs enter this index. Candidate fields never provide a
// path, selector, module name or command. Test excerpts are evidence for review,
// not a statement that a test ran, passed or proves a specific conclusion.
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { implementations } from "./knowledge-witnesses.mjs";
import { ts } from "ts-morph";
import { asciiCompare, sha256Buffer, uniqueSorted } from "./authoring-api-lib.mjs";
import { regularFile } from "./package-path.mjs";
import { declarationProject } from "./verify-sdk-identity.mjs";

const checkout = fileURLToPath(new URL("../../", import.meta.url));
const read = (root, file) => fs.readFileSync(regularFile(root, file), "utf8");
const hash = data => sha256Buffer(JSON.stringify(data));
const size = data => Buffer.byteLength(JSON.stringify(data));
const sourceOf = file => file.replace(/^dist\/@types\//, "src/").replace(/\.d\.ts$/, ".ts");
const relative = node => node.getSourceFile().getFilePath().slice(1);
const brief = ({ id, importKind, environment, deprecated }) => ({ id, importKind, environment, deprecated });

// Co-locate related public types with the modules that implement them. A new
// module always gets a domain even when no routing hint matches.
function topic({ name, declarationPath }) {
  const module = path.posix.basename(declarationPath, ".d.ts");
  if (/^DOM/.test(module)) return module === "DOM" ? "dom" : "dom-" + module.slice(3).toLowerCase();
  if (declarationPath.includes("/ui/")) {
    if (/Preview|Gallery/.test(name)) return "preview";
    if (/Toast|Progress/.test(name)) return "ui-feedback";
    if (/Accordion|Disclosure|Tab|AsyncAction|InlineAlert/.test(name)) return "ui-authoring";
    return "ui";
  }
  if (module === "types" || module === "contracts") {
    const group = [
      [/^(Stor|PluginStore)/, "storage"], [/^(HostResponse|UIMessage|PluginHandler|validateUI|validateHostMessage)/, "communication"],
      [/^(CapabilityConfiguration|PluginInit|validatePluginInit)/, "configuration"],
      [/^(validatePluginMetadata)/, "metadata"], [/^(ErrorResponse)/, "errors"],
      [/^(Sdk|SDK)/, "handshake"], [/^RenderOnLoad/, "render-on-load"], [/^ScopedWorkflow/, "workflow-tooling"],
      [/^PluginDoctor/, "plugin-doctor"], [/^(HostSSH|SSH|Secret)/, "ssh"],
      [/^(HostService|HostServices)/, "host-services"], [/^(Privileged|RequestPrivileged|HostPrivileged)/, "privileged-actions"],
      [/^(Capability|MissingCapability|PluginCapability|Network)/, "capabilities"],
      [/^(.*SerializedRender|PluginRender)/, "lifecycle"], [/^(PluginDiagnostic|PluginResource|PluginHealth)/, "diagnostics"],
      [/^AICapability/, "ai-tooling"], [/^Clipboard/, "clipboard-tooling"], [/^OperatorTool/, "operator-tooling"],
      [/^(Filesystem|Hosts|Process)/, "privileged-actions"], [/^DiagnosticFix/, "diagnostic-templates"],
      [/^Fixture/, "fixture-runtime-matrix"], [/^(Add)?QuickAction/, "quick-action-mixin"], [/^SidePanel/, "side-panel-mixin"],
    ].find(([pattern]) => pattern.test(name));
    if (group) return group[1];
  }
  const labels = {
    index: "lifecycle", FDOInterface: "lifecycle", PluginScope: "lifecycle",
    PluginRegistry: "plugin-registration", Registration: "plugin-registration",
    storageTooling: "storage", PluginMetadata: "metadata", ErrorHandler: "errors",
  };
  return labels[module] ?? module.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
}

// Build an in-memory TypeScript graph from the package allowlist. It cannot
// resolve modules through node_modules, local tsconfig paths or user code.
function graph(root, sourceRoot, pkg, api) {
  const keys = Object.keys(pkg.exports).filter(key => pkg.exports[key].types);
  assert.deepEqual(api.entrypoints.map(e => e.exportKey).sort(), keys.sort(), "Entrypoint identity mismatch");
  const paths = Object.fromEntries(api.entrypoints.map(e => [e.specifier, [sourceOf(e.dtsPath)]]));
  const project = declarationProject(root, pkg, paths);
  for (const declaration of project.getSourceFiles()) {
    const file = sourceOf(relative(declaration));
    project.createSourceFile(file, read(sourceRoot, file));
  }
  for (const file of pkg.files.filter(f => /^examples\/.*\.ts$/.test(f) && !f.endsWith(".d.ts")).sort())
    project.createSourceFile(file, read(root, file));
  for (const example of api.examples) {
    const file = project.getSourceFileOrThrow(example.path);
    assert(example.verification.passed && example.verification.method === "typescript-typecheck" &&
      example.sha256 === sha256Buffer(file.getFullText()), "Invalid verified example " + example.id);
  }
  // Local SDK Vitest suites only. Exclude host integration and live-service
  // tests, build tooling, private experiments and any nonregular files.
  for (const dir of ["tests", "tests/utils", "tests/helpers"]) {
    const directory = path.join(sourceRoot, dir);
    if (!fs.existsSync(directory)) continue;
    assert(fs.lstatSync(directory).isDirectory(), "Invalid SDK test directory");
    for (const name of fs.readdirSync(directory).sort()) {
      if (!/^[A-Za-z0-9.-]+\.ts$/.test(name) || /live/i.test(name)) continue;
      if (dir !== "tests/helpers" && !name.endsWith(".test.ts")) continue;
      const file = dir + "/" + name;
      project.createSourceFile(file, read(sourceRoot, file));
    }
  }
  const symbols = new Map();
  for (const entry of api.entrypoints) {
    const key = entry.exportKey;
    assert.equal(entry.specifier, pkg.name + key.slice(1));
    assert.equal(pkg.exports[key].types, "./" + entry.dtsPath);
    const declarations = project.getSourceFileOrThrow(entry.dtsPath).getExportedDeclarations();
    const sources = project.getSourceFileOrThrow(sourceOf(entry.dtsPath)).getExportedDeclarations();
    assert.deepEqual([...declarations.keys()].sort(), [...sources.keys()].sort(), "Source exports drift");
    assert.deepEqual([...declarations.keys()].sort(), [...entry.exportNames].sort(), "Declaration exports drift");
    for (const symbol of api.symbols.filter(s => s.exportKey === key)) {
      const { name, id, declarationPath } = symbol;
      const declaration = declarations.get(name)?.[0];
      const source = sources.get(name)?.[0];
      assert(!symbols.has(id) && id === `sym:${key}:${name}` && symbol.entrypoint === entry.specifier &&
        declaration && relative(declaration) === declarationPath && source &&
        relative(source) === sourceOf(declarationPath) && declaration.getName() === source.getName(),
      "Invalid declaration identity " + id);
      const runtime = entry.runtimeExportNames.includes(name);
      assert(runtime !== entry.typeOnlyExportNames.includes(name) && runtime === (symbol.importKind !== "type-only"),
        "Wrong import kind " + id);
      symbols.set(id, { symbol, declaration, source, domain: topic(symbol) });
    }
    assert.equal(api.symbols.filter(s => s.exportKey === key).length, declarations.size);
  }
  assert.equal(symbols.size, api.symbols.length);
  return { project, symbols };
}

function cite(kind, file, start, end, symbolIds, role) {
  const text = file.getFullText();
  if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
  const excerpt = text.slice(start, end);
  const first = Buffer.byteLength(text.slice(0, start));
  const data = { kind, ...role ? { role } : {}, path: relative(file), selector: `bytes:${first}-${first + Buffer.byteLength(excerpt)}`,
    sha256: sha256Buffer(excerpt), symbolIds: uniqueSorted(symbolIds) };
  return { id: "ev-" + hash(data).slice(0, 24), ...data, excerpt };
}

// Match actual import bindings. A local rename, a shadowed variable, a
// namespace access and identically named root and /ui exports are distinct.
function uses(file, symbols, checker, entries) {
  const bindings = new Map();
  const namespaces = new Map();
  for (const decl of file.getImportDeclarations()) {
    const module = decl.getModuleSpecifierSourceFile();
    if (!module) continue;
    const key = entries.get(relative(module));
    const namespace = decl.getNamespaceImport();
    if (namespace && key) namespaces.set(namespace.getSymbol().compilerSymbol, key);
    for (const item of decl.getNamedImports()) {
      const local = item.getAliasNode() ?? item.getNameNode();
      const binding = local.getSymbol()?.compilerSymbol;
      if (!binding) continue;
      const id = `sym:${key ?? "."}:${item.getName()}`;
      const owner = symbols.get(id);
      if (owner && (key || relative(owner.source) === relative(module))) bindings.set(binding, id);
      // Internal store test doubles exercise a public intersection contract.
      // Confirm that relationship in the actual imported alias first.
      if (relative(module) === "src/StoreJson.ts" && item.getName() === "JsonStore" &&
          module.getTypeAlias("JsonStore")?.getType().getProperty("flush")?.getDeclarations()
            .some(d => d.getParent() === symbols.get("sym:.:StoreLifecycle")?.source))
        bindings.set(binding, "sym:.:StoreWithLifecycle");
    }
  }
  const hits = [];
  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (ts.isIdentifier(node)) {
      const binding = checker.getSymbolAtLocation(node);
      let id = bindings.get(binding);
      const declaration = binding?.valueDeclaration;
      if (declaration?.type && (ts.isVariableDeclaration(declaration) || ts.isParameter(declaration) ||
          ts.isPropertyDeclaration(declaration)) && ts.isTypeReferenceNode(declaration.type))
        id ??= bindings.get(checker.getSymbolAtLocation(declaration.type.typeName));
      if (declaration && ts.isClassDeclaration(declaration)) {
        const base = declaration.heritageClauses?.find(h => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0];
        if (base) id ??= bindings.get(checker.getSymbolAtLocation(base.expression));
      }
      if (ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) {
        const target = checker.getSymbolAtLocation(node.parent.expression);
        const type = target?.valueDeclaration?.type;
        const key = namespaces.get(target) ?? (type && ts.isTypeQueryNode(type) &&
          namespaces.get(checker.getSymbolAtLocation(type.exprName)));
        if (key) id = `sym:${key}:${node.text}`;
      }
      if (symbols.has(id)) hits.push({ id, node });
    }
    ts.forEachChild(node, visit);
  }
  visit(file.compilerNode);
  return hits;
}

// Roles identify specific support surfaces, never a truth value. If a private
// shape disappears, omit its role. Source fingerprints still invalidate old
// guidance, while the public declaration/entrypoint checks stay fail-closed.
const rootId = name => "sym:.:" + name;
const calls = node => node?.getDescendantsOfKind(ts.SyntaxKind.CallExpression) ?? [];
const resolve = node => {
  const symbol = node?.getSymbol();
  return (symbol?.getAliasedSymbol() ?? symbol)?.getDeclarations()[0];
};
const callees = node => calls(node).map(c => resolve(c.getExpression())).filter(Boolean);
const property = (object, name) => name && object?.getProperty(name);
const owns = (fn, member, owner) => fn.getReturnType().getProperty(member)?.getDeclarations()
  .some(d => d.getParent() === owner);

function anchors(project, symbols, checker, entries) {
  const result = [];
  const source = name => symbols.get(rootId(name))?.source;
  const registry = source("PluginRegistry"), base = source("FDO_SDK");
  const imports = new Map();
  const emit = (role, node, owners, last = node, binder) => {
    if (!node || !last || !owners.every(name => source(name))) return;
    const file = node.getSourceFile();
    const start = node.getStart(), end = last.getEnd();
    if (last.getSourceFile() !== file || end <= start || end - start > 6400) return;
    if (!imports.has(file)) imports.set(file, uses(file, symbols, checker, entries));
    const ids = imports.get(file).filter(hit => hit.node.getStart() >= start && hit.node.end <= end).map(h => h.id);
    // A structural anchor locates evidence. Only reviewed implementations
    // can claim an outcome. Preserve raw bytes and selectors for every edit.
    if (Object.hasOwn(implementations, role)) {
      let span = file.getFullText().slice(start, end);
      if (binder) {
        // Normalize only the resolved callback declaration or reference.
        const i = binder.getStart() - start;
        assert(i >= 0 && binder.getEnd() <= end);
        span = span.slice(0, i) + "$writer" + span.slice(i + binder.getWidth());
      }
      if (sha256Buffer(span) !== implementations[role]) role = "unreviewed-" + role;
    }
    result.push(cite("source", file, start, end, [...owners.map(rootId), ...ids], role));
  };

  // Walk the implementation of each public instance member through this.*
  // calls and the actual callback passed to then(). No private helper name or
  // start/end line is required, including for the queue and write barrier.
  for (const path of ["src/StoreJson.ts", "src/StoreDefault.ts"]) {
    const file = project.getSourceFile(path);
    for (const factory of file?.getFunctions() ?? []) {
      if (!owns(factory, "flush", source("StoreLifecycle")) || !owns(factory, "set", source("StoreType"))) continue;
      const store = factory.getDescendantsOfKind(ts.SyntaxKind.ObjectLiteralExpression)
        .find(obj => property(obj, "flush") && property(obj, "set") && property(obj, "capabilities"));
      if (!store) continue;
      const lifetime = ["StoreWithLifecycle", "StoreLifecycle"];
      if (path.endsWith("StoreDefault.ts")) {
        emit("memory-store", factory, [...lifetime, "StoreType", "StoreCapabilities"]);
        continue;
      }
      const set = property(store, "set"), flush = property(store, "flush");
      const helper = method => calls(method).map(call => call.getExpression())
        .filter(expr => expr.getExpression?.().getKind() === ts.SyntaxKind.ThisKeyword)
        .map(expr => property(store, expr.getName?.())).find(Boolean);
      const save = helper(set);
      const barrier = helper(flush);
      const callback = calls(save).find(call => call.getExpression().getName?.() === "then")?.getArguments()[0];
      const writer = resolve(callback);
      emit("json-set", set, ["StoreWithLifecycle", "StoreType"]);
      emit("json-save", save, ["StoreWithLifecycle", "StoreType"], save, writer && callback);
      emit("json-flush", barrier && barrier.getStart() < flush.getStart() ? barrier : flush, lifetime, flush);
      if (writer?.getSourceFile() === file) emit("json-write", writer, lifetime, writer, writer.getNameNode?.());
      emit("json-capabilities", property(store, "capabilities"), [...lifetime, "StoreCapabilities"]);
    }
  }

  const method = name => registry?.getStaticMethod?.(name);
  const use = method("useStore"), grant = source("requireStorageBackendCapability");
  const storage = ["PluginRegistry", "StoreWithLifecycle", "requireStorageBackendCapability"];
  if (grant && callees(use).includes(grant) && resolve(use.getReturnTypeNode()?.getTypeName?.()) === source("StoreWithLifecycle")) {
    emit("use-store", use, storage);
    const json = use.getDescendantsOfKind(ts.SyntaxKind.PropertyAccessExpression).map(resolve)
      .map(d => d?.getInitializerIfKind?.(ts.SyntaxKind.ObjectLiteralExpression)?.getProperty("json")).find(Boolean);
    if (json?.getDescendantsOfKind(ts.SyntaxKind.IfStatement).some(branch =>
      branch.getExpression().getOperand?.().getName?.() === "storageRoot" &&
      branch.getDescendantsOfKind(ts.SyntaxKind.ThrowStatement).length))
      emit("storage-root", json, ["PluginRegistry", "StoreWithLifecycle"]);
    const checks = calls(grant).filter(c => resolve(c.getExpression()) === source("requireCapability"));
    const prefix = checks.flatMap(c => c.getArguments()[0]?.getDescendantsOfKind(ts.SyntaxKind.Identifier) ?? [])
      .map(resolve).find(d => d?.getInitializer?.()?.getLiteralValue?.() === "storage.");
    if (checks.length === 2 && checks[0].getArguments()[0]?.getLiteralValue?.() === "storage" && prefix) {
      emit("storage-grants", grant, storage);
      emit("storage-prefix", prefix, storage);
    }
  }
  emit("constructor", base?.getConstructors?.()[0], ["FDO_SDK"]);
  emit("track-resource", base?.getInstanceMethod?.("trackResource"), ["FDO_SDK"]);
  emit("dispose", base?.getInstanceMethod?.("dispose"), ["FDO_SDK"]);
  emit("register-plugin", method("registerPlugin"), ["PluginRegistry"]);
  emit("register-handler", method("registerHandler"), ["PluginRegistry"]);
  emit("configure-storage", method("configureStorage"), ["PluginRegistry"]);
  emit("configure-capabilities", method("configureCapabilities"), ["PluginRegistry"]);
  const init = method("callInit");
  const sync = callees(init).find(d => d.getParent() === registry && d.getScope?.() === "private" &&
    d.getDescendantsOfKind(ts.SyntaxKind.ThrowStatement).length && d.getDescendantsOfKind(ts.SyntaxKind.PropertyAccessExpression)
      .some(access => access.getName() === "then"));
  emit("call-init", init, ["PluginRegistry"]);
  emit("sync-init", sync, ["PluginRegistry"]);
  const communicator = project.getSourceFile("src/Communicator.ts");
  const dispatch = calls(communicator).find(c => c.getArguments()[0]?.getName?.() === "UI_MESSAGE" &&
    c.getExpression().getName?.() === "on" && callees(c).includes(method("callHandler")));
  emit("message-dispatch", dispatch, ["PluginRegistry"]);

  const generate = source("createRenderOnLoadActionsSource"), define = source("defineRenderOnLoadActions");
  const linked = generate && callees(define).includes(generate);
  if (linked) emit("define-actions", define, ["defineRenderOnLoadActions", "createRenderOnLoadActionsSource"]);
  const cleanup = generate?.getDescendantsOfKind(ts.SyntaxKind.TemplateMiddle)
    .find(span => /addEventListener\(["']pagehide["']/.test(span.getText()) && span.getText().includes("removeEventListener"));
  emit("pagehide", cleanup, ["createRenderOnLoadActionsSource", ...linked ? ["defineRenderOnLoadActions"] : []]);

  const tabs = source("mountTabs");
  if (tabs && resolve(tabs.getReturnTypeNode()?.getTypeName?.()) === source("TabsController"))
    emit("tabs-controller", tabs, ["mountTabs", "TabsController"]);
  const dialog = source("mountDialog");
  const mount = callees(dialog).find(fn => fn.getSourceFile() === dialog.getSourceFile());
  const cleanupCall = calls(mount).find(c => c.getArguments()[1]?.getLiteralValue?.() === "pagehide");
  const destroy = resolve(cleanupCall?.getArguments()[2]);
  if (destroy && resolve(dialog.getReturnTypeNode()?.getTypeName?.()) === source("DialogController")) {
    emit("dialog-mount", dialog, ["mountDialog", "DialogController"]);
    emit("dialog-controller", destroy, ["mountDialog", "DialogController"]);
    emit("dialog-pagehide", cleanupCall, ["mountDialog", "DialogController"]);
  }
  return result;
}

// Select particular executable test bodies, not title matches or unrelated
// occurrences of API words. Link tested wrappers only through their actual
// call paths. The packet carries no "passed" or entailment flag.
function testAnchor(file, block, ids, sources) {
  const body = block.arguments.at(-1)?.body?.getText() ?? "";
  const has = name => ids.includes(rootId(name));
  const add = (...names) => ids.push(...names.map(rootId));
  if (file === "tests/StoreJson.lifecycle.test.ts" && has("StoreWithLifecycle") && body.includes(".flush")) {
    add("StoreLifecycle");
    if (body.includes("pendingWrites") && body.includes("toHaveBeenCalledTimes")) return "json-overlap-test";
    if (body.includes("rejects.toThrow") && body.includes("resolves.toBeUndefined")) {
      if (body.includes("writeFailures")) return "json-failure-test";
      const writes = body.match(/\b\w+\.set\([^)]+\)/g);
      if (writes?.length === 2 && writes[0] === writes[1]) return "json-retry-test";
    }
  }
  if (file === "tests/StoreDefault.lifecycle.test.ts" && has("StoreWithLifecycle") &&
      body.includes("persistent") && body.includes("toBe(false)") && body.includes(".flush")) {
    add("StoreLifecycle", "StoreCapabilities");
    return "memory-test";
  }
  if (file === "tests/PluginRegistry.test.ts" && has("PluginRegistry")) {
    if (body.includes(".registerPlugin(") && body.includes(".callInit(") && body.includes(".toHaveBeenCalled()"))
      return "register-test";
    if (body.includes('.useStore("json")') && body.includes('granted: ["storage", "storage.json"]') &&
        sources.has("storage-root")) {
      add("StoreWithLifecycle");
      if (body.includes(".toThrow(") && body.includes("configured storage root")) return "storage-root-test";
      if (body.includes(".configureStorage(") && body.includes("_filePath")) {
        add("requireStorageBackendCapability");
        return "storage-success-test";
      }
    }
    if (body.includes('.useStore("json")') && body.includes(".toThrow(") && sources.has("storage-grants") &&
        /Capability "storage(\.json)?" is required/.test(body)) {
      add("StoreWithLifecycle", "requireStorageBackendCapability");
      return body.includes('Capability "storage.json"') ? "storage-leaf-test" : "storage-base-test";
    }
  }
  if (file === "tests/PluginLifecycle.test.ts" && has("PluginRegistry")) {
    if (body.includes("Promise.reject(") && body.includes("must be synchronous")) return "async-init-test";
    if (has("FDO_SDK") && body.includes(".trackResource(") && body.includes(".shutdown(")) return "cleanup-test";
  }
  if (file === "tests/Communicator.test.ts" && has("PluginRegistry") && sources.has("message-dispatch") &&
      body.includes(".UI_MESSAGE") && body.includes("handler:") && body.includes(".callHandler).toHaveBeenCalledWith")) {
    add("UIMessageResponse");
    return "message-test";
  }
  if (file === "tests/utils/renderOnLoad.lifecycle.test.ts" && body.includes("pagehide")) {
    if (has("defineRenderOnLoadActions")) return "define-pagehide-test";
    if (has("createRenderOnLoadActionsSource")) return "pagehide-test";
  }
  if (file === "tests/ui.authoring.test.ts" && has("mountTabs") && sources.has("tabs-controller") &&
      body.includes(".select(") && body.includes(".destroy()")) {
    add("TabsController");
    return "disabled-tabs-test";
  }
  if (file === "tests/ui.components.test.ts" && has("mountDialog") && sources.has("dialog-controller") &&
      body.includes(".destroy()") && body.includes("UI_DESTROYED")) {
    add("DialogController");
    return "dialog-destroy-test";
  }
}


// Discover same-receiver member sequences in SDK tests. Resolve both the
// receiver binding and the public member declaration. These are syntax
// observations, not a statement about runtime order or causal entailment.
function memberTraces(block, checker, symbols) {
  const receivers = new Map();
  const traces = [];
  function visit(node) {
    ts.forEachChild(node, visit);
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
    const { expression: receiver, name } = node.expression;
    if (!ts.isIdentifier(receiver)) return;
    const binding = checker.getSymbolAtLocation(receiver);
    const owner = checker.getResolvedSignature(node)?.declaration?.parent;
    if (!binding || !owner) return;
    const targets = [...symbols].filter(([, s]) => s.source.compilerNode === owner &&
      s.declaration.getMethod?.(name.text) && !s.symbol.deprecated).map(([id]) => id);
    if (!targets.length) return;
    if (!receivers.has(binding)) receivers.set(binding, { calls: [], reads: new Map() });
    const { calls, reads } = receivers.get(binding);
    calls.push({ member: name.text, targets });
    let value = node;
    while (ts.isPropertyAccessExpression(value.parent)) value = value.parent;
    const expect = value.parent;
    if (!ts.isCallExpression(expect) || expect.expression.getText() !== "expect" || expect.arguments[0] !== value) return;
    const matcher = expect.parent;
    if (!ts.isPropertyAccessExpression(matcher) || !ts.isCallExpression(matcher.parent) ||
        !["toBe", "toEqual"].includes(matcher.name.text)) return;
    const expected = matcher.parent.arguments[0];
    if (!expected || !(ts.isLiteralExpression(expected) || [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(expected.kind))) return;
    const key = value.getText();
    const previous = reads.get(key);
    reads.set(key, { index: calls.length, literal: expected.getText() });
    if (!previous || calls.length - previous.index > 6) return;
    const sequence = calls.slice(previous.index);
    if (sequence.length < 2) return;
    for (const subject of targets.filter(id => sequence.every(op => op.targets.includes(id)))) {
      traces.push({ subject, operations: sequence.map(op => op.member),
        outcome: previous.literal === expected.getText() ? "state-unchanged" : "state-changed" });
    }
  }
  visit(block);
  // Also expose observed compositions without assigning them a behavioral
  // guarantee. The model chooses useful subsequences and proposes their intent.
  for (const { calls } of receivers.values()) {
    if (calls.length < 2) continue;
    const sequence = calls.slice(-6);
    for (const subject of sequence[0].targets.filter(id => sequence.every(op => op.targets.includes(id)))) {
      traces.push({ subject, operations: sequence.map(op => op.member), outcome: "exercised-together" });
    }
  }
  return traces;
}

function samples(project, symbols, api, traces) {
  const checker = project.getTypeChecker().compilerObject;
  const entries = new Map(api.entrypoints.map(e => [sourceOf(e.dtsPath), e.exportKey]));
  const result = anchors(project, symbols, checker, entries);
  const sources = new Set(result.map(e => e.role.replace(/^unreviewed-/, "")));
  for (const file of project.getSourceFiles().sort((a, b) => asciiCompare(relative(a), relative(b)))) {
    const name = relative(file);
    if (!/^(examples|tests)\//.test(name) || name.startsWith("tests/helpers/")) continue;
    const kind = name.startsWith("tests/") ? "test" : "example";
    const buckets = new Map();
    for (const { id, node } of uses(file, symbols, checker, entries)) {
      const block = ts.findAncestor(node, n => kind === "test"
        ? ts.isCallExpression(n) && ts.isIdentifier(n.expression) && ["test", "it"].includes(n.expression.text)
        : ts.isMethodDeclaration(n) || ts.isFunctionDeclaration(n) || ts.isSourceFile(n.parent));
      if (!block || block.getWidth() > 3000) continue;
      if (kind === "test" && !/\b(expect|assert)\b/.test(block.getText())) continue;
      if (!buckets.has(block)) buckets.set(block, []);
      buckets.get(block).push(id);
    }
    for (const [block, ids] of buckets) {
      if (/process\.env|(?:password|credential|token|authorization|api.?key)\s*[=:]\s*["'`]/i.test(block.getText())) continue;
      const role = kind === "test" ? testAnchor(name, block, ids, sources) : undefined;
      const item = cite(kind, file, block.getStart(), block.end, ids.filter(id => symbols.has(id)), role);
      result.push(item);
      if (kind === "test") traces.set(item.path + item.selector, memberTraces(block, checker, symbols));
    }
  }
  return result.map(e => {
    if (!e.role || !/^(?:unreviewed-)?(dialog|tabs|disabled-tabs)-/.test(e.role)) return e;
    const ids = new Set(e.symbolIds);
    for (const id of e.symbolIds) {
      const other = id.replace("sym:.:", "sym:./ui:");
      if (symbols.get(other)?.declaration === symbols.get(id)?.declaration &&
          symbols.get(other)?.source === symbols.get(id)?.source) ids.add(other);
    }
    const { id, excerpt, ...data } = e;
    data.symbolIds = [...ids].sort();
    return { id: "ev-" + hash(data).slice(0, 24), ...data, excerpt };
  });
}

// Normative authoring context bounds interpretation. These fields are
// included in the packet digest, never rewritten or used as model citations.
function authorityFor(topic, semantics) {
  const { environmentBoundaries, lifecycle, serialization, permissions, idempotency, errorStates } = semantics;
  const view = /^(ui|dom|preview|render-on-load)(-|$)/.test(topic);
  const plugin = ["lifecycle", "plugin-registration", "configuration", "metadata"].includes(topic);
  return {
    environmentBoundaries,
    ...(view || plugin ? { lifecycle, idempotency } : {}),
    ...(view || topic === "lifecycle" ? { serialization } : {}),
    ...(!view || topic === "render-on-load" ? { permissions } : {}),
    ...(!view ? { errorStates } : {}),
  };
}

function packetFor(domain, group, records, symbols, versions, dependencies, contracts, authority, traces) {
  const locals = new Set(group.map(g => g.symbol.id));
  const packet = { domain, versions, authority, symbols: group.map(g => brief(g.symbol)), references: [], evidence: [] };
  const declared = new Map();
  for (const { declaration, symbol } of group) {
    if (!declared.has(declaration)) declared.set(declaration, []);
    declared.get(declaration).push(symbol.id);
  }
  for (const [node, ids] of declared) {
    const start = node.getStart();
    packet.evidence.push(cite("declaration", node.getSourceFile(), start, Math.min(node.getEnd(), start + 3800), ids));
  }
  const sources = [];
  for (const { symbol, source } of group) {
    if (symbol.importKind === "type-only") continue;
    const parts = source.getMethods?.().filter(m => m.getScope() === "public") ?? [source];
    for (const part of parts) {
      const start = part.getStart();
      const evidence = cite("source", part.getSourceFile(), start, Math.min(part.getEnd(), start + 2500), [symbol.id]);
      if (!records.some(e => e.path === evidence.path && e.selector === evidence.selector)) sources.push(evidence);
    }
  }
  const related = records.filter(e => e.symbolIds.some(id => locals.has(id)));
  // Balance evidence kinds before filling any spare space. Prefer examples and
  // tests exercising multiple APIs to isolated imports. Omitted samples are
  // counted rather than presented as exhaustive analysis.
  const overlap = e => e.symbolIds.filter(id => locals.has(id)).length +
    (domain === "lifecycle" && e.path === "tests/PluginLifecycle.test.ts" ? 10 : 0) +
    (domain === "storage" && e.path === "tests/StoreJson.lifecycle.test.ts" ? 10 : 0);
  const priority = related.filter(e => e.role);
  const queues = ["source", "example", "test"].map(kind => [
    ...related.filter(e => !e.role && e.kind === kind).sort((a, b) => overlap(b) - overlap(a) || b.symbolIds.length - a.symbolIds.length),
    ...kind === "source" ? sources : [],
  ]);
  const references = new Set();
  let bytes = size(packet);
  let omitted = 0;
  while (priority.length || queues.some(q => q.length)) {
    for (const q of priority.length ? [priority] : queues) {
      const item = q.shift();
      if (!item) continue;
      const extra = item.symbolIds.filter(id => !locals.has(id) && !references.has(id));
      const added = size(item) + size(extra.map(id => brief(symbols.get(id).symbol))) + 2;
      if (bytes + added > 31500 || packet.evidence.length >= 48) {
        omitted++;
        continue;
      }
      bytes += added;
      packet.evidence.push(item);
      extra.forEach(id => references.add(id));
    }
  }
  packet.references = [...references].sort().map(id => brief(symbols.get(id).symbol));
  packet.omittedSamples = omitted;
  // Invalidate linked implementations too. A class mentioned solely in an
  // example/test binds its entire class body, but does not drag in unrelated
  // private backends of every method. A class operation supported by source
  // and all referenced functions also bind their transitive imports.
  const owned = new Set([...locals, ...packet.evidence.filter(e => e.kind === "source").flatMap(e => e.symbolIds)]);
  packet.inputsSha256 = hash([contracts, [...locals, ...references].map(id =>
    !owned.has(id) && dependencies.classes.has(id) ? dependencies.classes.get(id) : dependencies.implementations.get(id)),
    uniqueSorted(packet.evidence.filter(e => e.kind !== "declaration").map(e => e.path))
      .map(file => dependencies.files.get(file))]);
  const sequences = [];
  for (const e of packet.evidence.filter(e => e.kind === "test")) {
    for (const trace of traces.get(e.path + e.selector) ?? []) {
      if (!locals.has(trace.subject) || !e.symbolIds.includes(trace.subject) ||
          !packet.evidence.some(s => s.kind === "source" && s.symbolIds.includes(trace.subject))) continue;
      const next = { ...trace, test: e.id };
      if (size([...sequences, next]) <= 640 && size(packet) + size([...sequences, next]) < 32600)
        sequences.push(next);
    }
  }
  if (sequences.length) packet.sequences = sequences;
  packet.digest = hash(packet);
  assert(size(packet) <= 32768, "Oversized packet " + domain);
  return packet;
}

// Module-local implementation changes include internal helpers and setup for
// cited tests. Follow imports, not barrel re-exports. Shared types are bound by
// their declaration and referenced type graph, not by the entire types file.
function fingerprints(project, symbols, api, contracts) {
  const files = new Map();
  const imports = new Map();
  for (const file of project.getSourceFiles()) {
    const name = relative(file);
    files.set(name, sha256Buffer(file.getFullText()));
    if (name.startsWith("dist/")) continue;
    const modules = file.getImportDeclarations().filter(d => !d.isTypeOnly())
      .map(d => d.getModuleSpecifierSourceFile()).filter(Boolean).map(relative);
    imports.set(name, modules.filter(f => name.startsWith("src/")
      ? !/\/(types|index)\.ts$/.test(f)
      : !f.startsWith("src/")));
  }
  const moduleHashes = new Map();
  function implementation(name) {
    if (!moduleHashes.has(name)) {
      const closure = new Set([name]);
      for (const module of closure) for (const dependency of imports.get(module) ?? []) closure.add(dependency);
      moduleHashes.set(name, hash([...closure].sort().map(f => [f, files.get(f)])));
    }
    return moduleHashes.get(name);
  }
  const implementations = new Map(), classes = new Map();
  const types = new Map([...symbols.values()].map(({ symbol, declaration }) =>
    [symbol.entrypoint + ":" + symbol.name, declaration]));
  for (const [id, { symbol, declaration, source, domain }] of symbols) {
    const required = new Set(symbol.relatedTypeIds);
    for (const key of required) for (const dep of api.typeGraph[key].dependencies) required.add(dep);
    const graph = [...required].sort().map(key => {
      const node = api.typeGraph[key];
      if (node.visibility !== "public") return [node, files.get(node.declarationPath)];
      const type = types.get(node.importSpecifier + ":" + node.name);
      assert(type && relative(type) === node.declarationPath, "Type identity mismatch " + key);
      return [node, type.getText()];
    });
    const file = relative(source);
    const identity = hash([symbol, declaration.getText(), graph, source.getText(),
      contracts[domain.split("-")[0]], domain === "preview" ? contracts.ui : null]);
    if (symbol.kind === "class") classes.set(id, hash([identity, files.get(file)]));
    implementations.set(id, hash([identity, file.endsWith("/types.ts") ? null : implementation(file)]));
  }
  // A fixture can change the meaning of an unchanged test body.
  return { files: new Map([...files].map(([name, digest]) =>
    [name, /^(examples|tests)\//.test(name) ? implementation(name) : digest])), implementations, classes };
}

export function inventory(root = checkout, sourceRoot = checkout) {
  const json = file => JSON.parse(read(root, file));
  const pkg = json("package.json");
  const api = json("dist/authoring-api.json");
  const dom = json("dist/dom-authoring-contract.json");
  const components = json("dist/ui-components.json");
  const previews = json("dist/ui-previews.json");
  const load = createRequire(regularFile(root, "package.json"));
  const runtime = regularFile(root, "dist/fdo-sdk.bundle.js");
  delete load.cache[runtime];
  const handshake = load(runtime).getSdkHandshake();
  assert.equal(api.package.name, pkg.name);
  for (const v of [api.package.version, dom.sdkVersion, components.sdkVersion, handshake.sdkVersion])
    assert.equal(v, pkg.version, "Package identity mismatch");
  assert.equal(handshake.apiVersion, api.package.sdkApiVersion);
  assert.equal(previews.componentContractVersion, components.contractVersion);
  const versions = { sdkApi: handshake.apiVersion, handshake: handshake.contractVersion,
    capabilities: handshake.capabilitySchemaVersion, authoring: api.schemaVersion, dom: dom.contractVersion,
    components: components.contractVersion, previews: previews.contractVersion };
  const { project, symbols } = graph(root, sourceRoot, pkg, api);
  const traces = new Map();
  const records = samples(project, symbols, api, traces);
  const contract = (name, document) => hash([json("dist/" + name + ".schema.json"), { ...document, sdkVersion: undefined }]);
  const contracts = {
    dom: contract("dom-authoring-contract", dom), ui: contract("ui-components", components),
    preview: contract("ui-previews", previews), handshake: hash(handshake.featureFlags),
    authoring: hash(json("dist/authoring-api.schema.json")),
  };
  const dependencies = fingerprints(project, symbols, api, contracts);
  const groups = new Map();
  for (const entry of symbols.values()) {
    const { domain } = entry;
    if (!groups.has(domain)) groups.set(domain, []);
    groups.get(domain).push(entry);
  }
  const packets = [];
  for (const domain of [...groups.keys()].sort(asciiCompare)) {
    const family = domain.split("-")[0];
    const scope = [contracts.authoring, contracts[family]];
    const relevantVersions = { sdkApi: versions.sdkApi, authoring: versions.authoring };
    if (["ui", "dom", "preview"].includes(family)) relevantVersions.dom = versions.dom;
    if (["ui", "preview"].includes(family)) relevantVersions.components = versions.components;
    if (family === "preview") relevantVersions.previews = versions.previews;
    if (!["ui", "dom", "preview"].includes(family)) {
      relevantVersions.handshake = versions.handshake;
      relevantVersions.capabilities = versions.capabilities;
    }
    if (domain === "preview") scope.push(contracts.ui);
    if (domain === "storage") scope.push(hash(["src/StoreDefault.ts", "src/StoreJson.ts"].map(f => dependencies.files.get(f))));
    if (domain === "communication") scope.push(dependencies.files.get("src/Communicator.ts"));
    let group = [];
    let bytes = 0;
    let index = 1;
    const flush = () => {
      const name = index === 1 ? domain : domain + "-" + index;
      assert(/^[a-z][a-z0-9-]{0,47}$/.test(name) && !packets.some(p => p.domain === name), "Invalid domain " + name);
      packets.push(packetFor(name, group, records, symbols, relevantVersions, dependencies, scope, authorityFor(domain, api.semantics), traces));
      index++;
      bytes = 0;
      group = [];
    };
    for (const entry of groups.get(domain)) {
      const extra = size(entry.declaration.getText().slice(0, 3800)) + size(brief(entry.symbol)) + 320;
      if (bytes + extra > 20000 || group.length >= 30) flush();
      bytes += extra;
      group.push(entry);
    }
    flush();
  }
  const contractSha256 = hash([pkg.name, versions, contracts, api.entrypoints, api.semantics, api.typeGraph, api.symbols]);
  const sourceSha256 = hash([contractSha256, packets.map(p => p.digest)]);
  return { versions, contractSha256, sourceSha256, packets };
}
