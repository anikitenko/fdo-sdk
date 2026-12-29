// Independent USTAR writer. Recompute both the embedded authoring digest and
// the detached tarball stamp so a stale outer hash cannot mask a regression.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { test, after } from "node:test";
import { extractArchive } from "../lib/package-archive.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sdk-archive-tests-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const hash = data => createHash("sha256").update(data).digest("hex");
const encode = value => Buffer.from(JSON.stringify(value, null, 2) + "\n");
const files = ["package.json", "README.md", "LICENSE.md", ...JSON.parse(fs.readFileSync("package.json")).files];
const original = new Map(files.map(file => [file, fs.readFileSync(file)]));

function record(name, data = Buffer.alloc(0), type = "0", link = "") {
  const h = Buffer.alloc(512);
  h.write(name);
  h.write("0000644", 100);
  h.write(data.length.toString(8).padStart(11, "0"), 124);
  h.fill(32, 148, 156);
  h.write(type, 156);
  h.write(link, 157);
  h.write("ustar\x0000", 257);
  h.write(h.reduce((a, b) => a + b).toString(8).padStart(6, "0") + "\0 ", 148);
  return Buffer.concat([h, data, Buffer.alloc((512 - data.length % 512) % 512)]);
}
const pack = records => gzipSync(Buffer.concat([...records, Buffer.alloc(1024)]), { level: 1 });

test("preflight rejects malformed paths, duplicate spellings, links and special entries before writing", () => {
  const ok = record("package/README.md");
  const destination = path.join(dir, "must-not-exist");
  for (const name of ["/package/a", "a/b", "package/", "package/./README.md", "package//README.md",
    "package/docs/../README.md", "package/a\\b", "package/a\nb", "package/a\0b", "package/a.", "package/C:/x"]) {
    assert.throws(() => extractArchive(pack([ok, record(name)]), destination), /path|prefix|name/i, name);
  }
  for (const type of ["1", "2", "3", "4", "5", "6", "7", "L", "K", "g", "x"]) {
    assert.throws(() => extractArchive(pack([ok, record("package/docs/a.md", undefined, type)]), destination), /regular/);
  }
  for (const name of ["package/README.md", "package/readme.md"]) {
    assert.throws(() => extractArchive(pack([ok, record(name)]), destination), /duplicate/i);
  }
  const damaged = Buffer.from(ok);
  damaged[10] ^= 1;
  assert.throws(() => extractArchive(pack([damaged]), destination), /checksum/);
  assert.throws(() => extractArchive(pack([ok, Buffer.alloc(1024), ok]), destination), /terminator/);
  assert(!fs.existsSync(destination));
});

function fixture(id, change = () => {}) {
  const entries = new Map(original);
  const api = JSON.parse(entries.get("dist/authoring-api.json"));
  const knowledge = JSON.parse(entries.get("dist/knowledge.json"));
  const registry = api.symbols.find(s => s.id === "sym:.:PluginRegistry");
  change(api, knowledge, registry.members.find(m => m.name === "useStore"));
  entries.set("dist/authoring-api.json", encode(api));
  knowledge.sdk.authoringApiSha256 = hash(encode(api));
  entries.set("dist/knowledge.json", encode(knowledge));
  const records = [];
  for (const [file, data] of entries) {
    const name = "package/" + file;
    if (id === "duplicate" && file === "dist/knowledge.json") records.push(record(name, Buffer.from("{}")));
    if (id === "link" && file === "examples/fixtures/minimal-plugin.fixture.ts") {
      records.push(record(name, undefined, "2", path.resolve(file)));
    } else records.push(record(name, data));
  }
  if (id === "extra") records.push(record("package/docs/Planner.md", Buffer.from("report")));
  const bytes = pack(records);
  api.package.tarballFilename = id + ".tgz";
  api.package.tarballSha256 = hash(bytes);
  const archive = path.join(dir, api.package.tarballFilename);
  const manifest = path.join(dir, id + ".json");
  fs.writeFileSync(archive, bytes);
  fs.writeFileSync(manifest, encode(api));
  const result = spawnSync(process.execPath, ["scripts/verify-authoring-api.mjs", "--tarball", archive,
    "--manifest", manifest, "--require-tarball-sha256"], { encoding: "utf8", timeout: 30000 });
  assert.ifError(result.error);
  return result;
}

test("independent positive archive and detached stamp pass the release verifier", () => {
  const result = fixture("valid");
  assert.equal(result.status, 0, result.stderr);
});
for (const [id, error, change] of [
  ["duplicate", /Duplicate archive entry/],
  ["link", /regular entries without links/],
  ["extra", /undeclared file: docs\/Planner.md/],
  ["wrongapi", /Runtime SDK API version mismatch/, (a, k) => {
    a.package.sdkApiVersion = k.sdk.sdkApiVersion = "9.0.0";
  }],
  ["static", /Member identity mismatch/, (a, k, m) => { m.static = false; }],
  ["optional", /Member identity mismatch/, (a, k, m) => { m.optional = true; }],
  ["member-kind", /Member identity mismatch/, (a, k, m) => { m.kind = "property"; }],
  ["import-kind", /importKind/, a => {
    a.symbols.find(s => s.id === "sym:.:StoreLifecycle").importKind = "runtime";
    a.stats.typeOnlyCount--;
    a.stats.runtimeOnlyCount++;
  }],
]) {
  test("reject independently restamped archive " + id, () => {
    const result = fixture(id, change);
    assert.equal(result.status, 1);
    assert.match(result.stderr, error);
  });
}
