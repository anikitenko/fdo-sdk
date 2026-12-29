// Synthetic environment and in-memory Responses transport only.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { mockDomain } from "../lib/knowledge-domain.mjs";
import { hash } from "./proposal-contract.mjs";
import { makePlan } from "./factory-plan.mjs";
import { runInference } from "./factory-inference.mjs";
import { generationInputs } from "./review.mjs";

export const revision = "a".repeat(40);
export const now = 1900000000000;
export const repo = "anikitenko/fdo-sdk";
export const inputs = generationInputs("full");
export const small = { ...inputs, packets: inputs.packets.slice(0, 3) };
export const live = {
  MODE: "live", GENERATION: "full", MODEL: "gpt-6-luna", RATE: "125,500,20000000", EXPIRES: "1900003600",
  GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: repo, GITHUB_REF: "refs/heads/main",
  GITHUB_WORKFLOW_REF: repo + "/.github/workflows/knowledge-propose.yml@refs/heads/main",
  GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_RUN_ID: "123", GITHUB_RUN_ATTEMPT: "1",
  GITHUB_SHA: revision, GITHUB_WORKFLOW_SHA: revision, MAIN_HEAD: revision, REVIEWED_REVISION: revision,
  OPENAI_API_KEY: "synthetic-test-only",
};
export function approved(data, config = live) {
  const digest = hash(makePlan(data, config, now).plan);
  return { ...config, INPUT_DIGEST: digest, KNOWLEDGE_APPROVAL: config.GITHUB_RUN_ID + ":" + digest };
}
export function fixture(t, options = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "sdk-factory-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const calls = [];
  function send(url, settings, respond) {
    assert.equal(url, "https://api.openai.com/v1/responses");
    assert.equal(settings.method, "POST");
    assert.equal(settings.agent, false);
    assert.equal(settings.headers.Authorization, "Bearer " + live.OPENAI_API_KEY);
    const request = new EventEmitter();
    request.end = text => {
      assert(!text.includes(live.OPENAI_API_KEY));
      const body = JSON.parse(text);
      calls.push(body);
      if (options.disconnect) return request.emit("error", Error("private"));
      if (options.timeout) {
        settings.signal.addEventListener("abort", () => request.emit("error", Error("private")));
        return;
      }
      const data = {
        object: "response", model: body.model, service_tier: "default", status: "completed",
        error: null, incomplete_details: null,
        usage: { input_tokens: 1000, output_tokens: 600, total_tokens: 1600 },
        output: [{ type: "message", role: "assistant", status: "completed", content: [
          { type: "output_text", text: JSON.stringify(mockDomain(JSON.parse(body.input))) },
        ] }],
      };
      options.mutate?.(data, calls.length, JSON.parse(body.input));
      const stream = Readable.from([Buffer.from(options.raw ?? JSON.stringify(data))]);
      respond(Object.assign(stream, {
        complete: true, statusCode: options.status ?? 200,
        headers: { "content-type": "application/json", "x-request-id": "req-fixture", "private-header": "never-log" },
      }));
    };
    return request;
  }
  return {
    calls, directory,
    run: (config = approved(small), data = small, defaults = {}) => runInference(data, config, {
      directory, now: () => now, head: () => revision, send, ...defaults,
    }),
  };
}
