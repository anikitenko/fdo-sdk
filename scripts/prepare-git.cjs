// npm prepares a Git dependency from a checkout without dist/. Its packer
// sets npm_package_resolved and runs prepare, but skips our normal prepack.
const { execFileSync } = require("node:child_process");
if (process.env.npm_package_resolved) {
    execFileSync(process.execPath, [process.env.npm_execpath, "run", "build"], { stdio: "inherit" });
}
