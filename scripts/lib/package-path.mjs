import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

// Accept a single spelling on all supported filesystems. Never repair paths.
export function canonicalPath(relative) {
  assert(typeof relative === "string" && relative.split("/").every(part =>
    /^[A-Za-z0-9_@-][A-Za-z0-9_@.-]*$/.test(part) && !part.endsWith(".") &&
    !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(part)
  ), "Noncanonical package path: " + JSON.stringify(relative));
  return relative;
}

export function regularFile(root, relative) {
  const base = fs.realpathSync(root);
  let current = base;
  const parts = canonicalPath(relative).split("/");
  for (const [i, part] of parts.entries()) {
    current = path.join(current, part);
    const stat = fs.lstatSync(current);
    assert(i === parts.length - 1 ? stat.isFile() && stat.nlink === 1 : stat.isDirectory(),
      "Expected regular package path: " + relative);
  }
  assert.equal(fs.realpathSync.native(current), current, "Noncanonical real path: " + relative);
  return current;
}
