import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { regularFile } from "../lib/package-path.mjs";
import { hash } from "./proposal-contract.mjs";
import { makePlan } from "./factory-plan.mjs";

const directory = "knowledge-candidates";
const env = process.env;
const [command, ...extra] = process.argv.slice(2);
const git = (...args) => execFileSync("git", args, { encoding: "utf8", timeout: 30000 }).trim();
function output(name, digest) {
  assert.match(digest, /^[a-f0-9]{64}$/);
  if (env.GITHUB_ACTIONS) fs.appendFileSync(env.GITHUB_OUTPUT, name + "=" + digest + "\n");
}

function save(file, data) {
  fs.writeFileSync(directory + "/" + file, JSON.stringify(data), { flag: "wx", mode: 0o600 });
}

function read(file, digest) {
  const name = regularFile(".", directory + "/" + file);
  assert(fs.statSync(name).size <= 12 * 1024 * 1024);
  const bytes = fs.readFileSync(name);
  const data = JSON.parse(bytes);
  assert(Buffer.from(JSON.stringify(data)).equals(bytes));
  if (digest !== undefined) assert(hash(data) === digest);
  return data;
}

async function main() {
  assert(!extra.length);
  if (command === "preflight" || command === "validate") {
    assert(git("status", "--porcelain", "--untracked-files=all") === "");
    assert(git("rev-parse", "HEAD") === env.REVIEWED_REVISION);
    if (env.GITHUB_ACTIONS) assert(env.GITHUB_SHA === env.REVIEWED_REVISION && env.GITHUB_RUN_ATTEMPT === "1");
    const { generationInputs } = await import("./review.mjs");
    const diagnostic = env.GENERATION === "diagnostic";
    assert(!diagnostic || command === "preflight");
    const inputs = generationInputs(diagnostic ? "full" : env.GENERATION);
    if (command === "preflight") {
      if (env.MIGRATION === "true") {
        assert(["live", "preflight"].includes(env.FACTORY_ACTION) && env.GENERATION === "full" &&
          env.MODE === "live" && env.SOURCE_RUN === "52689934551" && env.DECISIONS_SHA);
        const { recoverHosted } = await import("./migration.mjs");
        const recovered = recoverHosted(directory + "/history", inputs);
        const candidateSha256 = hash(recovered);
        assert.equal(candidateSha256, env.APPROVE_DIGEST, "Changed recovery candidate");
        const { plan, responses } = recovered;
        inputs.repair = { plan, responses, candidateSha256, decisionsSha256: env.DECISIONS_SHA };
      } else if (env.SOURCE_RUN || env.APPROVE_DIGEST) {
        assert(env.SOURCE_RUN && env.APPROVE_DIGEST);
        if (env.DECISIONS_SHA) {
          const { replayCandidate, candidateBytes } = await import("./factory-validate.mjs");
          const file = regularFile(".", directory + "/previous/candidate.json");
          assert(fs.statSync(file).size <= candidateBytes);
          const { plan, responses } = replayCandidate(fs.readFileSync(file), env);
          inputs.repair = { plan, responses, candidateSha256: env.APPROVE_DIGEST, decisionsSha256: env.DECISIONS_SHA };
        } else inputs.checkpoint = read("previous/checkpoint.json", env.APPROVE_DIGEST);
      }
      const { plan, requests } = makePlan(inputs, env);
      const { Ajv2020 } = await import("ajv/dist/2020.js");
      const ajv = new Ajv2020({ strict: true });
      for (const { body } of requests) ajv.compile(body.text.format.schema);
      const digest = hash(plan);
      if (!inputs.checkpoint && !inputs.repair) fs.mkdirSync(directory, { mode: 0o700 });
      save("inputs.json", inputs);
      save("plan.json", plan);
      output("digest", digest);
      const { revision, runId, mode, profile, totals } = plan;
      const resume = plan.resume && { runId: plan.resume.plan.runId, checkpointSha256: plan.resume.checkpointSha256,
        reused: plan.resume.reused, blocked: plan.resume.blocked, previousAccounting: plan.resume.ledger.accounting };
      const repair = plan.repair && { sourceRun: plan.repair.plan.runId, candidateSha256: plan.repair.candidateSha256,
        decisionsSha256: plan.repair.decisionsSha256, domains: plan.packets.map(p => p.domain) };
      console.log(JSON.stringify({ revision, runId, mode, profile, totals, digest, resume, repair, debugRecipient: plan.debug }));
      if (env.FACTORY_ACTION === "live") assert(!resume?.blocked.length && totals.requests > 0, "No safe continuation");
      return;
    }
    assert(env.RESULT_DIGEST);
    const completed = read("responses.json", env.RESULT_DIGEST);
    const { plan, responses } = completed;
    assert.deepEqual(completed, { plan, responses }, "Expected completed response envelope");
    assert(hash(plan) === env.INPUT_DIGEST && plan.revision === env.REVIEWED_REVISION);
    assert(plan.runId === env.GITHUB_RUN_ID && plan.mode === env.GENERATION && plan.profile.mode === env.MODE);
    const { candidateFor } = await import("./factory-validate.mjs");
    const candidate = candidateFor(inputs, plan, responses);
    const candidateSha256 = hash(candidate);
    save("candidate.json", candidate);
    const { status, coverage, counts, executionComplete, mechanicallyValid, semanticallyValid, quality } = candidate.report;
    console.log(JSON.stringify({ candidateSha256, status, accounting: candidate.accounting,
      retainedAccounting: candidate.retainedAccounting, cumulativeAccounting: candidate.cumulativeAccounting,
      executionComplete, mechanicallyValid, semanticallyValid, quarantinedDomains: coverage.excluded.length,
      quarantinedReceipts: candidate.responses.filter(r => r.quarantine).length,
      essentialCoverage: quality.ready, coverageGaps: quality.gaps, releaseReady: false,
      analyzed: coverage.analyzed, total: coverage.total, abstained: coverage.abstained,
      indexedDomains: coverage.indexedDomains, actionableDomains: coverage.actionableDomains, counts }));
    if (!executionComplete || !mechanicallyValid) process.exitCode = 1;
    return;
  }
  if (command === "live" || command === "mock") {
    assert(command === env.MODE);
    const { runInference } = await import("./factory-inference.mjs");
    const result = await runInference(read("inputs.json"), env);
    if (env.GENERATION === "diagnostic") {
      const { diagnostic } = result;
      console.log(JSON.stringify({ diagnosticSha256: hash(diagnostic), status: diagnostic.records[0].status }));
      if (diagnostic.records[0].status === "quarantined") process.exitCode = 1;
      return;
    }
    save("responses.json", result);
    const resultSha256 = hash(result);
    output("result", resultSha256);
    console.log(JSON.stringify({ resultSha256, domains: result.responses.length }));
    return;
  }
  throw Error("invalid command");
}

try {
  await main();
} catch (error) {
  // No assertion values, provider errors, prompt excerpts, shell output or headers.
  const publicReasons = ["Missing or invalid debug public key", "timeout", "rejected-response", "transport-error", "Main moved", "Expired",
    "Expected one canonical diagnostic domain", "invalid-domain-claim", "No safe continuation", "Checkpoint chain too deep",
    "No affected domains. Skip generation or select full for removals.",
    "Domain request exceeds byte limit", "Domain exceeds cost limit", "Run exceeds approved ceiling"];
  console.error(JSON.stringify({ outcome: publicReasons.includes(error.message) ? error.message : "rejected" }));
  process.exitCode = 1;
}
