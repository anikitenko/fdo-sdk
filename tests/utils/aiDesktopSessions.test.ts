import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
    createAICapabilityBundle, describeCapability, listAIDesktopChoices, openAIDesktopSession,
    PluginRegistry, runCapabilityPreflight, validatePluginInitPayload,
    type AIDesktopOptions, type AIHostRequest, type AIHostResponse,
} from "../../src";
import { resetCapabilityStateForTests } from "../../src/utils/capabilities";

const grants = createAICapabilityBundle(["desktop"]);
const options = { assistantId: "a", serverId: "s", target: "Terminal" };
const choice = { assistantId: "a", serverId: "s", assistant: "Codex", server: "Mac", model: "model", tools: ["Snapshot"] };
const progress = { steps: [{ label: "Waiting for approval", at: 10 }], actions: 0, snapshots: 0 };

function setup() {
    const request = vi.fn(async (input: AIHostRequest): Promise<AIHostResponse> => {
        if (input.action === "desktop.list") return { ok: true, choices: [choice] };
        if (!("desktopSessionId" in input)) throw Error("unexpected operation");
        const reply = { ok: true, desktopSessionId: input.desktopSessionId } as const;
        if (input.action === "desktop.send") return { ...reply, ...progress, phase: "awaiting-approval" };
        if (input.action === "desktop.status") return { ...reply, ...progress, phase: "completed", answer: "done", endedAt: 25 };
        return reply;
    });
    PluginRegistry.configureAIOperations({ requestV1: request });
    return request;
}
beforeEach(() => PluginRegistry.configureCapabilities({ granted: grants }));
afterEach(() => {
    PluginRegistry.configureAIOperations(null);
    resetCapabilityStateForTests();
});

test("desktop has independent grants, validation and preflight", async () => {
    expect(grants).toEqual(["system.ai", "system.ai.assistants.list", "system.ai.desktop", "system.ai.request"]);
    expect(validatePluginInitPayload({ capabilities: grants }).capabilities).toEqual(grants);
    expect(describeCapability("system.ai.desktop").category).toBe("ai");
    expect(runCapabilityPreflight({ declared: ["system.ai.desktop"], granted: [] }).missing[0].missingPrerequisites)
        .toEqual(["system.ai", "system.ai.assistants.list", "system.ai.request"]);
    const request = setup();
    for (const missing of grants) {
        PluginRegistry.configureCapabilities({ granted: grants.filter(value => value !== missing) });
        await expect(openAIDesktopSession(options)).rejects.toMatchObject({ code: "ACCESS_DENIED" });
    }
    PluginRegistry.configureCapabilities({ granted: createAICapabilityBundle(["browser.interact", "assistants.list"]) });
    await expect(listAIDesktopChoices()).rejects.toMatchObject({ code: "ACCESS_DENIED" });
    expect(request).not.toHaveBeenCalled();
});

test("list projects public fields and rejects ambiguous identities", async () => {
    const request = setup();
    const extra = { ...choice, environment: "secret" };
    request.mockResolvedValueOnce({ ok: true, choices: [extra] });
    expect(await listAIDesktopChoices()).toEqual([choice]);
    for (const choices of [[choice, choice], [{ ...choice, tools: [""] }], [{ ...choice, serverId: "bad/id" }]]) {
        request.mockResolvedValueOnce({ ok: true, choices });
        await expect(listAIDesktopChoices()).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
    }
});

test("turns preserve identity and progress, never carry over screenshot consent", async () => {
    const request = setup();
    const one = await openAIDesktopSession(options);
    const two = await openAIDesktopSession({ ...options, target: "Microsoft Excel" });
    expect(one.desktopSessionId).not.toBe(two.desktopSessionId);
    const desktopSessionId = one.desktopSessionId;
    expect(await one.send("open", true)).toEqual({ ...progress, phase: "awaiting-approval" });
    expect(await one.status()).toEqual({ ...progress, phase: "completed", endedAt: 25, answer: "done" });
    await one.send("next");
    expect(request.mock.calls[request.mock.calls.length - 1]?.[0]).toEqual({ action: "desktop.send", desktopSessionId, prompt: "next", vision: false });
    await one.cancel();
    expect(request.mock.calls[request.mock.calls.length - 1]?.[0]).toEqual({ action: "desktop.cancel", desktopSessionId });
    await Promise.all([one.close(), one.close()]);
    expect(request.mock.calls.filter(([r]) => r.action === "desktop.close")).toHaveLength(1);
    await expect(one.status()).rejects.toMatchObject({ code: "SESSION_CLOSED" });
    await expect(two.status()).resolves.toMatchObject({ phase: "completed" });
    await two.close();
});

test("bad input cannot choose executable, authorise actions or replay a send", async () => {
    const request = setup();
    for (const value of [null, {}, { ...options, target: " bad" }, { ...options, target: "/bin/sh" },
        { ...options, approved: true }, { ...options, command: "private" }]) {
        await expect(openAIDesktopSession(value as AIDesktopOptions)).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    }
    expect(request).not.toHaveBeenCalled();
    const session = await openAIDesktopSession(options);
    for (const prompt of ["", "  ", "a".repeat(1201), "x\x00y"]) {
        await expect(session.send(prompt)).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    }
    request.mockRejectedValueOnce(Error("lost reply"));
    await expect(session.send("go")).rejects.toMatchObject({ code: "HOST_UNAVAILABLE" });
    expect(request.mock.calls.filter(([r]) => r.action === "desktop.send")).toHaveLength(1);
});

test("validates replies, sanitizes progress and preserves failed turn status", async () => {
    const request = setup();
    const session = await openAIDesktopSession(options);
    const base = { ok: true, desktopSessionId: session.desktopSessionId, ...progress } as const;
    for (const fields of [{ desktopSessionId: "other" }, { phase: "unknown" }, { actions: -1 }, { steps: [{}] },
        { phase: "completed", answer: "" }, { phase: "failed" }]) {
        request.mockResolvedValueOnce({ ...base, phase: "generating", ...fields } as AIHostResponse);
        await expect(session.status()).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
    }
    const step = { ...progress.steps[0], args: "private" };
    request.mockResolvedValueOnce({ ...base, steps: [step], phase: "failed", code: "TARGET_CHANGED", endedAt: 25 });
    expect(await session.status()).toEqual({ ...progress, phase: "failed", code: "TARGET_CHANGED", endedAt: 25 });
    request.mockResolvedValueOnce({ ok: false, code: "SESSION_LIMIT" });
    await expect(session.send("request")).rejects.toMatchObject({ code: "SESSION_LIMIT" });
});

test("lost open receipts trigger cleanup and revoked grants prevent further requests", async () => {
    const request = setup();
    request.mockResolvedValueOnce({ ok: true, desktopSessionId: "wrong" });
    await expect(openAIDesktopSession(options)).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
    expect(request.mock.calls[1][0]).toMatchObject({ action: "desktop.close" });
    const session = await openAIDesktopSession(options);
    PluginRegistry.configureCapabilities({ granted: [] });
    await expect(session.send("go")).rejects.toMatchObject({ code: "ACCESS_DENIED" });
    expect(request.mock.calls[request.mock.calls.length - 1]?.[0]).toEqual({ action: "desktop.close", desktopSessionId: session.desktopSessionId });
});
