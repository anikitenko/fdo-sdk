import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { canonicalPath } from "./package-path.mjs";
import { verifyPackFileList } from "./verify-types-pack-lib.mjs";

// npm emits short, ASCII, regular USTAR entries for this inventory. Reject
// extensions (including PAX/GNU name overrides) instead of reconciling two
// tar readers' interpretations of names, link targets or entry boundaries.
const zero = bytes => bytes.every(byte => byte === 0);
function octal(bytes) {
  const value = bytes.toString("latin1");
  assert(/^ *[0-7]+[ \0]+$/.test(value), "Invalid tar number");
  return Number.parseInt(value, 8);
}

export function inspectArchive(compressed) {
  const data = gunzipSync(compressed, { maxOutputLength: 16 * 1024 * 1024 });
  assert.equal(data.length % 512, 0, "Truncated archive");
  const entries = new Map();
  let offset = 0;
  while (offset < data.length) {
    const h = data.subarray(offset, offset + 512);
    if (zero(h)) break;
    assert.equal(h.toString("latin1", 257, 265), "ustar\x0000", "Unsupported tar header");
    const checksum = h.reduce((sum, b, i) => sum + (i >= 148 && i < 156 ? 32 : b), 0);
    assert.equal(octal(h.subarray(148, 156)), checksum, "Invalid tar checksum");
    assert(h[156] === 48 && zero(h.subarray(157, 257)) && zero(h.subarray(345)),
      "Only short regular entries without links are permitted");
    const end = h.indexOf(0);
    assert(end > 8 && end < 100 && zero(h.subarray(end, 100)), "Malformed archive name");
    const name = h.toString("latin1", 0, end);
    assert(name.startsWith("package/"), "Invalid package prefix");
    const file = canonicalPath(name.slice(8));
    assert(!entries.has(file), "Duplicate archive entry " + file);
    const size = octal(h.subarray(124, 136));
    offset += 512;
    const next = offset + Math.ceil(size / 512) * 512;
    assert(next <= data.length && zero(data.subarray(offset + size, next)), "Invalid entry size or padding");
    entries.set(file, data.subarray(offset, offset + size));
    offset = next;
  }
  assert(data.length - offset >= 1024 && zero(data.subarray(offset)), "Invalid tar terminator");
  verifyPackFileList([...entries.keys()]);
  return entries;
}

// Destination must be new and under a private temporary directory. Only
// materialize checked bytes, never ownership, permissions or links from tar.
export function extractArchive(compressed, destination) {
  const entries = inspectArchive(compressed);
  fs.mkdirSync(destination, { mode: 0o700 });
  for (const [relative, bytes] of entries) {
    const file = path.join(destination, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes, { flag: "wx" });
  }
}
