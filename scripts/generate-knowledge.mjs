import fs from "node:fs";
import { compileKnowledge, verifyKnowledge } from "./lib/knowledge.mjs";

if (process.argv[2] === "--check") {
  verifyKnowledge();
  console.log("Knowledge replay matched both generated files.");
} else {
  for (const [name, bytes] of Object.entries(compileKnowledge())) {
    fs.writeFileSync("dist/" + name, bytes);
    console.log("Generated dist/" + name, Buffer.byteLength(bytes), "bytes");
  }
}
