import { verifyKnowledge } from "./lib/knowledge.mjs";
import { extractArchive } from "./lib/package-archive.mjs";
import { regularFile } from "./lib/package-path.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { Node, Project } from "ts-morph";
import {
  DEFAULT_MAX_BYTES,
  DEFAULT_WARN_BYTES,
  asciiCompare,
  computeContentsSha256,
  formatBytes,
  normalizePosixPath,
  parseCliArgs,
  sha256Buffer,
  sha256File,
} from "./lib/authoring-api-lib.mjs";

const require = createRequire(import.meta.url);
const { Ajv2020 } = require("ajv/dist/2020");

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const defaultBoundariesPath = path.join(scriptDir, "lib/authoring-api-boundaries.json");
const root = process.cwd();
const args = parseCliArgs(process.argv.slice(2));
const tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fdo-verify-authoring-api-")));
const cacheDir = path.join(root, ".npm-cache-pack");

const checks = [];
function pass(id, label, detail = "") {
  checks.push({ id, label, status: "PASS", detail });
  console.log(`[PASS] ${id}. ${label}${detail ? ` — ${detail}` : ""}`);
}

function fail(id, label, message) {
  throw new Error(`[FAIL] ${id}. ${label}: ${message}`);
}

function isRuntimeDeclaration(decl) {
  const kind = decl.getKindName();
  return (
    kind === "ClassDeclaration" ||
    kind === "FunctionDeclaration" ||
    kind === "VariableDeclaration" ||
    kind === "EnumDeclaration" ||
    kind === "ModuleDeclaration"
  );
}

function isTypeDeclaration(decl) {
  const kind = decl.getKindName();
  return (
    kind === "InterfaceDeclaration" ||
    kind === "TypeAliasDeclaration" ||
    kind === "ClassDeclaration" ||
    kind === "EnumDeclaration"
  );
}

function arraysEqual(a, b) {
  if (a.length !== b.length) return false;
  return a.every((v, i) => v === b[i]);
}

function diffArrays(expected, actual) {
  const expectedSet = new Set(expected);
  const actualSet = new Set(actual);
  return {
    missing: expected.filter((item) => !actualSet.has(item)),
    extra: actual.filter((item) => !expectedSet.has(item)),
  };
}

function resolveInsidePkgRoot(pkgRoot, relPath) {
  try {
    return regularFile(pkgRoot, relPath);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

function sourceFileDeclaresTypeName(sourceFile, name) {
  for (const cls of sourceFile.getClasses()) {
    if (cls.getName() === name) return true;
  }
  for (const iface of sourceFile.getInterfaces()) {
    if (iface.getName() === name) return true;
  }
  for (const alias of sourceFile.getTypeAliases()) {
    if (alias.getName() === name) return true;
  }
  for (const en of sourceFile.getEnums()) {
    if (en.getName() === name) return true;
  }
  for (const mod of sourceFile.getModules()) {
    if (sourceFileDeclaresTypeName(mod, name)) return true;
  }
  // Check top-level variable statements / declarations if merged, or interface augmentations inside `declare global`.
  let found = false;
  sourceFile.forEachDescendant((node) => {
    if (found) return;
    if (
      (Node.isInterfaceDeclaration(node) ||
        Node.isTypeAliasDeclaration(node) ||
        Node.isClassDeclaration(node) ||
        Node.isEnumDeclaration(node)) &&
      node.getName() === name
    ) {
      found = true;
    }
  });
  return found;
}

function verifyPromptDrift(promptPath, pkgName, entrypointsBySpecifier, symbolNamesBySpecifier) {
  const absPrompt = path.resolve(root, promptPath);
  if (!fs.existsSync(absPrompt)) {
    throw new Error(`Prompt file not found: ${promptPath}`);
  }
  const content = fs.readFileSync(absPrompt, "utf8");
  const escapedPkg = pkgName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const importRegex = new RegExp(`import\\s+(?:type\\s+)?\\{([^}]+)\\}\\s+from\\s+["'](${escapedPkg}(?:/[^"']+)?)["']`, "g");
  const findings = [];
  for (const match of content.matchAll(importRegex)) {
    const rawNames = match[1];
    const spec = match[2];
    if (!entrypointsBySpecifier.has(spec)) {
      findings.push(`unknown entrypoint "${spec}"`);
      continue;
    }
    const validNames = symbolNamesBySpecifier.get(spec);
    for (const part of rawNames.split(",")) {
      const cleaned = part.replace(/^\s*type\s+/, "").trim();
      if (!cleaned) continue;
      const importedName = cleaned.split(/\s+as\s+/)[0].trim();
      if (importedName && !validNames.has(importedName)) {
        findings.push(`unknown symbol "${importedName}" imported from "${spec}"`);
      }
    }
  }
  return findings;
}

try {
  // 1. Exact build artifact (.tgz)
  let tarballPath = typeof args.tarball === "string" ? path.resolve(root, args.tarball) : null;
  if (tarballPath) {
    if (!fs.existsSync(tarballPath)) {
      fail(1, "Exact build artifact", `Tarball does not exist: ${tarballPath}`);
    }
  } else {
    const packOutput = execFileSync(
      "npm",
      ["pack", "--json", "--ignore-scripts", "--pack-destination", tmpRoot],
      {
        cwd: root,
        encoding: "utf8",
        env: { ...process.env, npm_config_cache: cacheDir, NPM_CONFIG_CACHE: cacheDir },
      }
    );
    const jsonMatch = packOutput.match(/(\[\s*\{[\s\S]*}\s*])\s*$/);
    if (!jsonMatch) fail(1, "Exact build artifact", "Unable to parse `npm pack --json` output.");
    const packed = JSON.parse(jsonMatch[1])[0];
    tarballPath = path.join(tmpRoot, packed.filename);
  }

  const archive = fs.readFileSync(tarballPath);
  const pkgRoot = path.join(tmpRoot, "package");
  extractArchive(archive, pkgRoot);
  // Bind the documentation checks on the checkout to these exact packed bytes.
  const inventory = JSON.parse(fs.readFileSync(regularFile(root, "package.json"))).files;
  for (const file of ["README.md", "LICENSE.md", ...inventory.filter(f => f.endsWith(".md"))]) {
    assert.equal(sha256File(regularFile(pkgRoot, file)), sha256File(regularFile(root, file)), "Packed documentation drift: " + file);
  }

  const manifestPath = typeof args.manifest === "string"
    ? path.resolve(root, args.manifest)
    : regularFile(pkgRoot, "dist/authoring-api.json");
  const schemaPath = typeof args.schema === "string"
    ? path.resolve(root, args.schema)
    : regularFile(pkgRoot, "dist/authoring-api.schema.json");
  const boundariesPath = typeof args.boundaries === "string"
    ? path.resolve(root, args.boundaries)
    : defaultBoundariesPath;

  if (!fs.existsSync(manifestPath)) fail(1, "Exact build artifact", `Missing manifest: ${manifestPath}`);
  if (!fs.existsSync(schemaPath)) fail(1, "Exact build artifact", `Missing schema: ${schemaPath}`);

  const rawManifest = fs.readFileSync(manifestPath, "utf8");
  const artifact = JSON.parse(rawManifest);
  const schema = JSON.parse(fs.readFileSync(schemaPath, "utf8"));
  const tarballPkg = JSON.parse(fs.readFileSync(regularFile(pkgRoot, "package.json"), "utf8"));
  const actualTarballSha256 = sha256Buffer(archive);
  const actualTarballName = path.basename(tarballPath);

  pass(1, "Exact build artifact", `${actualTarballName} (extracted to isolated temp dir)`);

  // 2. Package hash & metadata
  if (artifact.package?.name !== tarballPkg.name) {
    fail(2, "Package hash & metadata", `package.name mismatch: ${artifact.package?.name} !== ${tarballPkg.name}`);
  }
  if (artifact.package?.version !== tarballPkg.version) {
    fail(2, "Package hash & metadata", `package.version mismatch: ${artifact.package?.version} !== ${tarballPkg.version}`);
  }
  const actualContentsSha256 = computeContentsSha256(pkgRoot);
  if (artifact.package?.contentsSha256 !== actualContentsSha256) {
    fail(
      2,
      "Package hash & metadata",
      `contentsSha256 mismatch: expected ${actualContentsSha256}, got ${artifact.package?.contentsSha256}`
    );
  }
  const requireTarballSha = args["require-tarball-sha256"] === true;
  if (requireTarballSha && !artifact.package?.tarballSha256) {
    fail(2, "Package hash & metadata", "package.tarballSha256 is required (--require-tarball-sha256) but is null.");
  }
  if (artifact.package?.tarballSha256 !== null) {
    if (artifact.package.tarballSha256 !== actualTarballSha256) {
      fail(
        2,
        "Package hash & metadata",
        `tarballSha256 mismatch: expected ${actualTarballSha256}, got ${artifact.package.tarballSha256}`
      );
    }
    if (artifact.package.tarballFilename && artifact.package.tarballFilename !== actualTarballName) {
      fail(
        2,
        "Package hash & metadata",
        `tarballFilename mismatch: expected ${actualTarballName}, got ${artifact.package.tarballFilename}`
      );
    }
  }
  pass(
    2,
    "Package hash & metadata",
    `${tarballPkg.name}@${tarballPkg.version}, contentsSha256 OK, tarballSha256=${artifact.package.tarballSha256 ? "verified" : "null (in-package copy)"}`
  );

  // 3. Schema & graph integrity
  const ajv = new Ajv2020({ strict: true, allErrors: true });
  const validate = ajv.compile(schema);
  if (!validate(artifact)) {
    fail(3, "Schema & graph integrity", `Schema validation errors: ${JSON.stringify(validate.errors)}`);
  }

  const entrypointsBySpecifier = new Map();
  const entrypointsByKey = new Map();
  for (const ep of artifact.entrypoints) {
    if (entrypointsBySpecifier.has(ep.specifier)) fail(3, "Schema & graph integrity", `Duplicate entrypoint specifier: ${ep.specifier}`);
    if (entrypointsByKey.has(ep.exportKey)) fail(3, "Schema & graph integrity", `Duplicate entrypoint exportKey: ${ep.exportKey}`);
    entrypointsBySpecifier.set(ep.specifier, ep);
    entrypointsByKey.set(ep.exportKey, ep);
  }

  const symbolsById = new Map();
  const symbolNamesBySpecifier = new Map();
  for (const sym of artifact.symbols) {
    if (symbolsById.has(sym.id)) fail(3, "Schema & graph integrity", `Duplicate symbol id: ${sym.id}`);
    symbolsById.set(sym.id, sym);
    const ep = entrypointsBySpecifier.get(sym.entrypoint);
    if (!ep) {
      fail(3, "Schema & graph integrity", `Symbol ${sym.id} references unknown entrypoint ${sym.entrypoint}`);
    }
    if (sym.exportKey !== ep.exportKey) {
      fail(3, "Schema & graph integrity", `Symbol ${sym.id} exportKey "${sym.exportKey}" !== entrypoint exportKey "${ep.exportKey}"`);
    }
    const expectedId = `sym:${ep.exportKey}:${sym.name}`;
    if (sym.id !== expectedId) {
      fail(3, "Schema & graph integrity", `Symbol id "${sym.id}" does not match canonical "${expectedId}"`);
    }
    if (!symbolNamesBySpecifier.has(sym.entrypoint)) symbolNamesBySpecifier.set(sym.entrypoint, new Set());
    symbolNamesBySpecifier.get(sym.entrypoint).add(sym.name);
  }

  const examplesById = new Map();
  for (const ex of artifact.examples) {
    if (examplesById.has(ex.id)) fail(3, "Schema & graph integrity", `Duplicate example id: ${ex.id}`);
    examplesById.set(ex.id, ex);
  }

  const typeGraph = artifact.typeGraph;
  for (const [key, node] of Object.entries(typeGraph)) {
    if (key !== node.id) fail(3, "Schema & graph integrity", `typeGraph key "${key}" !== node.id "${node.id}"`);
    for (const depId of node.dependencies) {
      if (!Object.prototype.hasOwnProperty.call(typeGraph, depId)) {
        fail(3, "Schema & graph integrity", `typeNode ${key} has broken dependency "${depId}"`);
      }
    }
    if (node.importable) {
      if (node.visibility !== "public" || !node.importSpecifier || !entrypointsBySpecifier.has(node.importSpecifier)) {
        fail(3, "Schema & graph integrity", `typeNode ${key} marked importable with invalid visibility/specifier`);
      }
    } else if (node.importSpecifier !== null) {
      fail(3, "Schema & graph integrity", `typeNode ${key} marked non-importable but has importSpecifier "${node.importSpecifier}"`);
    }
  }

  for (const sym of artifact.symbols) {
    for (const typeId of sym.relatedTypeIds) {
      if (!Object.prototype.hasOwnProperty.call(typeGraph, typeId)) {
        fail(3, "Schema & graph integrity", `Symbol ${sym.id} has broken relatedTypeId "${typeId}"`);
      }
    }
    for (const depId of sym.dependencies) {
      if (!Object.prototype.hasOwnProperty.call(typeGraph, depId) && !symbolsById.has(depId)) {
        fail(3, "Schema & graph integrity", `Symbol ${sym.id} has broken dependency "${depId}"`);
      }
    }
    for (const exId of sym.exampleIds) {
      if (!examplesById.has(exId)) {
        fail(3, "Schema & graph integrity", `Symbol ${sym.id} has broken exampleId "${exId}"`);
      }
    }
  }

  for (const ex of artifact.examples) {
    for (const ep of ex.usedEntrypoints) {
      if (!entrypointsBySpecifier.has(ep)) {
        fail(3, "Schema & graph integrity", `Example ${ex.id} references unknown entrypoint "${ep}"`);
      }
    }
    for (const symId of ex.usedSymbolIds) {
      if (!symbolsById.has(symId)) {
        fail(3, "Schema & graph integrity", `Example ${ex.id} references unknown symbolId "${symId}"`);
      }
    }
  }

  const typeNodes = Object.values(typeGraph);
  assert.equal(artifact.stats.entrypointCount, artifact.entrypoints.length);
  assert.equal(artifact.stats.symbolCount, artifact.symbols.length);
  assert.equal(artifact.stats.typeNodeCount, typeNodes.length);
  assert.equal(artifact.stats.exampleCount, artifact.examples.length);
  assert.equal(artifact.stats.runtimeOnlyCount, artifact.symbols.filter((s) => s.importKind === "runtime").length);
  assert.equal(artifact.stats.typeOnlyCount, artifact.symbols.filter((s) => s.importKind === "type-only").length);
  assert.equal(artifact.stats.bothCount, artifact.symbols.filter((s) => s.importKind === "both").length);
  assert.equal(artifact.stats.backendSymbolCount, artifact.symbols.filter((s) => s.environment === "backend").length);
  assert.equal(artifact.stats.frontendSymbolCount, artifact.symbols.filter((s) => s.environment === "frontend").length);
  assert.equal(artifact.stats.sharedSymbolCount, artifact.symbols.filter((s) => s.environment === "shared").length);
  assert.equal(artifact.stats.publicTypeCount, typeNodes.filter((t) => t.visibility === "public").length);
  assert.equal(artifact.stats.internalOnlyTypeCount, typeNodes.filter((t) => t.visibility === "internal-only").length);
  assert.equal(artifact.stats.externalTypeCount, typeNodes.filter((t) => t.visibility === "external").length);

  pass(
    3,
    "Schema & graph integrity",
    `schema v${artifact.schemaVersion} valid; ${artifact.symbols.length} symbols, ${typeNodes.length} types, ${artifact.examples.length} examples — zero broken refs`
  );

  // 4. package.json#exports parity & archive file existence
  for (const ep of artifact.entrypoints) {
    const pkgExport = tarballPkg.exports?.[ep.exportKey];
    if (!pkgExport || typeof pkgExport !== "object") {
      fail(4, "package.json#exports parity", `Missing export key "${ep.exportKey}" in tarball package.json#exports`);
    }
    const expectedDts = normalizePosixPath(pkgExport.types);
    if (pkgExport.types !== "./" + expectedDts || ep.dtsPath !== expectedDts) {
      fail(4, "package.json#exports parity", `dtsPath mismatch for ${ep.specifier}: ${ep.dtsPath} !== ${expectedDts}`);
    }
    const dtsAbs = resolveInsidePkgRoot(pkgRoot, ep.dtsPath);
    if (!dtsAbs || !fs.existsSync(dtsAbs)) {
      fail(4, "package.json#exports parity", `Missing dtsPath inside tarball: ${ep.dtsPath}`);
    }
    for (const cond of ["import", "require", "default"]) {
      const expectedJs = normalizePosixPath(pkgExport[cond]);
      if (pkgExport[cond] !== "./" + expectedJs || ep.jsPaths[cond] !== expectedJs) {
        fail(4, "package.json#exports parity", `jsPaths.${cond} mismatch for ${ep.specifier}: ${ep.jsPaths[cond]} !== ${expectedJs}`);
      }
      const jsAbs = resolveInsidePkgRoot(pkgRoot, ep.jsPaths[cond]);
      if (!jsAbs || !fs.existsSync(jsAbs)) {
        fail(4, "package.json#exports parity", `Missing jsPaths.${cond} inside tarball: ${ep.jsPaths[cond]}`);
      }
    }
  }
  pass(4, "package.json#exports parity", `${artifact.entrypoints.length} entrypoints match tarball exports and files exist`);

  // 5. Two-way export reconciliation, runtime vs type-only contract, declarationPath, and typeGraph export points
  const pkgRequire = createRequire(path.join(pkgRoot, "package.json"));
  const dtsProject = new Project({ compilerOptions: { skipLibCheck: true, moduleResolution: 100 } });
  const collectDtsFiles = (dir) => {
    const found = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) found.push(...collectDtsFiles(abs));
      else if (entry.isFile() && entry.name.endsWith(".d.ts")) found.push(abs);
    }
    return found;
  };
  for (const dtsFile of collectDtsFiles(path.join(pkgRoot, "dist/@types"))) {
    dtsProject.addSourceFileAtPath(regularFile(pkgRoot, path.relative(pkgRoot, dtsFile).split(path.sep).join("/")));
  }

  const publicTypeExportsBySpecifier = new Map(); // specifier -> Set<name>
  const allPublicTypeExports = new Set();
  const publicTypeDeclPathsBySpecifier = new Map(); // specifier -> Map<name, Set<relPath>>

  for (const ep of artifact.entrypoints) {
    const runtimeMod = pkgRequire(regularFile(pkgRoot, ep.jsPaths.require));
    if (ep.exportKey === ".") {
      assert.equal(artifact.package.sdkApiVersion, runtimeMod.FDO_SDK.API_VERSION, "Runtime SDK API version mismatch");
    }
    const runtimeNames = Object.keys(runtimeMod).filter((k) => k !== "__esModule").sort(asciiCompare);
    const runtimeSet = new Set(runtimeNames);
    if (!arraysEqual([...ep.runtimeExportNames].sort(asciiCompare), runtimeNames)) {
      const { missing, extra } = diffArrays(runtimeNames, ep.runtimeExportNames);
      fail(
        5,
        "runtime vs type-only contract",
        `${ep.specifier} runtime export drift (missing: [${missing.join(", ")}], extra: [${extra.join(", ")}])`
      );
    }

    const sf = dtsProject.getSourceFileOrThrow(path.join(pkgRoot, ep.dtsPath));
    const dtsExports = sf.getExportedDeclarations();
    const dtsExportNames = Array.from(dtsExports.keys()).sort(asciiCompare);

    // Two-way reconciliation: entrypoint.exportNames <-> actual .d.ts exports
    if (!arraysEqual([...ep.exportNames].sort(asciiCompare), dtsExportNames)) {
      const { missing, extra } = diffArrays(dtsExportNames, ep.exportNames);
      fail(
        5,
        "runtime vs type-only contract",
        `${ep.specifier} exportNames drift vs ${ep.dtsPath} (missing: [${missing.join(", ")}], extra: [${extra.join(", ")}])`
      );
    }

    // Two-way reconciliation: symbols[] <-> actual .d.ts exports
    const epSymbols = artifact.symbols.filter((s) => s.entrypoint === ep.specifier);
    const manifestSymbolNames = epSymbols.map((s) => s.name).sort(asciiCompare);
    if (!arraysEqual(manifestSymbolNames, dtsExportNames)) {
      const { missing, extra } = diffArrays(dtsExportNames, manifestSymbolNames);
      fail(
        5,
        "runtime vs type-only contract",
        `${ep.specifier} symbols[] drift vs ${ep.dtsPath} (missing: [${missing.join(", ")}], extra: [${extra.join(", ")}])`
      );
    }

    const epPublicTypes = new Set();
    const epPublicTypePaths = new Map();
    publicTypeExportsBySpecifier.set(ep.specifier, epPublicTypes);
    publicTypeDeclPathsBySpecifier.set(ep.specifier, epPublicTypePaths);

    for (const [name, decls] of dtsExports) {
      if (decls.some(isTypeDeclaration)) {
        epPublicTypes.add(name);
        allPublicTypeExports.add(name);
        const typePaths = new Set(
          decls
            .filter(isTypeDeclaration)
            .map((d) => normalizePosixPath(path.relative(pkgRoot, d.getSourceFile().getFilePath())))
        );
        epPublicTypePaths.set(name, typePaths);
      }
    }

    const expectedRuntimeFromSymbols = [];
    const expectedTypeOnlyFromSymbols = [];
    let countRuntimeOnly = 0;
    let countTypeOnly = 0;
    let countBoth = 0;

    for (const sym of epSymbols) {
      const decls = dtsExports.get(sym.name);
      if (!decls || decls.length === 0) {
        fail(5, "runtime vs type-only contract", `${ep.specifier}#${sym.name} missing in packaged ${ep.dtsPath}`);
      }

      // Exact declarationPath existence & match against real exported declarations.
      const declAbs = resolveInsidePkgRoot(pkgRoot, sym.declarationPath);
      if (!declAbs || !fs.existsSync(declAbs)) {
        fail(5, "runtime vs type-only contract", `Symbol ${sym.id} declarationPath does not exist in tarball: ${sym.declarationPath}`);
      }
      const actualDeclPaths = new Set(
        decls.map((d) => normalizePosixPath(path.relative(pkgRoot, d.getSourceFile().getFilePath())))
      );
      if (!actualDeclPaths.has(normalizePosixPath(sym.declarationPath))) {
        fail(
          5,
          "runtime vs type-only contract",
          `Symbol ${sym.id} declarationPath "${sym.declarationPath}" does not match actual declaration(s): [${Array.from(actualDeclPaths).sort(asciiCompare).join(", ")}]`
        );
      }

      const inRuntime = runtimeSet.has(sym.name);
      const hasVal = decls.some(isRuntimeDeclaration);
      const hasType = decls.some(isTypeDeclaration);
      const expectedImportKind = hasVal && hasType && inRuntime
        ? "both"
        : (hasVal || inRuntime)
          ? "runtime"
          : "type-only";

      if (sym.importKind !== expectedImportKind) {
        fail(
          5,
          "runtime vs type-only contract",
          `${sym.id} importKind "${sym.importKind}" does not match tarball "${expectedImportKind}" (inRuntime=${inRuntime}, hasVal=${hasVal}, hasType=${hasType})`
        );
      }

      if (sym.importKind === "both") {
        countBoth += 1;
        expectedRuntimeFromSymbols.push(sym.name);
      } else if (sym.importKind === "runtime") {
        countRuntimeOnly += 1;
        expectedRuntimeFromSymbols.push(sym.name);
      } else {
        countTypeOnly += 1;
        expectedTypeOnlyFromSymbols.push(sym.name);
      }
    }

    expectedRuntimeFromSymbols.sort(asciiCompare);
    expectedTypeOnlyFromSymbols.sort(asciiCompare);

    if (!arraysEqual([...ep.runtimeExportNames].sort(asciiCompare), expectedRuntimeFromSymbols)) {
      const { missing, extra } = diffArrays(expectedRuntimeFromSymbols, ep.runtimeExportNames);
      fail(5, "runtime vs type-only contract", `${ep.specifier} runtimeExportNames drift vs symbols[] (missing: [${missing.join(", ")}], extra: [${extra.join(", ")}])`);
    }
    if (!arraysEqual([...ep.typeOnlyExportNames].sort(asciiCompare), expectedTypeOnlyFromSymbols)) {
      const { missing, extra } = diffArrays(expectedTypeOnlyFromSymbols, ep.typeOnlyExportNames);
      fail(5, "runtime vs type-only contract", `${ep.specifier} typeOnlyExportNames drift vs symbols[] (missing: [${missing.join(", ")}], extra: [${extra.join(", ")}])`);
    }
    if (
      ep.counts.total !== epSymbols.length ||
      ep.counts.runtime !== countRuntimeOnly ||
      ep.counts.typeOnly !== countTypeOnly ||
      ep.counts.both !== countBoth
    ) {
      fail(5, "runtime vs type-only contract", `${ep.specifier} entrypoint.counts mismatch vs symbols[]`);
    }
  }

  // Real export-point verification for every typeGraph node.
  for (const [key, node] of Object.entries(typeGraph)) {
    if (node.visibility === "public") {
      if (!node.importable || !node.id.startsWith("type:public:") || !node.importSpecifier) {
        fail(5, "runtime vs type-only contract", `typeNode ${key} has inconsistent public visibility metadata`);
      }
      const exportedTypes = publicTypeExportsBySpecifier.get(node.importSpecifier);
      if (!exportedTypes || !exportedTypes.has(node.name)) {
        fail(
          5,
          "runtime vs type-only contract",
          `typeNode ${key} claims public import "${node.name}" from "${node.importSpecifier}", but it is not exported as a type there`
        );
      }
      if (node.declarationPath !== null) {
        const declAbs = resolveInsidePkgRoot(pkgRoot, node.declarationPath);
        if (!declAbs || !fs.existsSync(declAbs)) {
          fail(5, "runtime vs type-only contract", `typeNode ${key} declarationPath does not exist in tarball: ${node.declarationPath}`);
        }
        const expectedPaths = publicTypeDeclPathsBySpecifier.get(node.importSpecifier)?.get(node.name);
        if (!expectedPaths || !expectedPaths.has(normalizePosixPath(node.declarationPath))) {
          fail(
            5,
            "runtime vs type-only contract",
            `typeNode ${key} declarationPath "${node.declarationPath}" does not match actual declaration(s) for ${node.importSpecifier}#${node.name}`
          );
        }
      }
    } else if (node.visibility === "internal-only") {
      if (node.importable || node.importSpecifier !== null || !node.id.startsWith("type:internal:")) {
        fail(5, "runtime vs type-only contract", `typeNode ${key} has inconsistent internal-only metadata`);
      }
      if (allPublicTypeExports.has(node.name)) {
        fail(5, "runtime vs type-only contract", `typeNode ${key} marked internal-only but "${node.name}" is publicly exported`);
      }
      if (!node.declarationPath || !normalizePosixPath(node.declarationPath).startsWith("dist/@types/")) {
        fail(5, "runtime vs type-only contract", `typeNode ${key} internal-only node must have declarationPath under dist/@types/`);
      }
      const declAbs = resolveInsidePkgRoot(pkgRoot, node.declarationPath);
      if (!declAbs || !fs.existsSync(declAbs)) {
        fail(5, "runtime vs type-only contract", `typeNode ${key} declarationPath does not exist in tarball: ${node.declarationPath}`);
      }
      const sf = dtsProject.getSourceFile(declAbs);
      if (!sf || !sourceFileDeclaresTypeName(sf, node.name)) {
        fail(5, "runtime vs type-only contract", `typeNode ${key} declarationPath "${node.declarationPath}" does not declare "${node.name}"`);
      }
    } else if (node.visibility === "external") {
      if (node.importable || node.importSpecifier !== null || node.declarationPath !== null || !node.id.startsWith("type:external:")) {
        fail(5, "runtime vs type-only contract", `typeNode ${key} has inconsistent external metadata`);
      }
      if (allPublicTypeExports.has(node.name)) {
        fail(5, "runtime vs type-only contract", `typeNode ${key} marked external but "${node.name}" is publicly exported by the package`);
      }
    }
  }

  pass(
    5,
    "runtime vs type-only contract",
    `Two-way export parity, declarationPath, importKind, and ${typeNodes.length} typeGraph export points verified against tarball`
  );

  // 6. backend / frontend / shared boundaries (including independent boundary fixtures)
  for (const sym of artifact.symbols) {
    const ep = entrypointsBySpecifier.get(sym.entrypoint);
    if (!ep.allowedEnvironments.includes(sym.environment)) {
      fail(
        6,
        "Environment boundaries",
        `Symbol ${sym.id} has environment "${sym.environment}" not allowed by entrypoint ${ep.specifier} ([${ep.allowedEnvironments.join(", ")}])`
      );
    }
  }

  if (!fs.existsSync(boundariesPath)) {
    fail(6, "Environment boundaries", `Missing independent boundary fixtures file: ${boundariesPath}`);
  }
  const boundaryFixtures = JSON.parse(fs.readFileSync(boundariesPath, "utf8"));
  const pinnedSymbols = boundaryFixtures.symbols ?? {};
  for (const [symId, expectedEnv] of Object.entries(pinnedSymbols)) {
    const sym = symbolsById.get(symId);
    if (!sym) {
      fail(6, "Environment boundaries", `Boundary fixture symbol ${symId} is missing from manifest`);
    }
    if (sym.environment !== expectedEnv) {
      fail(
        6,
        "Environment boundaries",
        `Boundary fixture violation: ${symId} has environment "${sym.environment}", expected "${expectedEnv}"`
      );
    }
  }

  for (const ex of artifact.examples) {
    const exEnvs = new Set(ex.environments);
    for (const symId of ex.usedSymbolIds) {
      const sym = symbolsById.get(symId);
      if (exEnvs.size === 1 && exEnvs.has("frontend") && sym.environment === "backend") {
        fail(6, "Environment boundaries", `Frontend-only example ${ex.id} imports backend-only symbol ${sym.id}`);
      }
      if (exEnvs.size === 1 && exEnvs.has("backend") && sym.environment === "frontend") {
        fail(6, "Environment boundaries", `Backend-only example ${ex.id} imports frontend-only symbol ${sym.id}`);
      }
      if (exEnvs.size === 1 && exEnvs.has("shared") && sym.environment !== "shared") {
        fail(6, "Environment boundaries", `Shared-only example ${ex.id} imports ${sym.environment} symbol ${sym.id}`);
      }
    }
  }
  pass(
    6,
    "Environment boundaries",
    `No boundary violations across symbols, ${Object.keys(pinnedSymbols).length} pinned fixtures, or examples`
  );

  // 7. Verified examples
  for (const ex of artifact.examples) {
    if (ex.verification.passed !== true) {
      fail(7, "Verified examples", `Example ${ex.id} has verification.passed !== true (method=${ex.verification.method})`);
    }
    const exAbs = resolveInsidePkgRoot(pkgRoot, ex.path);
    if (!exAbs || !fs.existsSync(exAbs)) {
      fail(7, "Verified examples", `Example ${ex.id} file missing from tarball: ${ex.path}`);
    }
    const liveHash = sha256File(exAbs);
    if (liveHash !== ex.sha256) {
      fail(7, "Verified examples", `Example ${ex.id} sha256 mismatch (stale manifest): expected ${liveHash}, got ${ex.sha256}`);
    }
    for (const symId of ex.usedSymbolIds) {
      const sym = symbolsById.get(symId);
      if (sym.deprecated && !ex.allowDeprecated) {
        fail(7, "Verified examples", `Example ${ex.id} uses deprecated symbol ${sym.id} without allowDeprecated: true`);
      }
    }
  }
  pass(7, "Verified examples", `${artifact.examples.length} packaged examples verified (passed=true, sha256 match, deprecation guard OK)`);

  // 8. Size sanity check
  const byteSize = Buffer.byteLength(rawManifest, "utf8");
  const maxBytes = typeof args["max-bytes"] === "string"
    ? Number(args["max-bytes"])
    : (artifact.constraints?.maxBytes ?? DEFAULT_MAX_BYTES);
  const warnBytes = typeof args["warn-bytes"] === "string"
    ? Number(args["warn-bytes"])
    : Math.min(DEFAULT_WARN_BYTES, maxBytes);

  if (byteSize > maxBytes) {
    fail(8, "Size sanity check", `authoring-api.json is ${formatBytes(byteSize)}, exceeding maxBytes ${formatBytes(maxBytes)}`);
  }
  if (byteSize > warnBytes) {
    console.warn(`[WARN] 8. Size sanity check — authoring-api.json is ${formatBytes(byteSize)} (above warning threshold ${formatBytes(warnBytes)})`);
  }
  pass(8, "Size sanity check", `${formatBytes(byteSize)} / ${formatBytes(maxBytes)} budget`);

  // Optional prompt drift check (--check-prompt Assistant.md)
  if (typeof args["check-prompt"] === "string") {
    const findings = verifyPromptDrift(args["check-prompt"], tarballPkg.name, entrypointsBySpecifier, symbolNamesBySpecifier);
    if (findings.length > 0) {
      fail("prompt-drift", `Prompt drift check (${args["check-prompt"]})`, findings.join("; "));
    }
    pass("prompt-drift", `Prompt drift check (${args["check-prompt"]})`, "No stale entrypoints or unknown named imports");
  }

  verifyKnowledge(pkgRoot);
  if (args.manifest) {
    const embedded = JSON.parse(fs.readFileSync(regularFile(pkgRoot, "dist/authoring-api.json"), "utf8"));
    assert.deepEqual({
      ...artifact,
      package: { ...artifact.package, tarballSha256: null, tarballFilename: null },
    }, embedded, "Detached authoring contract differs from the knowledge-bound manifest");
  }
  assert.equal(sha256File(tarballPath), actualTarballSha256, "Archive changed during verification");
  console.log("Packed knowledge and schema match deterministic replay.");

  console.log(`\nauthoring-api verification PASSED (${checks.length} checks) against ${actualTarballName}.`);
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
