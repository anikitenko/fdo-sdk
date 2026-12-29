import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import { Project, ts } from "ts-morph";
import { regularFile } from "./package-path.mjs";

const declarations = new Map([
  [ts.SyntaxKind.TypeAliasDeclaration, ["type", "type-only"]],
  [ts.SyntaxKind.InterfaceDeclaration, ["interface", "type-only"]],
  [ts.SyntaxKind.ClassDeclaration, ["class", "both"]],
  [ts.SyntaxKind.FunctionDeclaration, ["function", "runtime"]],
  [ts.SyntaxKind.VariableDeclaration, ["const", "runtime"]],
]);

function publicMembers(node) {
  return node.members.filter(m => (m.name || ts.isConstructorDeclaration(m)) && !(ts.getCombinedModifierFlags(m) &
    (ts.ModifierFlags.Private | ts.ModifierFlags.Protected))).map(m => ({
    name: ts.isConstructorDeclaration(m) ? "constructor" : m.name.getText(),
    kind: ts.isConstructorDeclaration(m) ? "constructor" :
      ts.isMethodDeclaration(m) || ts.isMethodSignature(m) ? "method" :
      ts.isGetAccessor(m) ? "getter" : ts.isSetAccessor(m) ? "setter" : "property",
    static: Boolean(ts.getCombinedModifierFlags(m) & ts.ModifierFlags.Static),
    optional: Boolean(m.questionToken),
  }));
}

const shapes = members => members.map(m => JSON.stringify([m.name, m.kind, m.static, m.optional])).sort();

// Resolve aliases from the actual entrypoint graph. A same-named declaration
// elsewhere in the tree cannot establish an export's identity.
export function declarationProject(root, pkg, paths = {}) {
  const project = new Project({ useInMemoryFileSystem: true, compilerOptions: {
    noLib: true, types: [], moduleResolution: ts.ModuleResolutionKind.NodeJs,
    baseUrl: "/", paths,
  } });
  for (const file of pkg.files.filter(f => /^dist\/@types\/.*\.d\.ts$/.test(f)).sort()) {
    const source = project.createSourceFile(file, fs.readFileSync(regularFile(root, file), "utf8"));
    assert.equal(source.compilerNode.parseDiagnostics.length, 0, file);
  }
  return project;
}

// Trusted builds only. The runtime is measured separately from both manifests.
// Read declarations directly to avoid trusting a second copy of generator data.
export function verifySdkIdentity(root, api) {
  const load = createRequire(regularFile(root, "package.json"));
  const runtimes = new Map();
  for (const [key, file] of [[".", "dist/fdo-sdk.bundle.js"], ["./ui", "dist/ui.cjs"]]) {
    const absolute = regularFile(root, file);
    delete load.cache[absolute];
    runtimes.set(key, load(absolute));
  }
  assert.equal(api.package.sdkApiVersion, runtimes.get(".").FDO_SDK.API_VERSION, "Runtime SDK API version mismatch");
  const pkg = JSON.parse(fs.readFileSync(regularFile(root, "package.json")));
  const project = declarationProject(root, pkg);
  const exports = new Map(api.entrypoints.map(e => [e.exportKey,
    project.getSourceFileOrThrow(pkg.exports[e.exportKey].types).getExportedDeclarations()]));
  const members = new Map();
  for (const s of api.symbols) {
    const runtime = runtimes.get(s.exportKey);
    assert(runtime && s.id === `sym:${s.exportKey}:${s.name}`, "Invalid symbol identity " + s.id);
    assert.equal(s.entrypoint, api.package.name + s.exportKey.slice(1), s.id);
    const file = s.declarationPath;
    assert(file.startsWith("dist/@types/") && file.endsWith(".d.ts"), file);
    const nodes = (exports.get(s.exportKey)?.get(s.name) ?? []).map(n => n.compilerNode);
    assert(nodes.length && nodes.every(n => n.kind === nodes[0].kind && n.getSourceFile().fileName === "/" + file),
      "Invalid declaration identity " + s.id);
    const node = nodes[0];
    assert.deepEqual([s.kind, s.importKind], declarations.get(node.kind), "Declaration kind mismatch " + s.id);
    assert.equal(Object.hasOwn(runtime, s.name), s.importKind !== "type-only", "Runtime export mismatch " + s.id);
    if (s.kind === "function" || s.kind === "class") assert.equal(typeof runtime[s.name], "function", s.id);
    if (s.kind !== "class") assert.equal(s.members, undefined, s.id);
    if (!ts.isClassDeclaration(node) && !ts.isInterfaceDeclaration(node)) continue;
    const actual = publicMembers(node);
    members.set(s.id, actual);
    if (s.kind !== "class") continue;
    assert.deepEqual(shapes(s.members), shapes(actual), "Member identity mismatch " + s.id);
    for (const m of actual) {
      if (m.kind !== "method" || m.optional) continue;
      const target = m.static ? runtime[s.name] : runtime[s.name].prototype;
      assert.equal(typeof target[m.name], "function", "Runtime member mismatch " + s.id + "#" + m.name);
    }
  }
  return members;
}
