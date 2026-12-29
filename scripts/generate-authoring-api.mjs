import { regularFile } from "./lib/package-path.mjs";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { Node, Project } from "ts-morph";
import {
  AUTHORING_API_SCHEMA_VERSION,
  DEFAULT_MAX_BYTES,
  asciiCompare,
  computeContentsSha256,
  formatBytes,
  normalizePosixPath,
  parseCliArgs,
  sha256File,
  uniqueSorted,
} from "./lib/authoring-api-lib.mjs";

const require = createRequire(import.meta.url);
const root = process.cwd();
const args = parseCliArgs(process.argv.slice(2));

const outPath = path.resolve(root, typeof args.out === "string" ? args.out : "dist/authoring-api.json");
const schemaSourcePath = regularFile(root, "scripts/authoring-api.schema.json");
const schemaDestPath = path.resolve(root, "dist/authoring-api.schema.json");
const tarballPath = typeof args.tarball === "string" ? path.resolve(root, args.tarball) : null;
const skipExampleCheck = args["skip-example-check"] === true;
const stampFromPath = typeof args["stamp-from"] === "string" ? path.resolve(root, args["stamp-from"]) : null;
const maxBytes = typeof args["max-bytes"] === "string" ? Number(args["max-bytes"]) : DEFAULT_MAX_BYTES;

if (!Number.isInteger(maxBytes) || maxBytes < 1024) {
  throw new Error(`Invalid --max-bytes value: ${args["max-bytes"]}`);
}

const pkg = JSON.parse(fs.readFileSync(regularFile(root, "package.json"), "utf8"));
const packageName = pkg.name;
const packageVersion = pkg.version;

// Entrypoints exposed as importable JS/TS modules (excluding JSON/HTML assets).
const ENTRYPOINT_CONFIG = [
  {
    exportKey: ".",
    specifier: packageName,
    environment: "shared",
    allowedEnvironments: ["backend", "frontend", "shared"],
  },
  {
    exportKey: "./ui",
    specifier: `${packageName}/ui`,
    environment: "frontend",
    allowedEnvironments: ["frontend", "shared"],
  },
];

// Curated minimal verified examples shipped inside the tarball.
const EXAMPLE_CONFIG = [
  {
    id: "ex:minimal-plugin",
    title: "Minimal plugin lifecycle fixture",
    path: "examples/fixtures/minimal-plugin.fixture.ts",
    environments: ["backend"],
  },
  {
    id: "ex:basic-plugin",
    title: "Basic plugin starter",
    path: "examples/01-basic-plugin.ts",
    environments: ["backend"],
  },
  {
    id: "ex:error-handling-fixture",
    title: "Error handling plugin fixture",
    path: "examples/fixtures/error-handling-plugin.fixture.ts",
    environments: ["backend"],
  },
  {
    id: "ex:storage-fixture",
    title: "Storage capabilities plugin fixture",
    path: "examples/fixtures/storage-plugin.fixture.ts",
    environments: ["backend"],
  },
  {
    id: "ex:operator-custom-tool-fixture",
    title: "Operator custom tool plugin fixture",
    path: "examples/fixtures/operator-custom-tool-plugin.fixture.ts",
    environments: ["backend"],
  },
  {
    id: "ex:sdk-ui-components",
    title: "SDK UI components markup and frontend mount",
    path: "examples/14-sdk-ui-components.ts",
    environments: ["backend", "frontend"],
  },
  {
    id: "ex:feedback-components",
    title: "Feedback components (progress bar and toast)",
    path: "examples/15-feedback-components.ts",
    environments: ["backend", "frontend"],
  },
  {
    id: "ex:authoring-components",
    title: "Authoring components (tabs, disclosure, accordion, alert, toast region, async action button)",
    path: "examples/16-authoring-components.ts",
    environments: ["backend", "frontend"],
  },
  {
    id: "ex:overlay-patterns",
    title: "Overlay patterns and renderOnLoad composition",
    path: "examples/13-overlay-patterns.ts",
    environments: ["backend", "frontend"],
  },
  {
    id: "ex:ai-assistant-operation",
    title: "AI assistant backend operation lifecycle",
    path: "examples/ai-assistant-operation.ts",
    environments: ["backend"],
  },
  {
    id: "ex:ai-desktop-session",
    title: "AI desktop backend session lifecycle",
    path: "examples/ai-desktop-session.ts",
    environments: ["backend"],
  },
  {
    id: "ex:ai-isolated-browser",
    title: "AI isolated browser backend session lifecycle",
    path: "examples/ai-isolated-browser.ts",
    environments: ["backend"],
  },
  {
    id: "ex:scoped-process-session",
    title: "Scoped process session lifecycle",
    path: "examples/scoped-process-session.ts",
    environments: ["backend"],
  },
  {
    id: "ex:scoped-process-operation",
    title: "Scoped process operation plan, status, and cancellation",
    path: "examples/scoped-process-operation.ts",
    environments: ["backend"],
  },
];

// Environment classification rules grounded in actual module/export boundaries.
const BACKEND_EXACT = new Set([
  "FDO_SDK",
  "SecretStore",
  "SSHClient",
  "HostServiceError",
  "PluginScope",
  "PluginCleanup",
  "PluginDisposeReport",
  "PluginRegistry",
  "SharedLogic",
  "SharedLogicError",
  "atomicWriteFile",
  "atomicWriteFileSync",
  "pify",
  "runWithSudo",
  "handler",
  "sharedFunction",
  "SharedFunctionOptions",
  "handleError",
  "applySdkMigrationCodemod",
  "listAIDesktopChoices",
  "openAIDesktopSession",
  "listAIBrowserEngines",
  "launchAIBrowserSession",
  "listAIAssistants",
  "startAIOperation",
  "AIOperationError",
  "ScopedProcessError",
  "requestScopedProcessStart",
  "requestScopedProcessStop",
  "requestScopedProcessOperationStart",
  "getScopedProcessOperationStatus",
  "listScopedProcessOperations",
  "requestScopedProcessOperationStop",
  "cancelScopedProcessOperation",
  "requestPrivilegedAction",
  "requestPrivilegedActionFromEnvelope",
  "createPrivilegedActionBackendRequest",
  "extractPrivilegedActionRequest",
  "requestOperatorTool",
  "requestScopedProcessExec",
  "requestScopedWorkflow",
  "requestClipboardRead",
  "requestClipboardWrite",
  "dispatchSharedLogic",
  "configureSharedLogic",
  "cancelSharedLogicInvocation",
  "QuickActionMixin",
  "SidePanelMixin",
]);

const BACKEND_SOURCE_SUFFIXES = [
  "/utils/aiDesktopSessions.d.ts",
  "/utils/aiBrowserSessions.d.ts",
  "/utils/aiOperations.d.ts",
  "/utils/hostServices.d.ts",
  "/utils/scopedProcesses.d.ts",
  "/utils/processOperationContract.d.ts",
  "/utils/processDiagnostics.d.ts",
  "/utils/atomic.d.ts",
  "/utils/runWithSudo.d.ts",
  "/utils/pify.d.ts",
  "/utils/migrationCodemod.d.ts",
  "/decorators/ErrorHandler.d.ts",
  "/decorators/Registration.d.ts",
  "/PluginScope.d.ts",
  "/PluginRegistry.d.ts",
  "/SharedLogic.d.ts",
];

const FRONTEND_EXACT = new Set([
  "disposeRenderOnLoadActions",
  "UICloseReason",
]);

const SYMBOL_SEMANTICS = {
  FDO_SDK: {
    lifecycle: "Constructor registers plugin in PluginRegistry; host calls init(), then render() and renderOnLoad(); dispose() runs idempotent cleanup.",
    serialization: "serializeRender() requires a synchronous string; serializeRenderOnLoad() requires a synchronous string, function, or defineRenderOnLoad() module.",
    idempotency: "dispose() caches and returns the same Promise on repeat calls; cleanup hooks passed to trackResource()/onDispose() should be idempotent.",
    errorStates: "Async promises returned from render() or renderOnLoad() throw synchronously and log the rejection.",
  },
  SecretStore: {
    permissions: "Backend-only, host-managed universal secret storage. Requires declared secrets capabilities.",
  },
  SSHClient: {
    permissions: "Backend-only SSH execution using host-managed profiles. Requires declared SSH capabilities.",
  },
  DOM: {
    serialization: "Use new DOM().collectStylesFrom() for isolated markup/style generation without mutating global style sheets.",
  },
  requestScopedProcessStart: {
    permissions: "Requires host-configured process scope plus system.process.start, system.process.exec, and system.process.scope.<scope> capabilities.",
  },
  startAIOperation: {
    permissions: "Requires declared AI capability bundle grants (for example assistants.list and browser.inspect).",
    errorStates: "Throws AIOperationError with structured AIFailureCode values on failure.",
  },
};

function cleanTypeText(raw, maxLen = 220) {
  let text = String(raw || "")
    .replace(/import\("[^"]+"\)\./g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length > maxLen) {
    text = `${text.slice(0, maxLen - 1).trimEnd()}…`;
  }
  return text;
}

function extractJsDocInfo(decls) {
  let summary = null;
  let deprecated = false;
  let deprecationMessage = null;
  let envHint = null;

  for (const decl of decls) {
    if (typeof decl.getJsDocs !== "function") continue;
    for (const doc of decl.getJsDocs()) {
      const desc = doc.getDescription().replace(/\s+/g, " ").trim();
      if (!summary && desc) {
        const firstSentence = desc.split(/(?<=[.!?])\s+/)[0] || desc;
        summary = firstSentence.length > 220 ? `${firstSentence.slice(0, 219).trimEnd()}…` : firstSentence;
      }
      if (/backend-only/i.test(desc)) envHint = "backend";
      else if (/frontend-only/i.test(desc)) envHint = "frontend";
      for (const tag of doc.getTags()) {
        if (tag.getTagName() === "deprecated") {
          deprecated = true;
          const comment = tag.getCommentText()?.replace(/\s+/g, " ").trim() || null;
          if (comment && !deprecationMessage) deprecationMessage = comment;
        }
      }
    }
  }

  return { summary, deprecated, deprecationMessage, envHint };
}

function classifySymbolEnvironment({ name, exportKey, declarationPath, envHint }) {
  if (exportKey === "./ui") {
    if (name.startsWith("mount") || name.endsWith("Controller") || name.endsWith("MountOptions") || name === "UICloseReason") {
      return "frontend";
    }
    if (envHint === "frontend") return "frontend";
    return "shared";
  }

  if (BACKEND_EXACT.has(name) || BACKEND_SOURCE_SUFFIXES.some((s) => declarationPath.endsWith(s))) {
    return "backend";
  }
  if (
    FRONTEND_EXACT.has(name) ||
    name.startsWith("mount") ||
    name.endsWith("Controller") ||
    name.endsWith("MountOptions")
  ) {
    return "frontend";
  }
  if (envHint === "backend" || envHint === "frontend") {
    return envHint;
  }
  return "shared";
}

function getSymbolKind(decls, importKind) {
  for (const decl of decls) {
    if (Node.isClassDeclaration(decl)) return "class";
    if (Node.isFunctionDeclaration(decl)) return "function";
    if (Node.isEnumDeclaration(decl)) return "enum";
    if (Node.isModuleDeclaration(decl)) return "namespace";
  }
  if (importKind === "runtime") {
    return "const";
  }
  for (const decl of decls) {
    if (Node.isInterfaceDeclaration(decl)) return "interface";
    if (Node.isTypeAliasDeclaration(decl)) return "type";
  }
  return "type";
}

function getNodeKind(node) {
  if (Node.isClassDeclaration(node)) return "class";
  if (Node.isInterfaceDeclaration(node)) return "interface";
  if (Node.isTypeAliasDeclaration(node)) return "type";
  if (Node.isEnumDeclaration(node)) return "enum";
  return "unknown";
}

function isRuntimeDeclaration(decl) {
  return (
    Node.isClassDeclaration(decl) ||
    Node.isFunctionDeclaration(decl) ||
    Node.isVariableDeclaration(decl) ||
    Node.isEnumDeclaration(decl) ||
    Node.isModuleDeclaration(decl)
  );
}

function isTypeDeclaration(decl) {
  return (
    Node.isInterfaceDeclaration(decl) ||
    Node.isTypeAliasDeclaration(decl) ||
    Node.isClassDeclaration(decl) ||
    Node.isEnumDeclaration(decl)
  );
}

function formatParamSignature(param) {
  const rest = param.isRestParameter() ? "..." : "";
  const optional = !param.isRestParameter() && param.isOptional() ? "?" : "";
  const typeText = cleanTypeText(param.getType().getText(param), 90);
  return `${rest}${param.getName()}${optional}: ${typeText}`;
}

function formatFunctionSignature(fn) {
  const typeParams = fn.getTypeParameters();
  const tp = typeParams.length ? `<${typeParams.map((t) => cleanTypeText(t.getText(), 140)).join(", ")}>` : "";
  const params = fn.getParameters().map(formatParamSignature).join(", ");
  const ret = cleanTypeText(fn.getReturnType().getText(fn), 90);
  return `${fn.getName() || "default"}${tp}(${params}): ${ret}`;
}

function extractClassMembers(cls) {
  const members = [];

  for (const ctor of cls.getConstructors()) {
    if (ctor.getScope() === "private" || ctor.getScope() === "protected") continue;
    const params = ctor.getParameters().map(formatParamSignature).join(", ");
    members.push({
      name: "constructor",
      kind: "constructor",
      signature: `constructor(${params})`,
      static: false,
      optional: false,
      deprecated: false,
    });
  }

  for (const prop of cls.getProperties()) {
    if (prop.getScope() === "private" || prop.getScope() === "protected") continue;
    const info = extractJsDocInfo([prop]);
    members.push({
      name: prop.getName(),
      kind: "property",
      signature: `${prop.isStatic() ? "static " : ""}${prop.isReadonly() ? "readonly " : ""}${prop.getName()}${prop.hasQuestionToken() ? "?" : ""}: ${cleanTypeText(prop.getType().getText(prop), 90)}`,
      static: prop.isStatic(),
      optional: prop.hasQuestionToken(),
      deprecated: info.deprecated,
    });
  }

  for (const getter of cls.getGetAccessors()) {
    if (getter.getScope() === "private" || getter.getScope() === "protected") continue;
    const info = extractJsDocInfo([getter]);
    members.push({
      name: getter.getName(),
      kind: "getter",
      signature: `${getter.isStatic() ? "static " : ""}get ${getter.getName()}(): ${cleanTypeText(getter.getReturnType().getText(getter), 90)}`,
      static: getter.isStatic(),
      optional: false,
      deprecated: info.deprecated,
    });
  }

  for (const setter of cls.getSetAccessors()) {
    if (setter.getScope() === "private" || setter.getScope() === "protected") continue;
    const info = extractJsDocInfo([setter]);
    const params = setter.getParameters().map(formatParamSignature).join(", ");
    members.push({
      name: setter.getName(),
      kind: "setter",
      signature: `${setter.isStatic() ? "static " : ""}set ${setter.getName()}(${params})`,
      static: setter.isStatic(),
      optional: false,
      deprecated: info.deprecated,
    });
  }

  for (const method of cls.getMethods()) {
    if (method.getScope() === "private" || method.getScope() === "protected") continue;
    const info = extractJsDocInfo([method]);
    members.push({
      name: method.getName(),
      kind: "method",
      signature: `${method.isStatic() ? "static " : ""}${formatFunctionSignature(method)}`,
      static: method.isStatic(),
      optional: method.hasQuestionToken(),
      deprecated: info.deprecated,
    });
  }

  members.sort((a, b) => asciiCompare(a.kind, b.kind) || asciiCompare(a.name, b.name) || asciiCompare(a.signature, b.signature));
  return members;
}

function buildCompactTypeSummary(decl) {
  if (Node.isInterfaceDeclaration(decl)) {
    const indexSigs = decl.getIndexSignatures().map((idx) => {
      const keyType = idx.getKeyTypeNode()?.getText() ?? idx.getKeyType().getText(idx);
      const returnType = idx.getReturnTypeNode()?.getText() ?? idx.getReturnType().getText(idx);
      return `${idx.isReadonly() ? "readonly " : ""}[${idx.getKeyName()}: ${cleanTypeText(keyType, 30)}]: ${cleanTypeText(returnType, 90)}`;
    });
    const props = decl.getProperties().map((p) => `${p.getName()}${p.hasQuestionToken() ? "?" : ""}: ${cleanTypeText(p.getType().getText(p), 50)}`);
    const members = [...indexSigs, ...props];
    const shown = members.slice(0, 12);
    const suffix = members.length > 12 ? `; …+${members.length - 12}` : "";
    return cleanTypeText(`interface ${decl.getName()} { ${shown.join("; ")}${suffix} }`, 220);
  }
  if (Node.isTypeAliasDeclaration(decl)) {
    return cleanTypeText(`type ${decl.getName()} = ${decl.getTypeNode()?.getText() ?? decl.getType().getText(decl)}`, 220);
  }
  if (Node.isEnumDeclaration(decl)) {
    const members = decl.getMembers().slice(0, 12).map((m) => m.getName());
    const suffix = decl.getMembers().length > 12 ? `, …+${decl.getMembers().length - 12}` : "";
    return cleanTypeText(`enum ${decl.getName()} { ${members.join(", ")}${suffix} }`, 220);
  }
  if (Node.isClassDeclaration(decl)) {
    const ext = decl.getExtends() ? ` extends ${decl.getExtends().getText()}` : "";
    return cleanTypeText(`class ${decl.getName() || "Anonymous"}${ext}`, 160);
  }
  return cleanTypeText(decl.getText(), 160);
}

function buildSignatures(name, decls, kind) {
  const sigs = [];
  for (const decl of decls) {
    if (Node.isFunctionDeclaration(decl)) {
      sigs.push(formatFunctionSignature(decl));
    } else if (Node.isVariableDeclaration(decl)) {
      sigs.push(`const ${name}: ${cleanTypeText(decl.getType().getText(decl), 140)}`);
    } else if (Node.isClassDeclaration(decl)) {
      const ext = decl.getExtends() ? ` extends ${cleanTypeText(decl.getExtends().getText(), 60)}` : "";
      const impl = decl.getImplements().length
        ? ` implements ${decl.getImplements().map((i) => cleanTypeText(i.getText(), 40)).join(", ")}`
        : "";
      sigs.push(`class ${name}${ext}${impl}`);
    } else if (Node.isInterfaceDeclaration(decl)) {
      const ext = decl.getExtends().length
        ? ` extends ${decl.getExtends().map((i) => cleanTypeText(i.getText(), 50)).join(", ")}`
        : "";
      sigs.push(`interface ${name}${ext}`);
    } else if (Node.isTypeAliasDeclaration(decl)) {
      sigs.push(cleanTypeText(`type ${name} = ${decl.getTypeNode()?.getText() ?? decl.getType().getText(decl)}`, 220));
    } else if (Node.isEnumDeclaration(decl)) {
      sigs.push(buildCompactTypeSummary(decl));
    } else if (Node.isModuleDeclaration(decl)) {
      sigs.push(`namespace ${name}`);
    }
  }
  if (!sigs.length) sigs.push(`${kind} ${name}`);
  return uniqueSorted(sigs);
}

function sanitizeIdPart(value) {
  return String(value).replace(/[^A-Za-z0-9_.-]/g, "_");
}

function isInsideTypesRoot(absPath, typesRootAbs) {
  const normalized = path.resolve(absPath);
  return normalized.startsWith(typesRootAbs + path.sep) || normalized === typesRootAbs;
}

const SKIP_EXTERNAL_TYPES = new Set([
  "string", "number", "boolean", "void", "null", "undefined", "unknown", "any", "never", "object", "symbol", "bigint",
]);

function collectReferencedTypeNodes(decl) {
  const refs = [];

  const extendTypeParamScope = (typeParams, parentScope) => {
    if (!typeParams || typeParams.length === 0) return parentScope;
    const nextScope = new Set(parentScope);
    for (const tp of typeParams) {
      nextScope.add(tp.getName());
    }
    for (const tp of typeParams) {
      const constraint = tp.getConstraint();
      if (constraint) visitTypeNode(constraint, nextScope);
      const defaultType = tp.getDefault();
      if (defaultType) visitTypeNode(defaultType, nextScope);
    }
    return nextScope;
  };

  const collectInferNames = (node, out = new Set()) => {
    if (!node) return out;
    if (Node.isInferTypeNode(node)) {
      const tp = node.getTypeParameter();
      if (tp) out.add(tp.getName());
    }
    node.forEachChild((child) => collectInferNames(child, out));
    return out;
  };

  const visitTypeNode = (node, scope) => {
    if (!node) return;
    if (Node.isTypeReference(node)) {
      const typeName = node.getTypeName();
      const isSimpleIdent = Node.isIdentifier(typeName);
      const nameText = Node.isQualifiedName(typeName) ? typeName.getRight().getText() : typeName.getText();
      if (!(isSimpleIdent && scope.has(nameText)) && !SKIP_EXTERNAL_TYPES.has(nameText) && nameText.length > 1) {
        refs.push({ name: nameText, refNode: typeName });
      }
      for (const arg of node.getTypeArguments()) {
        visitTypeNode(arg, scope);
      }
      return;
    }
    if (Node.isExpressionWithTypeArguments(node)) {
      const expr = node.getExpression();
      const nameText = expr.getText();
      if (!scope.has(nameText) && /^[A-Za-z_$][\w$]*$/.test(nameText)) {
        refs.push({ name: nameText, refNode: expr });
      }
      for (const arg of node.getTypeArguments()) {
        visitTypeNode(arg, scope);
      }
      return;
    }
    if (Node.isFunctionTypeNode(node) || Node.isConstructorTypeNode(node)) {
      const innerScope = extendTypeParamScope(typeof node.getTypeParameters === "function" ? node.getTypeParameters() : [], scope);
      for (const p of node.getParameters()) visitTypeNode(p.getTypeNode(), innerScope);
      visitTypeNode(node.getReturnTypeNode(), innerScope);
      return;
    }
    if (Node.isCallSignatureDeclaration(node) || Node.isConstructSignatureDeclaration(node) || Node.isMethodSignature(node)) {
      const innerScope = extendTypeParamScope(typeof node.getTypeParameters === "function" ? node.getTypeParameters() : [], scope);
      for (const p of node.getParameters()) visitTypeNode(p.getTypeNode(), innerScope);
      visitTypeNode(node.getReturnTypeNode(), innerScope);
      return;
    }
    if (Node.isIndexSignatureDeclaration(node)) {
      visitTypeNode(node.getKeyTypeNode(), scope);
      visitTypeNode(node.getReturnTypeNode(), scope);
      return;
    }
    if (Node.isMappedTypeNode(node)) {
      const tp = node.getTypeParameter();
      const innerScope = new Set(scope);
      if (tp) {
        innerScope.add(tp.getName());
        const constraint = tp.getConstraint();
        if (constraint) visitTypeNode(constraint, scope);
      }
      const nameType = node.getNameTypeNode();
      if (nameType) visitTypeNode(nameType, innerScope);
      visitTypeNode(node.getTypeNode(), innerScope);
      return;
    }
    if (Node.isConditionalTypeNode(node)) {
      visitTypeNode(node.getCheckType(), scope);
      const extendsType = node.getExtendsType();
      visitTypeNode(extendsType, scope);
      const inferred = collectInferNames(extendsType);
      const trueScope = inferred.size > 0 ? new Set([...scope, ...inferred]) : scope;
      visitTypeNode(node.getTrueType(), trueScope);
      visitTypeNode(node.getFalseType(), scope);
      return;
    }
    if (Node.isTypeQuery(node)) {
      // `typeof someValue` queries a value symbol, not a type reference.
      return;
    }
    node.forEachChild((child) => visitTypeNode(child, scope));
  };

  const baseScope = new Set();

  if (Node.isClassDeclaration(decl)) {
    const clsScope = extendTypeParamScope(decl.getTypeParameters(), baseScope);
    for (const ext of decl.getExtends() ? [decl.getExtends()] : []) visitTypeNode(ext, clsScope);
    for (const impl of decl.getImplements()) visitTypeNode(impl, clsScope);
    for (const ctor of decl.getConstructors()) {
      if (ctor.getScope() === "private" || ctor.getScope() === "protected") continue;
      for (const p of ctor.getParameters()) visitTypeNode(p.getTypeNode(), clsScope);
    }
    for (const prop of decl.getProperties()) {
      if (prop.getScope() === "private" || prop.getScope() === "protected") continue;
      visitTypeNode(prop.getTypeNode(), clsScope);
    }
    for (const idx of decl.getMembers().filter(Node.isIndexSignatureDeclaration)) {
      visitTypeNode(idx, clsScope);
    }
    for (const m of decl.getMethods()) {
      if (m.getScope() === "private" || m.getScope() === "protected") continue;
      const mScope = extendTypeParamScope(m.getTypeParameters(), clsScope);
      for (const p of m.getParameters()) visitTypeNode(p.getTypeNode(), mScope);
      visitTypeNode(m.getReturnTypeNode(), mScope);
    }
    for (const g of decl.getGetAccessors()) {
      if (g.getScope() === "private" || g.getScope() === "protected") continue;
      visitTypeNode(g.getReturnTypeNode(), clsScope);
    }
    for (const s of decl.getSetAccessors()) {
      if (s.getScope() === "private" || s.getScope() === "protected") continue;
      for (const p of s.getParameters()) visitTypeNode(p.getTypeNode(), clsScope);
    }
  } else if (Node.isFunctionDeclaration(decl)) {
    const fnScope = extendTypeParamScope(decl.getTypeParameters(), baseScope);
    for (const p of decl.getParameters()) visitTypeNode(p.getTypeNode(), fnScope);
    visitTypeNode(decl.getReturnTypeNode(), fnScope);
  } else if (Node.isInterfaceDeclaration(decl)) {
    const ifaceScope = extendTypeParamScope(decl.getTypeParameters(), baseScope);
    for (const ext of decl.getExtends()) visitTypeNode(ext, ifaceScope);
    for (const p of decl.getProperties()) visitTypeNode(p.getTypeNode(), ifaceScope);
    for (const idx of decl.getIndexSignatures()) visitTypeNode(idx, ifaceScope);
    for (const call of decl.getCallSignatures()) visitTypeNode(call, ifaceScope);
    for (const ctor of decl.getConstructSignatures()) visitTypeNode(ctor, ifaceScope);
    for (const m of decl.getMethods()) visitTypeNode(m, ifaceScope);
  } else if (Node.isTypeAliasDeclaration(decl)) {
    const aliasScope = extendTypeParamScope(decl.getTypeParameters(), baseScope);
    visitTypeNode(decl.getTypeNode(), aliasScope);
  } else if (Node.isVariableDeclaration(decl)) {
    visitTypeNode(decl.getTypeNode(), baseScope);
  }

  return refs;
}

function resolveRefDeclarations(ref) {
  const sym = ref.refNode.getSymbol();
  if (!sym) return [];
  const target = sym.getAliasedSymbol() ?? sym;
  const allDecls = target.getDeclarations();
  if (allDecls.some((d) => Node.isTypeParameterDeclaration(d))) {
    return null;
  }
  return allDecls.filter((d) =>
    Node.isClassDeclaration(d) ||
    Node.isInterfaceDeclaration(d) ||
    Node.isTypeAliasDeclaration(d) ||
    Node.isEnumDeclaration(d)
  );
}

// 1. Run example typecheck verification unless explicitly skipped.
const exampleVerifyCmd = "tsc --project examples/tsconfig.json --noEmit";
let stampedExamplesById = null;
if (!skipExampleCheck) {
  console.log(`Verifying examples with: ${exampleVerifyCmd}`);
  execFileSync(
    process.execPath,
    [path.join(root, "node_modules/typescript/bin/tsc"), "--project", path.join(root, "examples/tsconfig.json"), "--noEmit"],
    { cwd: root, stdio: "inherit" }
  );
} else if (stampFromPath) {
  if (!fs.existsSync(stampFromPath)) {
    throw new Error(`--stamp-from manifest does not exist: ${stampFromPath}`);
  }
  const previous = JSON.parse(fs.readFileSync(stampFromPath, "utf8"));
  stampedExamplesById = new Map((previous.examples ?? []).map((ex) => [ex.id, ex]));
}

// 2. Load compiled declarations with ts-morph.
const typesRootAbs = path.resolve(root, "dist/@types");
if (!fs.existsSync(path.join(typesRootAbs, "index.d.ts"))) {
  throw new Error("Missing dist/@types/index.d.ts. Run `npm run build` first.");
}

const project = new Project({
  compilerOptions: {
    skipLibCheck: true,
    moduleResolution: 100, // Bundler
    strict: true,
  },
});
for (const file of pkg.files.filter(f => f.endsWith(".d.ts") && f.startsWith("dist/@types/"))) {
  project.addSourceFileAtPath(regularFile(root, file));
}

// 3. Build public export lookup across entrypoints.
const publicTypeToSpecifier = new Map(); // name -> preferred specifier (prefer ./ui for shared UI types? Keep root as canonical, record UI too)
const entrypointExportMaps = new Map();

for (const cfg of ENTRYPOINT_CONFIG) {
  const exp = pkg.exports?.[cfg.exportKey];
  if (!exp || typeof exp !== "object") {
    throw new Error(`Missing package.json#exports entry for "${cfg.exportKey}"`);
  }
  const dtsPath = normalizePosixPath(exp.types);
  const absDts = regularFile(root, dtsPath);
  if (!fs.existsSync(absDts)) {
    throw new Error(`Declaration file not found for ${cfg.specifier}: ${dtsPath}`);
  }
  const sourceFile = project.getSourceFileOrThrow(absDts);
  const exported = sourceFile.getExportedDeclarations();
  entrypointExportMaps.set(cfg.exportKey, exported);

  for (const [name, decls] of exported) {
    if (decls.some(isTypeDeclaration)) {
      if (!publicTypeToSpecifier.has(name)) {
        publicTypeToSpecifier.set(name, cfg.specifier);
      }
    }
  }
}

// 4. Verify runtime exports directly from built bundles.
const runtimeModules = {
  ".": require(regularFile(root, normalizePosixPath(pkg.exports["."].require))),
  "./ui": require(regularFile(root, normalizePosixPath(pkg.exports["./ui"].require))),
};

// 5. Build typeGraph helper (lazily populates transitive dependencies).
const typeGraph = {};
const visitedTypeIds = new Set();

function registerTypeReference(ref, preferredDecls = null) {
  const decls = preferredDecls ?? resolveRefDeclarations(ref);
  if (decls === null) {
    // Resolved to a TypeParameterDeclaration — never treat as an external type.
    return null;
  }
  const name = ref.name;

  // Ignore generic single-letter type parameters that leak through AST walking.
  if (/^[A-Z]$/.test(name) && decls.length === 0) {
    return null;
  }

  // Case A: Type is exported publicly from an entrypoint.
  if (publicTypeToSpecifier.has(name)) {
    const id = `type:public:${sanitizeIdPart(name)}`;
    if (!typeGraph[id]) {
      const targetDecl = decls[0] ?? null;
      const declPath = targetDecl && isInsideTypesRoot(targetDecl.getSourceFile().getFilePath(), typesRootAbs)
        ? normalizePosixPath(path.relative(root, targetDecl.getSourceFile().getFilePath()))
        : null;
      const info = targetDecl ? extractJsDocInfo([targetDecl]) : { deprecated: false };
      typeGraph[id] = {
        id,
        name,
        kind: targetDecl ? getNodeKind(targetDecl) : "unknown",
        visibility: "public",
        importable: true,
        importSpecifier: publicTypeToSpecifier.get(name),
        declarationPath: declPath,
        summary: targetDecl ? buildCompactTypeSummary(targetDecl) : null,
        dependencies: [],
        deprecated: info.deprecated,
      };
      if (targetDecl && !visitedTypeIds.has(id)) {
        visitedTypeIds.add(id);
        const deps = [];
        for (const childRef of collectReferencedTypeNodes(targetDecl)) {
          if (childRef.name === name) continue;
          const childId = registerTypeReference(childRef);
          if (childId && childId !== id) deps.push(childId);
        }
        typeGraph[id].dependencies = uniqueSorted(deps);
      }
    }
    return id;
  }

  // Case B: Declaration lives inside dist/@types/ (internal, NOT directly re-exported!).
  const internalDecl = decls.find((d) => isInsideTypesRoot(d.getSourceFile().getFilePath(), typesRootAbs));
  if (internalDecl) {
    const relPath = normalizePosixPath(path.relative(root, internalDecl.getSourceFile().getFilePath()));
    const id = `type:internal:${sanitizeIdPart(relPath.replace(/^dist\/@types\//, "").replace(/\.d\.ts$/, ""))}:${sanitizeIdPart(name)}`;
    if (!typeGraph[id]) {
      const info = extractJsDocInfo([internalDecl]);
      typeGraph[id] = {
        id,
        name,
        kind: getNodeKind(internalDecl),
        visibility: "internal-only",
        importable: false,
        importSpecifier: null,
        declarationPath: relPath,
        summary: buildCompactTypeSummary(internalDecl),
        dependencies: [],
        deprecated: info.deprecated,
      };
      if (!visitedTypeIds.has(id)) {
        visitedTypeIds.add(id);
        const deps = [];
        for (const childRef of collectReferencedTypeNodes(internalDecl)) {
          if (childRef.name === name) continue;
          const childId = registerTypeReference(childRef);
          if (childId && childId !== id) deps.push(childId);
        }
        typeGraph[id].dependencies = uniqueSorted(deps);
      }
    }
    return id;
  }

  // Case C: External / DOM / Node / built-in type.
  if (name === "Record" || name === "Partial" || name === "Required" || name === "Pick" || name === "Omit" || name === "Readonly" || name === "Array" || name === "Promise" || name === "Map" || name === "Set" || name === "ReturnType" || name === "Parameters" || name === "NonNullable" || name === "Exclude" || name === "Extract" || name === "Awaited") {
    return null;
  }
  const id = `type:external:${sanitizeIdPart(name)}`;
  if (!typeGraph[id]) {
    typeGraph[id] = {
      id,
      name,
      kind: "external",
      visibility: "external",
      importable: false,
      importSpecifier: null,
      declarationPath: null,
      summary: null,
      dependencies: [],
      deprecated: false,
    };
  }
  return id;
}

// 6. Build entrypoints and symbols.
const entrypoints = [];
const symbols = [];
const symbolByEntrypointAndName = new Map(); // `${specifier}::${name}` -> symbol

for (const cfg of ENTRYPOINT_CONFIG) {
  const exp = pkg.exports[cfg.exportKey];
  const exported = entrypointExportMaps.get(cfg.exportKey);
  const runtimeExports = new Set(Object.keys(runtimeModules[cfg.exportKey]).filter((k) => k !== "__esModule"));

  const exportNames = [];
  const runtimeExportNames = [];
  const typeOnlyExportNames = [];
  let runtimeOnlyCount = 0;
  let typeOnlyCount = 0;
  let bothCount = 0;

  const sortedNames = Array.from(exported.keys()).sort(asciiCompare);
  for (const name of sortedNames) {
    const decls = exported.get(name);
    const hasVal = decls.some(isRuntimeDeclaration);
    const hasType = decls.some(isTypeDeclaration);
    const inRuntimeBundle = runtimeExports.has(name);

    let importKind;
    if (hasVal && hasType && inRuntimeBundle) {
      importKind = "both";
      bothCount += 1;
      runtimeExportNames.push(name);
    } else if (hasVal || inRuntimeBundle) {
      importKind = "runtime";
      runtimeOnlyCount += 1;
      runtimeExportNames.push(name);
    } else {
      importKind = "type-only";
      typeOnlyCount += 1;
      typeOnlyExportNames.push(name);
    }

    exportNames.push(name);

    const primaryDecl = decls[0];
    const declarationPath = normalizePosixPath(path.relative(root, primaryDecl.getSourceFile().getFilePath()));
    const { summary, deprecated, deprecationMessage, envHint } = extractJsDocInfo(decls);
    const environment = classifySymbolEnvironment({
      name,
      exportKey: cfg.exportKey,
      declarationPath,
      envHint,
    });

    if (!cfg.allowedEnvironments.includes(environment)) {
      throw new Error(`Environment boundary violation: ${cfg.specifier}#${name} classified as "${environment}" which is not allowed in [${cfg.allowedEnvironments.join(", ")}]`);
    }

    const kind = getSymbolKind(decls, importKind);
    const signatures = buildSignatures(name, decls, kind);
    const relatedTypeIds = [];
    for (const decl of decls) {
      for (const ref of collectReferencedTypeNodes(decl)) {
        if (ref.name === name) continue;
        const typeId = registerTypeReference(ref);
        if (typeId) relatedTypeIds.push(typeId);
      }
    }
    const selfTypeId = hasType ? registerTypeReference({ name, refNode: primaryDecl }, decls.filter(isTypeDeclaration)) : null;

    const sym = {
      id: `sym:${cfg.exportKey}:${name}`,
      name,
      entrypoint: cfg.specifier,
      exportKey: cfg.exportKey,
      kind,
      importKind,
      environment,
      declarationPath,
      signatures,
      ...(kind === "class" ? { members: extractClassMembers(decls.find(Node.isClassDeclaration)) } : {}),
      relatedTypeIds: uniqueSorted(selfTypeId ? [selfTypeId, ...relatedTypeIds] : relatedTypeIds),
      dependencies: uniqueSorted(relatedTypeIds),
      deprecated,
      deprecationMessage,
      summary,
      ...(SYMBOL_SEMANTICS[name] ? { semantics: SYMBOL_SEMANTICS[name] } : {}),
      exampleIds: [],
    };

    symbols.push(sym);
    symbolByEntrypointAndName.set(`${cfg.specifier}::${name}`, sym);
  }

  entrypoints.push({
    specifier: cfg.specifier,
    exportKey: cfg.exportKey,
    environment: cfg.environment,
    allowedEnvironments: cfg.allowedEnvironments,
    dtsPath: normalizePosixPath(exp.types),
    jsPaths: {
      import: normalizePosixPath(exp.import),
      require: normalizePosixPath(exp.require),
      default: normalizePosixPath(exp.default),
    },
    exportNames: uniqueSorted(exportNames),
    runtimeExportNames: uniqueSorted(runtimeExportNames),
    typeOnlyExportNames: uniqueSorted(typeOnlyExportNames),
    counts: {
      total: exportNames.length,
      runtime: runtimeOnlyCount,
      typeOnly: typeOnlyCount,
      both: bothCount,
    },
  });
}

// 7. Extract verified example imports & cross-link with symbols.
const exampleProject = new Project({ useInMemoryFileSystem: true });
const examples = [];

for (const cfg of EXAMPLE_CONFIG) {
  const absPath = regularFile(root, cfg.path);
  if (!fs.existsSync(absPath)) {
    throw new Error(`Configured example file does not exist: ${cfg.path}`);
  }
  const sourceText = fs.readFileSync(absPath, "utf8");
  const sf = exampleProject.createSourceFile(`/${cfg.path}`, sourceText, { overwrite: true });
  const usedEntrypoints = [];
  const usedSymbolIds = [];
  const namespaceSpecs = new Map(); // localName -> entrypoint specifier

  const recordSymbolUsage = (spec, symbolName) => {
    const sym = symbolByEntrypointAndName.get(`${spec}::${symbolName}`);
    if (sym) {
      usedSymbolIds.push(sym.id);
      if (!sym.exampleIds.includes(cfg.id)) {
        sym.exampleIds.push(cfg.id);
      }
    }
  };

  for (const imp of sf.getImportDeclarations()) {
    const spec = imp.getModuleSpecifierValue();
    if (spec !== packageName && !spec.startsWith(`${packageName}/`)) continue;
    usedEntrypoints.push(spec);

    for (const named of imp.getNamedImports()) {
      recordSymbolUsage(spec, named.getName());
    }
    const nsImport = imp.getNamespaceImport();
    if (nsImport) {
      namespaceSpecs.set(nsImport.getText(), spec);
    }
  }

  if (namespaceSpecs.size > 0) {
    const nsAliases = new Map(namespaceSpecs); // includes `alias: typeof NS` bindings

    const registerTypeofAlias = (nameNode, typeNode) => {
      if (!nameNode || !typeNode || !Node.isTypeQuery(typeNode)) return;
      const exprName = typeNode.getExprName().getText();
      const spec = namespaceSpecs.get(exprName);
      if (spec) {
        nsAliases.set(nameNode.getText(), spec);
      }
    };

    sf.forEachDescendant((node) => {
      if (Node.isParameterDeclaration(node) || Node.isVariableDeclaration(node) || Node.isPropertyDeclaration(node) || Node.isPropertySignature(node)) {
        registerTypeofAlias(node.getNameNode(), node.getTypeNode());
      } else if (Node.isTypeAliasDeclaration(node)) {
        registerTypeofAlias(node.getNameNode(), node.getTypeNode());
      }
    });

    sf.forEachDescendant((node) => {
      if (Node.isPropertyAccessExpression(node)) {
        const expr = node.getExpression();
        if (Node.isIdentifier(expr)) {
          const spec = nsAliases.get(expr.getText());
          if (spec) recordSymbolUsage(spec, node.getName());
        }
      } else if (Node.isQualifiedName(node)) {
        const left = node.getLeft();
        if (Node.isIdentifier(left)) {
          const spec = nsAliases.get(left.getText());
          if (spec) recordSymbolUsage(spec, node.getRight().getText());
        }
      }
    });
  }

  const fileSha256 = sha256File(absPath);
  let verification;
  if (!skipExampleCheck) {
    verification = {
      passed: true,
      method: "typescript-typecheck",
      command: exampleVerifyCmd,
    };
  } else if (stampedExamplesById) {
    const prev = stampedExamplesById.get(cfg.id);
    if (!prev || prev.path !== normalizePosixPath(cfg.path) || prev.sha256 !== fileSha256) {
      throw new Error(
        `Cannot stamp example ${cfg.id} from ${stampFromPath}: missing entry or sha256 mismatch for ${cfg.path}`
      );
    }
    verification = {
      passed: Boolean(prev.verification?.passed),
      method: prev.verification?.method ?? "unknown",
      command: prev.verification?.command ?? exampleVerifyCmd,
    };
  } else {
    verification = {
      passed: false,
      method: "skipped",
      command: exampleVerifyCmd,
    };
  }

  examples.push({
    id: cfg.id,
    title: cfg.title,
    path: normalizePosixPath(cfg.path),
    sha256: fileSha256,
    environments: cfg.environments,
    usedEntrypoints: uniqueSorted(usedEntrypoints),
    usedSymbolIds: uniqueSorted(usedSymbolIds),
    allowDeprecated: false,
    verification,
  });
}

for (const sym of symbols) {
  sym.exampleIds.sort(asciiCompare);
}

// 8. Sort typeGraph deterministically by key.
const sortedTypeGraph = {};
for (const key of Object.keys(typeGraph).sort(asciiCompare)) {
  sortedTypeGraph[key] = typeGraph[key];
}

// 9. Read SDK_API_VERSION from built bundle.
const sdkApiVersion = runtimeModules["."].FDO_SDK?.API_VERSION;
if (typeof sdkApiVersion !== "string" || !sdkApiVersion) {
  throw new Error("Unable to read FDO_SDK.API_VERSION from dist/fdo-sdk.bundle.js");
}

// 10. Compute package integrity hashes.
const contentsSha256 = computeContentsSha256(root);
const tarballSha256 = tarballPath ? sha256File(tarballPath) : null;
const tarballFilename = tarballPath ? path.basename(tarballPath) : null;

const typeNodes = Object.values(sortedTypeGraph);
const stats = {
  entrypointCount: entrypoints.length,
  symbolCount: symbols.length,
  runtimeOnlyCount: symbols.filter((s) => s.importKind === "runtime").length,
  typeOnlyCount: symbols.filter((s) => s.importKind === "type-only").length,
  bothCount: symbols.filter((s) => s.importKind === "both").length,
  backendSymbolCount: symbols.filter((s) => s.environment === "backend").length,
  frontendSymbolCount: symbols.filter((s) => s.environment === "frontend").length,
  sharedSymbolCount: symbols.filter((s) => s.environment === "shared").length,
  typeNodeCount: typeNodes.length,
  publicTypeCount: typeNodes.filter((t) => t.visibility === "public").length,
  internalOnlyTypeCount: typeNodes.filter((t) => t.visibility === "internal-only").length,
  externalTypeCount: typeNodes.filter((t) => t.visibility === "external").length,
  exampleCount: examples.length,
};

const artifact = {
  schemaVersion: AUTHORING_API_SCHEMA_VERSION,
  generatedFrom: {
    declarationRoot: "dist/@types",
    generator: "scripts/generate-authoring-api.mjs",
    exampleVerification: exampleVerifyCmd,
  },
  package: {
    name: packageName,
    version: packageVersion,
    sdkApiVersion,
    contentsSha256,
    tarballSha256,
    tarballFilename,
  },
  constraints: {
    maxBytes,
  },
  entrypoints,
  symbols,
  typeGraph: sortedTypeGraph,
  semantics: {
    environmentBoundaries: {
      backend: "Node/Electron plugin host runtime (init, privileged actions, secrets, SSH, scoped processes, AI sessions, persistence, logging). No browser DOM assumptions.",
      frontend: "Sandboxed iframe UI runtime (mount* controllers, DOM event binding, renderOnLoad hooks, host-injected browser helpers).",
      shared: "Pure, side-effect-free builders, validators, DOM markup generators, and shared TypeScript types safe to reference from both backend and frontend.",
    },
    lifecycle: {
      order: [
        "constructor() -> PluginRegistry.registerPlugin(this)",
        "init() -> declare state, handlers, and capabilities",
        "render() -> synchronous HTML string via serializeRender()",
        "renderOnLoad() -> synchronous source/function/defineRenderOnLoad() module via serializeRenderOnLoad()",
        "dispose() -> idempotent PluginScope + scoped process cleanup",
      ],
      disposal: "FDO_SDK.dispose() caches and returns the same Promise on repeat calls; always register teardown via onDispose() or trackResource().",
      rules: [
        "Override render() and renderOnLoad(); do not override serializeRender() or serializeRenderOnLoad().",
        "Frontend controllers returned by mount*() must be disposed via controller.destroy() on view teardown.",
      ],
    },
    serialization: {
      rules: [
        "render() must return a synchronous string; returning a Promise throws synchronously in serializeRender().",
        "renderOnLoad() must return a synchronous string, function, or defineRenderOnLoad() module; returning a Promise throws synchronously.",
        "Use new DOM().collectStylesFrom() to generate isolated markup and CSS without leaking global style sheets.",
        "Static UI previews must remain markup-only with no event handlers or backend execution.",
      ],
    },
    permissions: {
      rules: [
        "Privileged operations (secrets, SSH, scoped processes, filesystem mutation, AI sessions, clipboard) require explicit capability grants returned from declareCapabilities().",
        "Backend-only services (FDO_SDK.secrets, FDO_SDK.ssh, requestScopedProcessStart, startAIOperation) must never be invoked from iframe/frontend code.",
      ],
    },
    idempotency: {
      rules: [
        "FDO_SDK.dispose() is idempotent.",
        "Cleanup callbacks passed to onDispose()/trackResource() must be safe if invoked more than once or during partial initialization failure.",
        "UI mount*() destroy() callbacks should tolerate repeated teardown calls.",
      ],
    },
    errorStates: {
      rules: [
        "Async rejections inside render()/renderOnLoad() are logged and converted into synchronous errors by serializeRender()/serializeRenderOnLoad().",
        "Structured host/operation failures use HostServiceError, ScopedProcessError, AIOperationError, or privileged response envelopes checked via isPrivilegedActionErrorResponse().",
        "Missing capability errors should be inspected with parseMissingCapabilityError() rather than brittle message matching.",
      ],
    },
    sources: [
      "src/index.ts",
      "src/ui/index.ts",
      "dist/dom-authoring-contract.json",
      "dist/ui-components.json",
      "dist/ui-previews.json",
    ],
  },
  examples,
  stats,
};

const serialized = `${JSON.stringify(artifact, null, 2)}\n`;
const byteSize = Buffer.byteLength(serialized, "utf8");
if (byteSize > maxBytes) {
  throw new Error(`Generated authoring-api.json exceeds maxBytes budget: ${formatBytes(byteSize)} > ${formatBytes(maxBytes)}`);
}

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, serialized);
if (outPath === path.resolve(root, "dist/authoring-api.json")) {
  fs.mkdirSync(path.dirname(schemaDestPath), { recursive: true });
  fs.copyFileSync(schemaSourcePath, schemaDestPath);
}

console.log(
  `Generated ${normalizePosixPath(path.relative(root, outPath))} (${formatBytes(byteSize)} / ${formatBytes(maxBytes)}): ` +
  `${stats.entrypointCount} entrypoints, ${stats.symbolCount} symbols ` +
  `(${stats.runtimeOnlyCount} runtime, ${stats.typeOnlyCount} type-only, ${stats.bothCount} both; ` +
  `${stats.backendSymbolCount} backend, ${stats.frontendSymbolCount} frontend, ${stats.sharedSymbolCount} shared), ` +
  `${stats.typeNodeCount} typeGraph nodes (${stats.publicTypeCount} public, ${stats.internalOnlyTypeCount} internal-only, ${stats.externalTypeCount} external), ` +
  `${stats.exampleCount} verified examples.`
);
