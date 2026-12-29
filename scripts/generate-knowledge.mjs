import { verifyBehavior } from "./lib/verify-knowledge-behavior.mjs";
import fs from "node:fs";
import { assertReleasePolicy, compileKnowledge, verifyKnowledge } from "./lib/knowledge.mjs";

if (["--check", "--release"].includes(process.argv[2])) {
  verifyKnowledge();
  if (process.argv[2] === "--release") {
    const guide = JSON.parse(fs.readFileSync("dist/knowledge.json"));
    assertReleasePolicy(guide);
    if (guide.status === "generated") verifyBehavior(guide, guide.snapshot.sourceSha256);
  }
  console.log("Knowledge replay matched both generated files.");
} else {
  for (const [name, bytes] of Object.entries(compileKnowledge())) {
    fs.writeFileSync("dist/" + name, bytes);
    console.log("Generated dist/" + name, Buffer.byteLength(bytes), "bytes");
  }
}
