import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
    PluginRegistry, createAICapabilityBundle, createAICapabilityPreset, describeCapability,
    listAIAssistants, runCapabilityPreflight, startAIOperation, validatePluginInitPayload,
    type AIHostRequest, type AIStartOptions,
} from "../../src";
import { resetCapabilityStateForTests } from "../../src/utils/capabilities";

const all = createAICapabilityBundle(["assistants.list", "browser.interact"]);
const assistant = {
    id: "assistant-1", name: "Local", provider: "codex-cli", model: "demo", purpose: "coding",
    default: true, modes: ["text", "inspect", "interact"],
};
const inspect = { assistantId: assistant.id, access: "inspect", prompt: "Suggest a page enhancement" } as const;

function setup() {
    let identity: object;
    const requestV1 = vi.fn(async (request: AIHostRequest, _signal: AbortSignal): Promise<unknown> => {
        switch (request.action) {
            case "list": return { ok: true, assistants: [{ ...assistant, apiKey: "private" }] };
            case "start": {
                const { operationId, assistantId, access } = request;
                identity = { operationId, assistantId, access };
                return { ok: true, ...identity };
            }
            case "status": return { ok: true, ...identity, revision: 0, phase: "queued", snapshots: 0 };
            case "cancel": return { ok: true, operationId: request.operationId };
        }
    });
    PluginRegistry.configureAIOperations({ requestV1 });
    return requestV1;
}

beforeEach(() => PluginRegistry.configureCapabilities({ granted: all }));
afterEach(() => {
    PluginRegistry.configureAIOperations(null);
    resetCapabilityStateForTests();
    vi.useRealTimers();
});

describe("AI access", () => {
    test("the existing preset never opts a plugin into the browser", () => {
        const preset = createAICapabilityPreset("host.ai");
        expect(preset).toEqual(["system.ai", "system.ai.assistants.list", "system.ai.request"]);
        expect(createAICapabilityBundle()).toEqual(["system.ai", "system.ai.request"]);
        expect(createAICapabilityBundle({ operations: ["browser.inspect"] }))
            .toEqual(["system.ai", "system.ai.browser.inspect", "system.ai.request"]);
        expect(validatePluginInitPayload({ capabilities: all }).capabilities).toEqual(all);
        expect(() => validatePluginInitPayload({ capabilities: ["system.ai.browser"] })).toThrow();
        expect(() => createAICapabilityBundle(["browser" as never])).toThrow();
        expect(describeCapability("system.ai.browser.inspect").description).toContain("read-only");
        expect(describeCapability("system.ai.browser.interact").description).toContain("separate host approval");
        const report = runCapabilityPreflight({ declared: ["system.ai.browser.interact"], granted: [] });
        expect(report.missing[0].missingPrerequisites).toEqual(["system.ai", "system.ai.browser.inspect", "system.ai.request"]);
    });

    test("discovery alone cannot launch and inspection cannot interact", async () => {
        const request = setup();
        PluginRegistry.configureCapabilities({ granted: createAICapabilityBundle(["assistants.list"]) });
        expect(await listAIAssistants()).toEqual([assistant]);
        await expect(startAIOperation(inspect)).rejects.toMatchObject({ code: "ACCESS_DENIED" });
        PluginRegistry.configureCapabilities({ granted: createAICapabilityBundle(["browser.inspect"]) });
        await expect(listAIAssistants()).rejects.toMatchObject({ code: "ACCESS_DENIED" });
        await expect(startAIOperation({ ...inspect, access: "interact" })).rejects.toMatchObject({ code: "ACCESS_DENIED" });
        expect(request).toHaveBeenCalledTimes(1);
    });

    test("older hosts cannot route operations through the legacy fallback", async () => {
        expect(() => PluginRegistry.configureAIOperations({} as never)).toThrow("INVALID_REQUEST");
        await expect(listAIAssistants()).rejects.toMatchObject({ code: "HOST_UNSUPPORTED" });
        await expect(startAIOperation(inspect)).rejects.toMatchObject({ code: "HOST_UNSUPPORTED" });
    });

    test.each([null, {}, { ...inspect, assistantId: " " }, { ...inspect, access: "arbitrary" },
        { ...inspect, prompt: "" }, { ...inspect, prompt: "X".repeat(131073) }, { ...inspect, prompt: 1 },
        { ...inspect, approved: true }, { ...inspect, tools: ["browser_evaluate"] }, { ...inspect, pluginId: "spoof" },
    ])("rejects invalid or host-controlled inputs %# before dispatch", async input => {
        const request = setup();
        await expect(startAIOperation(input as unknown as AIStartOptions)).rejects.toMatchObject({ code: "INVALID_REQUEST" });
        expect(request).not.toHaveBeenCalled();
    });

    test("assistant inventory is bounded, unique and allowlisted", async () => {
        const request = setup();
        for (const assistants of [null, Array(101).fill(assistant), [null], [assistant, assistant],
            ...Object.entries({ id: "", name: "\n", provider: "", model: null, purpose: "invalid", default: 1 })
                .map(([key, value]) => [{ ...assistant, [key]: value }]),
            ...[null, ["inspect", "inspect"], ["interact"], ["root"], Array(4).fill("text")]
                .map(modes => [{ ...assistant, modes }]),
        ]) {
            request.mockResolvedValueOnce({ ok: true, assistants });
            await expect(listAIAssistants()).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
        }
        request.mockResolvedValueOnce({ ok: true, assistants: [] });
        expect(await listAIAssistants()).toEqual([]);
    });
});

describe("host-owned operations", () => {
    test("text requests select the exact assistant and return only the final text", async () => {
        const request = setup();
        const op = await startAIOperation({ assistantId: assistant.id, prompt: "hello" });
        expect(request.mock.calls[0][0]).toEqual({
            action: "start", operationId: op.operationId, assistantId: assistant.id, access: "text", prompt: "hello",
        });
        expect(await op.status()).toMatchObject({ phase: "queued", snapshots: 0 });
        request.mockResolvedValueOnce({ ok: true, ...op, phase: "completed", text: "hello", revision: 1, snapshots: 0, raw: "private" });
        const result = await op.status();
        expect(result).toEqual({ phase: "completed", text: "hello", revision: 1, snapshots: 0,
            assistantId: assistant.id, operationId: op.operationId, access: "text" });
        expect(await op.status()).toBe(result);
        PluginRegistry.configureCapabilities({ granted: [] });
        await expect(op.status()).rejects.toMatchObject({ code: "ACCESS_DENIED" });
    });

    test.each(["inspect", "interact"] as const)("requires observed snapshots for %s", async access => {
        const request = setup();
        const op = await startAIOperation({ ...inspect, access });
        const done = { ok: true, ...op, phase: "completed", revision: 5, text: "// sample" };
        request.mockResolvedValueOnce({ ...done, snapshots: 0 });
        await expect(op.status()).rejects.toMatchObject({ code: "INSPECTION_FAILED" });
        request.mockResolvedValueOnce({ ...done, snapshots: 1, rawSnapshot: "private" });
        expect(await op.status()).toMatchObject({ snapshots: 1, text: "// sample" });
        expect(await op.status()).not.toHaveProperty("rawSnapshot");
    });

    test("stale and mismatched replies never change the selection or undo progress", async () => {
        const request = setup();
        const op = await startAIOperation(inspect);
        const current = { ok: true, ...op, phase: "generating", revision: 4, snapshots: 1 };
        request.mockResolvedValueOnce(current);
        const snapshot = await op.status();
        request.mockResolvedValueOnce(current);
        expect(await op.status()).toBe(snapshot);
        request.mockResolvedValueOnce({ ...current, revision: 2 });
        await expect(op.status()).rejects.toMatchObject({ code: "STALE_STATUS" });
        for (const override of [{ revision: 5, snapshots: 0 }, { operationId: "other" }, { assistantId: "other" },
            { access: "text" }, { snapshots: -1 }, { revision: 1.5 }, { phase: "unknown" },
            ...[null, " ", "x".repeat(524289)].map(text => ({ phase: "completed", text })),
        ]) {
            request.mockResolvedValueOnce({ ...current, ...override });
            await expect(op.status()).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
        }
    });

    test("rejects browser activity on a text request", async () => {
        const request = setup();
        const op = await startAIOperation({ ...inspect, access: "text" });
        for (const [phase, snapshots] of [["completed", 1], ["inspecting", 0], ["awaiting-tab", 0]]) {
            request.mockResolvedValueOnce({ ...op, ok: true, revision: 1, phase, snapshots });
            await expect(op.status()).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
        }
    });

    test("rejects a changed assistant at start and cancels only the original operation", async () => {
        const request = setup();
        for (const override of [{ operationId: "swapped" }, { assistantId: "other" }, { access: "interact" }]) {
            request.mockImplementationOnce(async r => ({ ...r, ...override, ok: true }));
            await expect(startAIOperation(inspect)).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
            const [start, cancel] = request.mock.calls.slice(-2);
            if (start[0].action !== "start") throw new Error("Expected start request");
            expect(cancel[0]).toEqual({ action: "cancel", operationId: start[0].operationId });
        }
    });

    test("reports only known failures and never leaks host diagnostics", async () => {
        const request = setup();
        for (const response of [undefined, {}, { ok: false, code: "private" }]) {
            request.mockResolvedValueOnce(response);
            await expect(listAIAssistants()).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
        }
        request.mockRejectedValueOnce(new Error("private"));
        await expect(listAIAssistants()).rejects.toThrow("AI operation failed (HOST_UNAVAILABLE).");
        request.mockResolvedValueOnce({ ok: false, code: "ASSISTANT_STALE", message: "private" });
        await expect(startAIOperation(inspect)).rejects.toThrow("AI operation failed (ASSISTANT_STALE).");
        const op = await startAIOperation(inspect);
        request.mockResolvedValueOnce({ ...op, ok: true, revision: 1, phase: "failed", code: "MCP_UNAVAILABLE", snapshots: 0, details: "private" });
        const result = await op.status();
        expect(result).toMatchObject({ phase: "failed", code: "MCP_UNAVAILABLE" });
        expect(JSON.stringify(result)).not.toContain("private");
    });

    test("cancellation is retryable after a bad ack and idempotent after receipt", async () => {
        const request = setup();
        const op = await startAIOperation(inspect);
        request.mockResolvedValueOnce({ ok: true, operationId: "other" });
        await expect(op.cancel()).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
        await Promise.all([op.cancel(), op.cancel()]);
        expect(request.mock.calls.map(([m]) => m.action)).toEqual(["start", "cancel", "cancel"]);
        request.mockResolvedValueOnce({ ok: true, ...op, phase: "cancelled", revision: 1, snapshots: 0 });
        expect(await op.status()).toMatchObject({ phase: "cancelled" });
    });

    test("revocation while reading blocks the reply but leaves cancellation possible", async () => {
        const request = setup();
        const op = await startAIOperation(inspect);
        request.mockResolvedValueOnce({ ok: true, ...op, phase: "completed", snapshots: 1, revision: 1, text: "private" });
        const pending = op.status();
        PluginRegistry.configureCapabilities({ granted: [] });
        await expect(pending).rejects.toMatchObject({ code: "ACCESS_DENIED" });
        await op.cancel();
    });

    test("an unanswered start aborts, sends one cancellation and never repeats the prompt", async () => {
        vi.useFakeTimers();
        const request = setup().mockImplementationOnce(() => new Promise(() => {}));
        const pending = expect(startAIOperation(inspect)).rejects.toMatchObject({ code: "TIMEOUT" });
        await vi.advanceTimersByTimeAsync(5000);
        await pending;
        expect(request.mock.calls[0][1].aborted).toBe(true);
        expect(request.mock.calls.map(([r]) => r.action)).toEqual(["start", "cancel"]);
        expect(vi.getTimerCount()).toBe(0);
    });

    test("new workers cannot use an earlier handle or consume its in-flight response", async () => {
        const request = setup();
        const op = await startAIOperation(inspect);
        request.mockImplementationOnce(() => new Promise(() => {}));
        const pending = op.status();
        const replacement = setup();
        await expect(pending).rejects.toMatchObject({ code: "HOST_UNAVAILABLE" });
        await expect(op.status()).rejects.toMatchObject({ code: "HOST_UNAVAILABLE" });
        await expect(op.cancel()).rejects.toMatchObject({ code: "HOST_UNAVAILABLE" });
        expect(replacement).not.toHaveBeenCalled();
    });
});

test("a completed reply from a replaced worker is discarded before delivery", async () => {
    setup();
    const pending = listAIAssistants();
    setup();
    await expect(pending).rejects.toMatchObject({ code: "HOST_UNAVAILABLE" });
});

test("an unavailable host during cleanup preserves the original start failure", async () => {
    const request = setup().mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("private"));
    await expect(startAIOperation(inspect)).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
    expect(request.mock.calls.map(([r]) => r.action)).toEqual(["start", "cancel"]);
});

test("shutdown invalidates handles and interrupts pending control requests", async () => {
    const request = setup();
    const op = await startAIOperation(inspect);
    request.mockImplementationOnce(() => new Promise(() => {}));
    const pending = expect(op.status()).rejects.toMatchObject({ code: "HOST_UNAVAILABLE" });
    await PluginRegistry.shutdown();
    await pending;
    await expect(listAIAssistants()).rejects.toMatchObject({ code: "HOST_UNSUPPORTED" });
});
