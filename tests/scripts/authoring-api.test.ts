import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const repoRoot = process.cwd();
const verifyScript = path.join(repoRoot, "scripts/verify-authoring-api.mjs");
const generateScript = path.join(repoRoot, "scripts/generate-authoring-api.mjs");
const schemaPath = path.join(repoRoot, "scripts/authoring-api.schema.json");
const manifestPath = path.join(repoRoot, "dist/authoring-api.json");
const cacheDir = path.join(repoRoot, ".npm-cache-pack");

interface AuthoringApiManifest {
  entrypoints: Array<{
    specifier: string;
    exportKey: string;
    exportNames: string[];
    runtimeExportNames: string[];
    typeOnlyExportNames: string[];
    counts: { total: number; runtime: number; typeOnly: number; both: number };
  }>;
  symbols: Array<{
    id: string;
    name: string;
    entrypoint: string;
    exportKey: string;
    importKind: "runtime" | "type-only" | "both";
    environment: "backend" | "frontend" | "shared";
    declarationPath: string;
    relatedTypeIds: string[];
    dependencies: string[];
    exampleIds: string[];
  }>;
  typeGraph: Record<
    string,
    {
      id: string;
      name: string;
      kind: string;
      visibility: "public" | "internal-only" | "external";
      importable: boolean;
      importSpecifier: string | null;
      declarationPath: string | null;
      summary: string | null;
      dependencies: string[];
      deprecated: boolean;
    }
  >;
  examples: Array<{
    id: string;
    path: string;
    sha256: string;
    usedSymbolIds: string[];
    verification: { passed: boolean; method: string; command: string };
  }>;
  stats: Record<string, number>;
}

function recomputeStats(manifest: AuthoringApiManifest): void {
  const typeNodes = Object.values(manifest.typeGraph);
  manifest.stats = {
    entrypointCount: manifest.entrypoints.length,
    symbolCount: manifest.symbols.length,
    runtimeOnlyCount: manifest.symbols.filter((s) => s.importKind === "runtime").length,
    typeOnlyCount: manifest.symbols.filter((s) => s.importKind === "type-only").length,
    bothCount: manifest.symbols.filter((s) => s.importKind === "both").length,
    backendSymbolCount: manifest.symbols.filter((s) => s.environment === "backend").length,
    frontendSymbolCount: manifest.symbols.filter((s) => s.environment === "frontend").length,
    sharedSymbolCount: manifest.symbols.filter((s) => s.environment === "shared").length,
    typeNodeCount: typeNodes.length,
    publicTypeCount: typeNodes.filter((t) => t.visibility === "public").length,
    internalOnlyTypeCount: typeNodes.filter((t) => t.visibility === "internal-only").length,
    externalTypeCount: typeNodes.filter((t) => t.visibility === "external").length,
    exampleCount: manifest.examples.length,
  };
}

function runVerifier(tarball: string, customManifest: string, extraArgs: string[] = []): { status: number; output: string } {
  try {
    const stdout = execFileSync(
      process.execPath,
      [verifyScript, "--tarball", tarball, "--manifest", customManifest, "--schema", schemaPath, ...extraArgs],
      { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
    );
    return { status: 0, output: stdout };
  } catch (error) {
    const err = error as { status?: number; stdout?: string; stderr?: string };
    return { status: err.status ?? 1, output: `${err.stdout ?? ""}\n${err.stderr ?? ""}` };
  }
}

describe("authoring-api generator & verifier", () => {
  let tmpDir = "";
  let tarballPath = "";
  let baseManifest: AuthoringApiManifest;

  beforeAll(() => {
    if (
      !fs.existsSync(manifestPath) ||
      !fs.existsSync(path.join(repoRoot, "dist/knowledge.json")) ||
      !fs.existsSync(path.join(repoRoot, "dist/fdo-sdk.bundle.js")) ||
      !fs.existsSync(path.join(repoRoot, "dist/@types/index.d.ts"))
    ) {
      execFileSync("npm", ["run", "build"], { cwd: repoRoot, stdio: "inherit" });
    }
    tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fdo-authoring-api-test-")));
    const packOut = execFileSync(
      "npm",
      ["pack", "--json", "--ignore-scripts", "--pack-destination", tmpDir],
      {
        cwd: repoRoot,
        encoding: "utf8",
        env: { ...process.env, npm_config_cache: cacheDir, NPM_CONFIG_CACHE: cacheDir },
      }
    );
    const jsonMatch = packOut.match(/(\[\s*\{[\s\S]*}\s*])\s*$/);
    if (!jsonMatch) throw new Error("Unable to parse npm pack output.");
    tarballPath = path.join(tmpDir, JSON.parse(jsonMatch[1])[0].filename);
    baseManifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as AuthoringApiManifest;
  }, 120_000);

  afterAll(() => {
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  function writeMutatedManifest(name: string, mutate: (copy: AuthoringApiManifest) => void): string {
    const copy = structuredClone(baseManifest);
    mutate(copy);
    recomputeStats(copy);
    const out = path.join(tmpDir, `${name}.json`);
    fs.writeFileSync(out, JSON.stringify(copy, null, 2));
    return out;
  }

  it("passes verification for the unmodified generated manifest against the packed tarball", () => {
    const result = runVerifier(tarballPath, manifestPath, ["--check-prompt", "Assistant.md"]);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain("authoring-api verification PASSED (9 checks)");
  }, 30_000);

  it("rejects removing DOMStyleMap from root symbols even after updating entrypoint lists and stats", () => {
    const mutated = writeMutatedManifest("missing-dom-style-map", (m) => {
      m.symbols = m.symbols.filter((s) => s.id !== "sym:.:DOMStyleMap");
      const rootEp = m.entrypoints.find((e) => e.exportKey === ".")!;
      rootEp.exportNames = rootEp.exportNames.filter((n) => n !== "DOMStyleMap");
      rootEp.typeOnlyExportNames = rootEp.typeOnlyExportNames.filter((n) => n !== "DOMStyleMap");
      rootEp.counts.total -= 1;
      rootEp.counts.typeOnly -= 1;
      for (const ex of m.examples) {
        ex.usedSymbolIds = ex.usedSymbolIds.filter((id) => id !== "sym:.:DOMStyleMap");
      }
    });
    const result = runVerifier(tarballPath, mutated);
    expect(result.status).not.toBe(0);
    expect(result.output).toContain("DOMStyleMap");
    expect(result.output).toContain("drift");
  }, 30_000);

  it("rejects reclassifying FDO_SDK from backend to shared via independent boundary fixtures", () => {
    const mutated = writeMutatedManifest("fdo-sdk-shared", (m) => {
      const fdo = m.symbols.find((s) => s.id === "sym:.:FDO_SDK")!;
      fdo.environment = "shared";
    });
    const result = runVerifier(tarballPath, mutated);
    expect(result.status).not.toBe(0);
    expect(result.output).toContain("Boundary fixture violation: sym:.:FDO_SDK");
  }, 30_000);

  it("rejects marking internal BrowserHostRequest as publicly importable", () => {
    const mutated = writeMutatedManifest("internal-as-public", (m) => {
      const oldKey = Object.keys(m.typeGraph).find((k) => k.endsWith(":BrowserHostRequest") && k.startsWith("type:internal:"));
      expect(oldKey).toBeTruthy();
      const node = m.typeGraph[oldKey!];
      const newKey = "type:public:BrowserHostRequest";
      delete m.typeGraph[oldKey!];
      m.typeGraph[newKey] = {
        ...node,
        id: newKey,
        visibility: "public",
        importable: true,
        importSpecifier: "@anikitenko/fdo-sdk",
      };
      for (const sym of m.symbols) {
        sym.relatedTypeIds = sym.relatedTypeIds.map((id) => (id === oldKey ? newKey : id));
        sym.dependencies = sym.dependencies.map((id) => (id === oldKey ? newKey : id));
      }
      for (const tn of Object.values(m.typeGraph)) {
        tn.dependencies = tn.dependencies.map((id) => (id === oldKey ? newKey : id));
      }
    });
    const result = runVerifier(tarballPath, mutated);
    expect(result.status).not.toBe(0);
    expect(result.output).toContain("BrowserHostRequest");
    expect(result.output).toContain("not exported as a type");
  }, 30_000);

  it("rejects a nonexistent declarationPath for DOM", () => {
    const mutated = writeMutatedManifest("missing-dom-dts", (m) => {
      const dom = m.symbols.find((s) => s.id === "sym:.:DOM")!;
      dom.declarationPath = "dist/@types/does-not-exist.d.ts";
    });
    const result = runVerifier(tarballPath, mutated);
    expect(result.status).not.toBe(0);
    expect(result.output).toContain("declarationPath does not exist in tarball");
    expect(result.output).toContain("dist/@types/does-not-exist.d.ts");
  }, 30_000);

  it("rejects an existing but mismatched declarationPath for DOM", () => {
    const mutated = writeMutatedManifest("wrong-dom-dts", (m) => {
      const dom = m.symbols.find((s) => s.id === "sym:.:DOM")!;
      dom.declarationPath = "dist/@types/Logger.d.ts";
    });
    const result = runVerifier(tarballPath, mutated);
    expect(result.status).not.toBe(0);
    expect(result.output).toContain("does not match actual declaration(s)");
  }, 30_000);

  it("includes generic constraints in typeGraph and excludes bare type parameters", () => {
    const rpa = baseManifest.symbols.find((s) => s.id === "sym:.:requestPrivilegedAction")!;
    expect(rpa.dependencies).toContain("type:public:HostPrivilegedActionRequest");
    expect(rpa.relatedTypeIds).toContain("type:public:HostPrivilegedActionRequest");

    const leaked = Object.keys(baseManifest.typeGraph).filter((k) =>
      ["type:external:TInput", "type:external:TOutput", "type:external:TRequest", "type:external:TResponse", "type:external:TResult"].includes(k)
    );
    expect(leaked).toEqual([]);
  });

  it("includes index signatures in compact interface summaries such as DOMStyleMap", () => {
    const domStyleMap = baseManifest.typeGraph["type:public:DOMStyleMap"];
    expect(domStyleMap).toBeDefined();
    expect(domStyleMap.summary).toBe(
      "interface DOMStyleMap { [propertyOrSelector: string]: string | number | null | undefined | DOMStyleMap }"
    );
  });

  it("tracks namespace and typeof-namespace member usage in examples", () => {
    const ex = baseManifest.examples.find((e) => e.id === "ex:sdk-ui-components")!;
    expect(ex.usedSymbolIds).toContain("sym:./ui:mountDialog");
    expect(ex.usedSymbolIds).toContain("sym:./ui:mountConfirmationDialog");
    expect(ex.usedSymbolIds).toContain("sym:./ui:mountPopover");
  });

  it("records verification.passed=false when --skip-example-check is used without --stamp-from", () => {
    const unverifiedOut = path.join(tmpDir, "unverified.json");
    execFileSync(
      process.execPath,
      [generateScript, "--skip-example-check", "--out", unverifiedOut],
      { cwd: repoRoot, encoding: "utf8" }
    );
    const unverified = JSON.parse(fs.readFileSync(unverifiedOut, "utf8")) as AuthoringApiManifest;
    expect(unverified.examples.every((e) => e.verification.passed === false && e.verification.method === "skipped")).toBe(true);

    const result = runVerifier(tarballPath, unverifiedOut);
    expect(result.status).not.toBe(0);
    expect(result.output).toContain("verification.passed !== true");
  }, 30_000);

  it("stamps tarballSha256 honestly via --stamp-from and passes --require-tarball-sha256", () => {
    const stampedOut = path.join(tmpDir, "stamped.json");
    execFileSync(
      process.execPath,
      [generateScript, "--skip-example-check", "--stamp-from", manifestPath, "--tarball", tarballPath, "--out", stampedOut],
      { cwd: repoRoot, encoding: "utf8" }
    );
    const result = runVerifier(tarballPath, stampedOut, ["--require-tarball-sha256", "--check-prompt", "Assistant.md"]);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain("tarballSha256=verified");
  }, 30_000);
});
