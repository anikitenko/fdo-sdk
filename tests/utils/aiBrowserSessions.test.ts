import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
    PluginRegistry, createAICapabilityBundle, describeCapability, runCapabilityPreflight, validatePluginInitPayload,
    launchAIBrowserSession, listAIBrowserEngines, startAIOperation,
    type AIHostRequest, type AIBrowserLaunchOptions,
} from "../../src";
import { resetCapabilityStateForTests } from "../../src/utils/capabilities";

const options = { assistantId: "assistant-1", engine: "firefox" } as const;
const selection = { assistantId: options.assistantId, access: "inspect" };
const grants = createAICapabilityBundle(["browser.launch"]);
const ready = { phase: "ready", revision: 2, origin: "https://example.test" };

function setup() {
    let session: object;
    let operation: object;
    const request = vi.fn(async (input: AIHostRequest): Promise<unknown> => {
        switch (input.action) {
            case "browser.list": return { ok: true, ...selection, engines: [
                { engine: "webkit", status: "not-installed", path: "private" },
                { engine: "firefox", status: "available" },
            ] };
            case "browser.launch": {
                const { action, ...identity } = input;
                session = identity;
                return { ok: true, ...identity };
            }
            case "browser.status": return { ok: true, ...session, ...ready, url: "private" };
            case "browser.start": {
                const { action, prompt, ...identity } = input;
                operation = identity;
                return { ok: true, ...identity };
            }
            case "status": return { ok: true, ...operation, revision: 1, snapshots: 1, phase: "completed", text: "draft" };
            case "cancel": return { ok: true, operationId: input.operationId };
            case "browser.disconnect": return { ok: true, browserSessionId: input.browserSessionId };
            default: throw new Error("Unexpected fallback");
        }
    });
    PluginRegistry.configureAIOperations({ requestV1: request });
    return request;
}

beforeEach(() => PluginRegistry.configureCapabilities({ granted: grants }));
afterEach(() => {
    PluginRegistry.configureAIOperations(null);
    resetCapabilityStateForTests();
    vi.useRealTimers();
});

describe("isolated browser grants and availability", () => {
    test("launch requires inspection and never implies interaction", async () => {
        expect(grants).toEqual(["system.ai", "system.ai.browser.inspect", "system.ai.browser.launch", "system.ai.request"]);
        expect(validatePluginInitPayload({ capabilities: grants }).capabilities).toEqual(grants);
        expect(describeCapability("system.ai.browser.launch").category).toBe("ai");
        expect(runCapabilityPreflight({ declared: ["system.ai.browser.launch"], granted: [] })
            .missing[0].missingPrerequisites).toEqual(["system.ai", "system.ai.browser.inspect", "system.ai.request"]);
        const request = setup();
        await expect(launchAIBrowserSession({ ...options, access: "interact" })).rejects.toMatchObject({ code: "ACCESS_DENIED" });
        PluginRegistry.configureCapabilities({ granted: createAICapabilityBundle(["browser.interact"]) });
        await expect(launchAIBrowserSession(options)).rejects.toMatchObject({ code: "ACCESS_DENIED" });
        await expect(listAIBrowserEngines(options.assistantId)).rejects.toMatchObject({ code: "ACCESS_DENIED" });
        expect(request).not.toHaveBeenCalled();
    });

    test("discovery probes both engines without exposing paths or launching", async () => {
        const request = setup();
        expect(await listAIBrowserEngines(options.assistantId)).toEqual([
            { engine: "firefox", status: "available" }, { engine: "webkit", status: "not-installed" },
        ]);
        expect(request.mock.calls.map(([r]) => r)).toEqual([{ action: "browser.list", ...selection }]);
        const item = { engine: "webkit", status: "available" };
        for (const fields of [{ engines: [item, item] }, { engines: [null, item] }, { engines: [item] },
            { engines: null }, { assistantId: "other" }, { access: "interact" },
            { engines: [item, { engine: "firefox", status: "arbitrary" }] }]) {
            request.mockResolvedValueOnce({ ok: true, ...selection, ...fields });
            await expect(listAIBrowserEngines(options.assistantId)).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
        }
    });

    test.each([null, {}, { ...options, engine: "safari" }, { ...options, access: "text" },
        { ...options, approved: true }, { ...options, url: "https://example.test" }, { ...options, profile: "Default" },
        { ...options, executablePath: "/bin/tool" }, { ...options, token: "secret" },
    ])("rejects invalid launch options before dispatch %#", async value => {
        const request = setup();
        await expect(launchAIBrowserSession(value as AIBrowserLaunchOptions)).rejects.toMatchObject({ code: "INVALID_REQUEST" });
        expect(request).not.toHaveBeenCalled();
    });
});

describe("isolated session lifecycle", () => {
    test.each(["firefox", "webkit"] as const)("binds %s to one assistant and session", async engine => {
        const request = setup();
        const session = await launchAIBrowserSession({ ...options, engine });
        const browserSessionId = session.browserSessionId;
        const identity = { ...selection, engine, browserSessionId };
        expect(request.mock.calls[0][0]).toEqual({ action: "browser.launch", ...identity });
        await expect(session.start("Analyze")).rejects.toMatchObject({ code: "BROWSER_NOT_READY" });
        for (const [revision, phase] of ["awaiting-approval", "launching"].entries()) {
            request.mockResolvedValueOnce({ ok: true, ...identity, phase, revision });
            expect((await session.status()).phase).toBe(phase);
        }
        const result = await session.status();
        expect(result).toEqual({ ...identity, ...ready });
        expect(await session.status()).toBe(result);
        await expect(session.start(" ")).rejects.toMatchObject({ code: "INVALID_REQUEST" });
        const op = await session.start("Analyze");
        expect(op.browserSessionId).toBe(browserSessionId);
        expect(await op.status()).toMatchObject({ browserSessionId, phase: "completed", text: "draft" });
        const second = await session.start("Refine");
        expect(second.operationId).not.toBe(op.operationId);
        await second.cancel();
        expect((await session.status()).phase).toBe("ready");
        await Promise.all([session.disconnect(), session.disconnect()]);
        expect(request.mock.calls.filter(([r]) => r.action === "browser.disconnect")).toHaveLength(1);
        await expect(session.start("Again")).rejects.toMatchObject({ code: "BROWSER_CLOSED" });
        await expect(op.status()).rejects.toMatchObject({ code: "BROWSER_CLOSED" });
    });

    test("interaction is explicit and lost grants still allow cleanup", async () => {
        const request = setup();
        PluginRegistry.configureCapabilities({ granted: createAICapabilityBundle(["browser.launch", "browser.interact"]) });
        const session = await launchAIBrowserSession({ ...options, access: "interact" });
        await session.status();
        const op = await session.start("Propose a click");
        expect(op.access).toBe("interact");
        PluginRegistry.configureCapabilities({ granted: createAICapabilityBundle(["browser.interact"]) });
        await expect(op.status()).rejects.toMatchObject({ code: "ACCESS_DENIED" });
        await op.cancel();
        await session.disconnect();
        expect(request.mock.calls.slice(-2).map(([r]) => r.action)).toEqual(["browser.disconnect", "cancel"]);
        PluginRegistry.configureCapabilities({ granted: createAICapabilityBundle(["browser.launch", "browser.interact"]) });
        await expect(session.start("Retry")).rejects.toMatchObject({ code: "BROWSER_CLOSED" });
    });

    test("host replacement invalidates old handles without addressing the new host", async () => {
        setup();
        const session = await launchAIBrowserSession(options);
        await session.status();
        const next = setup();
        await expect(session.start("Analyze")).rejects.toMatchObject({ code: "HOST_UNAVAILABLE" });
        await expect(session.status()).rejects.toMatchObject({ code: "HOST_UNAVAILABLE" });
        expect(next).not.toHaveBeenCalled();
    });

    test("disconnect cancels pending approval and retries a bad receipt", async () => {
        const request = setup();
        const session = await launchAIBrowserSession(options);
        request.mockResolvedValueOnce({ ok: true, browserSessionId: "other" });
        await expect(session.disconnect()).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
        await session.disconnect();
        expect(request.mock.calls[1][0]).toEqual(request.mock.calls[2][0]);
        await expect(session.status()).rejects.toMatchObject({ code: "BROWSER_CLOSED" });
    });

    test("a lost launch receipt triggers cleanup without replaying launch", async () => {
        vi.useFakeTimers();
        const request = setup().mockImplementationOnce(() => new Promise(() => {}));
        const failure = expect(launchAIBrowserSession(options)).rejects.toMatchObject({ code: "TIMEOUT" });
        await vi.advanceTimersByTimeAsync(5000);
        await failure;
        expect(request.mock.calls.map(([r]) => r.action)).toEqual(["browser.launch", "browser.disconnect"]);
        const launch = request.mock.calls[0][0];
        if (launch.action !== "browser.launch") throw new Error("Expected launch");
        expect(request.mock.calls[1][0]).toEqual({ action: "browser.disconnect", browserSessionId: launch.browserSessionId });
    });

    test("a cleanup error never masks an unavailable engine or leaks diagnostics", async () => {
        setup().mockResolvedValueOnce({ ok: false, code: "BROWSER_UNAVAILABLE" })
            .mockRejectedValueOnce(new Error("private path"));
        await expect(launchAIBrowserSession(options)).rejects.toThrow("AI operation failed (BROWSER_UNAVAILABLE).");
    });

    test("a different launch engine is rejected and the original id is disconnected", async () => {
        const request = setup().mockImplementationOnce(async input => ({ ok: true, ...input, engine: "webkit" }));
        await expect(launchAIBrowserSession(options)).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
        expect(request.mock.calls[1][0].action).toBe("browser.disconnect");
    });

    test.each(["failed", "closed"])("terminal %s does not fall back to a tab", async phase => {
        const request = setup();
        const session = await launchAIBrowserSession(options);
        request.mockResolvedValueOnce({ ok: true, ...session, revision: 1, phase, code: "APPROVAL_DENIED", message: "secret" });
        const result = await session.status();
        expect(result.phase).toBe(phase);
        if (phase === "failed") expect(result).toMatchObject({ code: "APPROVAL_DENIED" });
        expect(result).not.toHaveProperty("message");
        expect(await session.status()).toBe(result);
        await expect(session.start("Analyze")).rejects.toMatchObject({ code: "BROWSER_CLOSED" });
        expect(request).toHaveBeenCalledTimes(2);
    });
});

describe("session integrity", () => {
    test.each([
        { revision: -1 }, { phase: "unknown" }, { origin: "file:///tmp" }, { origin: "bad url" }, { origin: null },
        { origin: "https://user@example.test" }, { origin: "https://example.test/path?token=private" },
        { browserSessionId: "other" }, { engine: "webkit" }, { access: "interact" }, { assistantId: "other" },
        { phase: "closed", revision: 2 }, { phase: "awaiting-approval", revision: 3 }, { phase: "launching", revision: 3 },
    ])("disconnect on malformed or inconsistent status %#", async fields => {
        const request = setup();
        const session = await launchAIBrowserSession(options);
        await session.status();
        request.mockResolvedValueOnce({ ok: true, ...session, ...ready, ...fields });
        await expect(session.status()).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
        expect(request.mock.calls.at(-1)?.[0].action).toBe("browser.disconnect");
    });

    test("older revisions are discarded and changed origins close the session", async () => {
        const request = setup();
        const session = await launchAIBrowserSession(options);
        await session.status();
        request.mockResolvedValueOnce({ ok: true, ...session, phase: "launching", revision: 1 });
        await expect(session.status()).rejects.toMatchObject({ code: "STALE_STATUS" });
        request.mockResolvedValueOnce({ ok: true, ...session, ...ready, origin: "https://other.test", revision: 3 });
        await expect(session.status()).rejects.toMatchObject({ code: "ORIGIN_CHANGED" });
        await expect(session.start("Test")).rejects.toMatchObject({ code: "BROWSER_CLOSED" });
    });

    test("a session id cannot be injected through the legacy API or lost on start and delivery", async () => {
        const request = setup();
        const session = await launchAIBrowserSession(options);
        await session.status();
        const input = { ...selection, access: "inspect" as const, prompt: "Test", browserSessionId: session.browserSessionId };
        await expect(startAIOperation(input)).rejects.toMatchObject({ code: "INVALID_REQUEST" });
        request.mockImplementationOnce(async input => ({ ok: true, ...input, browserSessionId: undefined }));
        await expect(session.start("Test")).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
        expect(request.mock.calls.at(-1)?.[0].action).toBe("cancel");
        const op = await session.start("Test");
        for (const fields of [{ browserSessionId: "other" }, { phase: "awaiting-tab" }]) {
            request.mockResolvedValueOnce({ ok: true, ...op, revision: 0, phase: "completed", snapshots: 1, text: "private", ...fields });
            await expect(op.status()).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
        }
        request.mockResolvedValueOnce({ ok: true, ...op, revision: 0, phase: "completed", snapshots: 0, text: "private" });
        await expect(op.status()).rejects.toMatchObject({ code: "INSPECTION_FAILED" });
    });

    test("revocation during launch withholds the handle and requests cleanup", async () => {
        const request = setup().mockImplementationOnce(async input => {
            PluginRegistry.configureCapabilities({ granted: [] });
            return { ok: true, ...input };
        });
        await expect(launchAIBrowserSession(options)).rejects.toMatchObject({ code: "ACCESS_DENIED" });
        expect(request.mock.calls.at(-1)?.[0].action).toBe("browser.disconnect");
    });

    test("disconnect prevents late delivery of an in-flight result", async () => {
        setup();
        const session = await launchAIBrowserSession(options);
        await session.status();
        const op = await session.start("Generate");
        const pending = op.status();
        await session.disconnect();
        await expect(pending).rejects.toMatchObject({ code: "BROWSER_CLOSED" });
    });

    test("a late ready status cannot reopen a failed session", async () => {
        const request = setup();
        const session = await launchAIBrowserSession(options);
        request.mockResolvedValueOnce({ ok: true, ...session, revision: 1, phase: "failed", code: "NAVIGATION_FAILED" });
        const [first, second] = await Promise.all([session.status(), session.status()]);
        expect(first).toMatchObject({ phase: "failed", code: "NAVIGATION_FAILED" });
        expect(second).toBe(first);
    });
});
