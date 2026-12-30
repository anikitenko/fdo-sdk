import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { load as yaml } from "js-yaml";
import { replayHostedHistory, replayHostedPair } from "./hosted-history.mjs";
import { generationInputs } from "./review.mjs";
import { hash } from "./proposal-contract.mjs";

const archive = process.env.FDO_KNOWLEDGE_ARCHIVE;
const runs = ["52688218070", "52689934551"];

function privateCopy(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sdk-hosted-test-"));
  t.after(() => fs.rmSync(tmp, { force: true, recursive: true }));
  for (const id of runs) fs.mkdirSync(path.join(tmp, id), { mode: 0o700 });
  return tmp;
}

test("a locally chosen owner, receipt set or archive digest cannot open the migration path", t => {
  for (const mode of ["mock", "live", "offline"]) {
    const plan = { mode: "full", profile: { mode }, runId: runs[1] };
    assert.throws(() => replayHostedPair({ plan, responses: [] }, {}), /Unrecognized historical pair/);
  }
  const directory = privateCopy(t);
  const zip = path.join(directory, runs[0], "unapproved-candidate.zip");
  fs.writeFileSync(zip, "locally supplied");
  assert.throws(() => replayHostedHistory(directory, {}), /Changed historical/);
  fs.unlinkSync(zip);
  fs.symlinkSync(import.meta.filename, zip);
  assert.throws(() => replayHostedHistory(directory, {}), /Expected regular package path/);
});

test("hosted migration checks the exact archived pair and refuses a later live predecessor or failed run",
  { skip: !archive }, t => {
    const { jobs } = yaml(fs.readFileSync(".github/workflows/knowledge-propose.yml", "utf8"));
    const guard = jobs.preflight.steps.find(s => s.if === "inputs.migration");
    const work = privateCopy(t);
    const records = runs.map(id => JSON.parse(fs.readFileSync(path.join(archive, id, "run.json"))));
    const history = records.map(({ id, run_number, display_title }) => ({ id, run_number, display_title }));
    const gh = `
      gh() {
        case "$2" in
          *workflows/*) echo "$HISTORY" ;;
          *runs/52688218070) jq --arg outcome "$OUTCOME" '.conclusion = $outcome' "$ARCHIVE/52688218070/run.json" ;;
          *runs/52689934551) cat "$ARCHIVE/52689934551/run.json" ;;
          *artifacts/18215915568/zip) cat "$ARCHIVE/52688218070/unapproved-candidate.zip" ;;
          *artifacts/18216515804/zip) cat "$ARCHIVE/52689934551/unapproved-candidate.zip" ;;
          *artifacts/18215915568) jq '.artifacts[] | select(.id == 18215915568)' "$ARCHIVE/52688218070/artifacts.json" ;;
          *artifacts/18216515804) jq '.artifacts[] | select(.id == 18216515804)' "$ARCHIVE/52689934551/artifacts.json" ;;
          *) return 1 ;;
        esac
      }
    `;
    const run = (patch = {}) => execFileSync("bash", ["-c", gh + guard.run], {
      cwd: work, stdio: "pipe", env: {
        PATH: process.env.PATH, ARCHIVE: path.resolve(archive), FACTORY_ACTION: "preflight",
        GENERATION: "full", SOURCE_RUN: runs[1], GITHUB_RUN_ID: "901", APPROVE_DIGEST: hash(1),
        DECISIONS_SHA: hash(2), OUTCOME: "success", HISTORY: JSON.stringify({ total_count: 2, workflow_runs: history }),
        ...patch,
      },
    });
    const newer = [...history, { ...history[1], id: 900, run_number: 20 }];
    for (const patch of [{ HISTORY: JSON.stringify({ total_count: 3, workflow_runs: newer }) },
      { OUTCOME: "failure" }, { FACTORY_ACTION: "promote" }, { SOURCE_RUN: runs[0] }])
      assert.throws(() => run(patch), undefined, JSON.stringify(patch));
    run();
    for (const id of runs) {
      const expected = fs.readFileSync(path.join(archive, id, "candidate.json"));
      const actual = fs.readFileSync(path.join(work, "knowledge-candidates/history", id, "candidate.json"));
      assert(expected.equals(actual));
    }
  });

// The archived evidence is intentionally absent from Git and npm. Run with
// FDO_KNOWLEDGE_ARCHIVE pointing to the maintainer's two private directories.
test("the exact owning compiler reproduces both paid candidates and the destructive v5 repair",
  { skip: !archive }, () => {
    const { candidates, provenance, changes } = replayHostedHistory(archive, generationInputs("full"));
    assert.deepEqual(provenance.map(p => p.runId), runs);
    assert.deepEqual(candidates.map(hash), [
      "8f7b1ec3676ca81a36f703da471661e4627791b9fd4bb7762884c5a4f42b7893",
      "f8a08b35e42fdd74575d6798612c7d6fb6f4e69cd071902c1dc412caa590fef0",
    ]);
    const [original, repair] = candidates;
    assert.deepEqual(repair.plan.repair.responses, original.responses);
    for (const key of Object.keys(original.accounting))
      assert.equal(repair.cumulativeAccounting[key], original.accounting[key] + repair.accounting[key]);
    assert.equal(repair.cumulativeAccounting.estimatedMicroUsd, 152817);
    assert.deepEqual(candidates.map(c => [c.responses.length, c.report.counts.pending, c.report.coverage.indexedDomains]),
      [[59, 228, 52], [9, 225, 55]]);
    const { lost, gained, shared, changed, repeated } = changes.records;
    assert.deepEqual([lost.length, gained.length, shared, changed.length, repeated.length], [15, 12, 213, 6, 10]);
    assert.equal(lost.filter(id => id.startsWith("storage:r")).length, 4);
    assert.equal(lost.filter(id => id.startsWith("storage:p")).length, 1);
    assert.deepEqual(changes.regressed, ["recovery", "retry"]);
    assert.deepEqual(changes.closed, []);
    assert.equal(changes.edges.lost.length, 5);
  });

test("changed provenance, ledger, parent response, model, candidate or SDK evidence fails closed",
  { skip: !archive }, t => {
    const directory = privateCopy(t);
    const file = (base, name) => path.join(base, runs[0], name);
    const copy = name => fs.copyFileSync(file(archive, name), file(directory, name));
    for (const name of ["unapproved-candidate.zip", "candidate.json", "run.json", "artifacts.json"]) copy(name);
    for (const [name, alter] of [
      ["run.json", r => r.conclusion = "failure"],
      ["run.json", r => r.run_attempt++],
      ["run.json", r => r.head_branch = "other"],
      ["run.json", r => r.head_repository.id++],
      ["artifacts.json", r => r.artifacts[0].id++],
      ["artifacts.json", r => r.artifacts[0].digest = hash("changed")],
      ["candidate.json", r => r.accounting.requests++],
      ["ledger.json", r => r.entries[0].estimatedMicroUsd++],
    ]) {
      const data = JSON.parse(fs.readFileSync(file(archive, name)));
      alter(data);
      fs.writeFileSync(file(directory, name), JSON.stringify(data));
      assert.throws(() => replayHostedHistory(directory, {}), /Wrong historical|Wrong artifact|Changed historical/);
      copy(name);
    }
    const raw = fs.readFileSync(path.join(archive, runs[1], "responses.json"));
    const inputs = generationInputs("full");
    for (const alter of [
      e => e.plan.repair.responses.pop(),
      e => e.plan.repair.plan.profile.model = "offline",
      e => e.plan.revision = "a".repeat(40),
      e => e.responses[0].textSha256 = hash("replacement"),
      e => e.responses[0].usage.input_tokens++,
      e => e.responses.reverse(),
    ]) {
      const envelope = JSON.parse(raw);
      alter(envelope);
      assert.throws(() => replayHostedPair(envelope, inputs), /Unrecognized historical pair/);
    }
    inputs.packets[0].evidence[0].sha256 = hash("stale");
    assert.throws(() => replayHostedPair(JSON.parse(raw), inputs), /Historical SDK evidence changed/);
  });
