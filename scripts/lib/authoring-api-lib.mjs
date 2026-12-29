import { regularFile } from "./package-path.mjs";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const AUTHORING_API_SCHEMA_VERSION = "1.0.0";
export const DEFAULT_MAX_BYTES = 1024 * 1024; // 1 MiB
export const DEFAULT_WARN_BYTES = 768 * 1024; // 768 KiB

const EXCLUDED_CONTENT_FILES = new Set([
  "dist/authoring-api.json",
  "dist/authoring-api.schema.json",
]);

export function asciiCompare(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export function normalizePosixPath(value) {
  return String(value).replaceAll("\\", "/").replace(/^\.\//, "");
}

export function sha256Buffer(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

export function sha256File(filePath) {
  return sha256Buffer(fs.readFileSync(filePath));
}

function collectPackageContentFiles(packageRoot) {
  const results = [];
  const pkgPath = path.join(packageRoot, "package.json");
  if (fs.existsSync(pkgPath)) {
    results.push("package.json");
  }

  const distDir = path.join(packageRoot, "dist");
  if (!fs.existsSync(distDir)) {
    return results;
  }

  const walk = (dir) => {
    if (!fs.lstatSync(dir).isDirectory()) throw Error("Invalid dist directory");
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(abs);
        continue;
      }
      if (!entry.isFile()) throw Error("Nonregular dist file: " + abs);
      const rel = normalizePosixPath(path.relative(packageRoot, abs));
      if (EXCLUDED_CONTENT_FILES.has(rel)) continue;
      if (rel.endsWith(".map")) continue;
      if (
        rel.endsWith(".d.ts") ||
        rel.endsWith(".js") ||
        rel.endsWith(".mjs") ||
        rel.endsWith(".cjs")
      ) {
        results.push(rel);
      }
    }
  };

  walk(distDir);
  results.sort(asciiCompare);
  return results;
}

/**
 * Computes a deterministic SHA-256 over package.json and all packaged runtime
 * and declaration artifacts (excluding authoring-api.json and its schema so
 * the in-package copy has no cryptographic self-reference).
 */
export function computeContentsSha256(packageRoot) {
  const files = collectPackageContentFiles(packageRoot);
  const hash = crypto.createHash("sha256");
  for (const rel of files) {
    const fileHash = sha256File(regularFile(packageRoot, rel));
    hash.update(`${rel}\0${fileHash}\n`);
  }
  return hash.digest("hex");
}

export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

export function parseCliArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--")) continue;
    const eqIndex = token.indexOf("=");
    if (eqIndex !== -1) {
      args[token.slice(2, eqIndex)] = token.slice(eqIndex + 1);
      continue;
    }
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith("--")) {
      args[key] = next;
      i += 1;
    } else {
      args[key] = true;
    }
  }
  return args;
}

export function uniqueSorted(values) {
  return Array.from(new Set(values)).sort(asciiCompare);
}
