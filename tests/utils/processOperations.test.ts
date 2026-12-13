import {
    PluginRegistry,
    requestScopedProcessOperationStart as start,
    requestScopedProcessOperationStop as stop,
    cancelScopedProcessOperation as cancel,
    getScopedProcessOperationStatus as status,
    listScopedProcessOperations as list,
    runCapabilityPreflight,
    validatePluginInitPayload,
    type ScopedProcessPlan,
    type ScopedProcessOperationRequest,
} from "../../src";
import { resetCapabilityStateForTests } from "../../src/utils/capabilities";

const grants = [
    "system.process.exec",
    "system.process.start",
    "system.process.start.elevated",
    "system.process.session.elevated",
    "system.process.scope.tunnel",
    "system.process.scope.routes",
] as const;
const primary = { scopeId: "tunnel", command: "/bin/tunnel", elevated: true };
const route = { scopeId: "routes", command: "/bin/route", elevated: true, timeoutMs: 3000 };
const plan: ScopedProcessPlan = {
    primary,
    readyWhen: "Connection Established",
    elevationMessage: "Configure network",
    reuseElevation: true,
    setup: [{ ...route, args: ["add"] }],
    cleanup: [{ ...route, args: ["delete"], ifSetupSucceeded: 0, ignoreNonzeroExit: true }],
};
const snapshot = { operationId: "id", revision: 1, phase: "authorizing", elapsedMs: 20000 };

function install(handler: (request: ScopedProcessOperationRequest, id: string) => unknown) {
    const request = vi.fn();
    const requestOperationV1 = vi.fn(async (message: ScopedProcessOperationRequest, correlationId: string) =>
        handler(message, correlationId),
    );
    PluginRegistry.configureScopedProcesses({ request, requestOperationV1 });
    return { request, requestOperationV1 };
}
beforeEach(() => PluginRegistry.configureCapabilities({ granted: [...grants] }));
afterEach(() => {
    PluginRegistry.configureScopedProcesses(null);
    resetCapabilityStateForTests();
    vi.useRealTimers();
});

test("old hosts cannot silently fall back to individual commands", async () => {
    const request = vi.fn();
    PluginRegistry.configureScopedProcesses({ request });
    expect(await start(plan)).toMatchObject({ ok: false, code: "HOST_UNSUPPORTED" });
    expect(request).not.toHaveBeenCalled();
});

test("preflight describes all elevated session prerequisites", () => {
    validatePluginInitPayload({ capabilities: [...grants] });
    const report = runCapabilityPreflight({ declared: ["system.process.session.elevated"], granted: [] });
    expect(report.missing[0].requiredCapabilities.sort()).toEqual(grants.slice(0, 4).sort());
});

test.each(grants)("checks %s before submitting a plan", async (missing) => {
    const { requestOperationV1 } = install(() => ({}));
    PluginRegistry.configureCapabilities({ granted: grants.filter((item) => item !== missing) });
    expect(await start(plan)).toMatchObject({ ok: false, code: "CAPABILITY_DENIED" });
    expect(requestOperationV1).not.toHaveBeenCalled();
});

test("cleanup scopes are checked even if not used for setup", async () => {
    install(() => ({}));
    expect(await start({ primary, cleanup: [{ ...route, scopeId: "other" }] })).toMatchObject({
        code: "CAPABILITY_DENIED",
    });
});

test("reuse is optional and never inferred from elevated start", async () => {
    PluginRegistry.configureCapabilities({
        granted: grants.filter((item) => item !== "system.process.session.elevated"),
    });
    const host = install((_, correlationId) => ({ ok: true, correlationId, result: { operationId: correlationId } }));
    expect(await start({ primary })).toMatchObject({ ok: true });
    expect(host.requestOperationV1.mock.calls[0][0]).toEqual({
        action: "start",
        operationId: expect.any(String),
        plan: { primary },
    });
});

test.each([
    { password: "never" },
    { reuseElevation: "yes" },
    { elevationMessage: "x\ny" },
    { primary: { ...primary, command: "relative" } },
    { primary: { ...primary, args: ["x\0"] } },
    { primary: { ...primary, args: new Array(1) } },
    { primary: { ...primary, timeoutMs: 1.5 } },
    { setup: Array(17).fill(route) },
    { setup: [{ ...route, ignoreNonzeroExit: true }] },
    { cleanup: [{ ...route, ifSetupSucceeded: 1 }] },
    { primary: { ...primary, elevated: false }, setup: [], cleanup: [] },
    { readyWhen: "" },
])("rejects invalid plans before host dispatch %#", async (change) => {
    const host = install(() => ({}));
    expect(await start({ ...plan, ...change } as ScopedProcessPlan)).toMatchObject({ code: "INVALID_REQUEST" });
    expect(host.requestOperationV1).not.toHaveBeenCalled();
});

test("returns before approval, snapshots arguments, and keeps output separate from operation completion", async () => {
    const host = install((_, correlationId) => ({
        ok: true,
        correlationId,
        result: { operationId: correlationId, sessionId: "s" },
    }));
    host.request
        .mockResolvedValueOnce({
            event: {
                type: "terminal",
                sessionId: "s",
                result: { sessionId: "s", reason: "exited", signal: null, exitCode: 0 },
            },
        })
        .mockResolvedValue({});
    const args = ["one"];
    const pending = start({ ...plan, primary: { ...primary, args }, output: true });
    args.push("changed");
    const ack = await pending;
    if (!ack.ok || !ack.result?.session) throw new Error("missing receipt");
    expect(ack.result.operationId).toBe(ack.correlationId);
    expect(host.requestOperationV1.mock.calls[0][0]).toMatchObject({ plan: { primary: { args: ["one"] } } });
    expect(await ack.result.session.exited).toMatchObject({ exitCode: 0 });
    expect(host.request).toHaveBeenCalledWith("process.ack", { sessionId: "s" });
});

test("status, cancel and repeated stop remain available to the host owner after revocation", async () => {
    const host = install((message, correlationId) => ({
        ok: true,
        correlationId,
        result: message.action === "list" ? [snapshot] : snapshot,
    }));
    PluginRegistry.configureCapabilities({ granted: [] });
    expect(await status("id")).toMatchObject({ result: snapshot });
    expect(await list()).toMatchObject({ result: [snapshot] });
    expect(await cancel("id")).toMatchObject({ result: snapshot });
    for (const reply of await Promise.all([stop("id"), stop("id")])) expect(reply).toMatchObject({ result: snapshot });
    expect(host.requestOperationV1.mock.calls.map(([r]) => r.action)).toEqual(["status", "list", "cancel", "stop"]);
    expect(new Set(host.requestOperationV1.mock.calls.map(([, id]) => id)).size).toBe(4);
});

test("only allowlisted diagnostic fields cross the boundary", async () => {
    const failure = { stage: "setup", code: "CWD_OUTSIDE_ALLOWED_ROOTS", stepIndex: 0 };
    const cleanup = { stage: "cleanup", code: "ACCESS_DENIED", stepIndex: 1 };
    const result = { ...snapshot, phase: "failed", exitCode: 1, signal: null };
    install((_, correlationId) => ({
        ok: true,
        correlationId,
        result: {
            ...result,
            args: ["private"],
            failure: { ...failure, details: "private" },
            cleanupFailures: [{ ...cleanup, stderr: "private" }],
        },
    }));
    const reply = await status("id");
    expect(reply.ok && reply.result).toEqual({ ...result, failure, cleanupFailures: [cleanup] });
});

test.each([
    { operationId: "other" },
    { revision: -1 },
    { phase: "failed" },
    { signal: "private" },
    { cleanupFailures: new Array(1) },
    { cleanupFailures: [{ stage: "cleanup", code: 123 }] },
    { elapsedMs: NaN },
    { stepIndex: 17 },
])("rejects malformed status %#", async (change) => {
    install((_, correlationId) => ({ ok: true, correlationId, result: { ...snapshot, ...change } }));
    expect(await status("id")).toMatchObject({ ok: false, code: "INVALID_REQUEST" });
});

test("rejects stale endpoint replies, errors with private data, and conflicting IDs", async () => {
    install((_, correlationId) => ({ ok: true, correlationId, result: snapshot }));
    const pending = status("id");
    install(() => ({ ok: true, correlationId: "stale", result: snapshot }));
    expect(await pending).toMatchObject({ code: "UNAVAILABLE" });
    expect(await status("id")).toMatchObject({ code: "INVALID_REQUEST" });
    install((_, correlationId) => ({ ok: false, correlationId, code: "OPERATION_CONFLICT", error: "private" }));
    expect(await start(plan)).toMatchObject({ code: "OPERATION_CONFLICT" });
    expect(JSON.stringify(await start(plan))).not.toContain("private");
    install((_, correlationId) => ({ ok: true, correlationId, result: [snapshot, snapshot] }));
    expect(await list()).toMatchObject({ code: "INVALID_REQUEST" });
    expect(await stop("")).toMatchObject({ code: "INVALID_REQUEST" });
});

test("lost acknowledgement returns the reconciliation ID without retrying start", async () => {
    vi.useFakeTimers();
    const host = install(() => new Promise(() => {}));
    const pending = start(plan);
    await vi.advanceTimersByTimeAsync(5000);
    expect(await pending).toMatchObject({ code: "TIMEOUT", correlationId: host.requestOperationV1.mock.calls[0][1] });
    expect(host.requestOperationV1).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
});

test.each(["CWD_OUTSIDE_ALLOWED_ROOTS", "COMMAND_NOT_ALLOWLISTED", "REVOKED"])(
    "preserves host rejection %s without its sensitive details",
    async (code) => {
        install((_, correlationId) => ({ ok: false, correlationId, code, details: "private" }));
        const reply = await start(plan);
        expect(reply).toMatchObject({ ok: false, code });
        expect(JSON.stringify(reply)).not.toContain("private");
    },
);

test("reconciles a timed-out start after reconfiguration without launching twice", async () => {
    vi.useFakeTimers();
    const host = install(() => new Promise(() => {}));
    const pending = start(plan);
    await vi.advanceTimersByTimeAsync(5000);
    const operationId = (await pending).correlationId!;
    const running = { ...snapshot, operationId, phase: "running", revision: 4 };
    const replacement = install((request, correlationId) => ({
        ok: true,
        correlationId,
        result: request.action === "list" ? [running] : running,
    }));
    expect(await list()).toMatchObject({ ok: true, result: [running] });
    expect(await status(operationId)).toMatchObject({ ok: true, result: running });
    expect(host.requestOperationV1).toHaveBeenCalledTimes(1);
    expect(replacement.requestOperationV1.mock.calls.map(([r]) => r.action)).toEqual(["list", "status"]);
});
