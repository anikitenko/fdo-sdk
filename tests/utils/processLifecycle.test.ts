import { spawn } from "node:child_process";
import { ScopedProcessQueue } from "../../src/utils/scopedProcessQueue";
import {
    PluginRegistry,
    requestScopedProcessStart as legacyStart,
    requestScopedProcessStop as legacyStop,
    requestScopedProcessOperationStart as start,
    requestScopedProcessOperationStop as stop,
    cancelScopedProcessOperation as cancel,
    getScopedProcessOperationStatus as status,
    listScopedProcessOperations as list,
    type ScopedProcessOperationRequest,
    type ScopedProcessPlan,
} from "../../src";
import { resetCapabilityStateForTests } from "../../src/utils/capabilities";
import { disposeScopedProcesses } from "../../src/utils/scopedProcesses";

const primary = { command: "/opt/tools/server", scopeId: "service" };
const admin = { command: "/opt/tools/manage", scopeId: "resources", elevated: true };
const plan: ScopedProcessPlan = {
    primary,
    readyWhen: "Listening on",
    reuseElevation: true,
    timeouts: { approval: 90000, start: 5000, readiness: 30000, setup: 8000, stop: 4000, cleanup: 20000 },
    setup: [
        { ...admin, args: ["register"] },
        { ...admin, args: ["mount"] },
    ],
    cleanup: [
        { ...admin, args: ["unregister"], ifSetupSucceeded: 0, ignoreNonzeroExit: true },
        { ...admin, args: ["unmount"], ifSetupSucceeded: 1 },
        { ...admin, args: ["refresh"] },
    ],
};
const base = { operationId: "op", revision: 1, phase: "running", elapsedMs: 10 };
const safe = {
    ...base,
    phase: "stopped",
    terminationConfirmed: true,
    authorization: "released",
    orphaned: false,
    retrySafe: true,
};
const reason = "CWD_OUTSIDE_ALLOWED_ROOTS";
const denied = { ok: false, code: "SCOPE_VIOLATION", reason, error: "private", args: ["private"] };

type Request = ScopedProcessOperationRequest;
function install(handler: (message: Request, id: string) => unknown) {
    const requestOperationV1 = vi.fn(async (message: Request, id: string) => handler(message, id));
    PluginRegistry.configureScopedProcesses({ request: vi.fn(), requestOperationV1 });
    return requestOperationV1;
}
function serve(handler: (message: Request) => unknown) {
    return install(async (message, correlationId) => ({ ok: true, correlationId, result: await handler(message) }));
}

beforeEach(() =>
    PluginRegistry.configureCapabilities({
        granted: [
            "system.process.exec",
            "system.process.start",
            "system.process.start.elevated",
            "system.process.session.elevated",
            "system.process.scope.service",
            "system.process.scope.resources",
        ],
    }),
);
afterEach(() => {
    PluginRegistry.configureScopedProcesses(null);
    resetCapabilityStateForTests();
    vi.useRealTimers();
});

test.each([denied, { ...denied, reason: undefined, details: { scopeViolation: { reason, path: "private" } } }])(
    "keeps the scope reason across session and operation transports %#",
    async (rejection) => {
        PluginRegistry.configureScopedProcesses({
            request: async () => rejection,
            requestOperationV1: async (_, correlationId) => ({ ...rejection, correlationId }),
        });
        for (const reply of await Promise.all([
            legacyStart("service", { command: primary.command }),
            legacyStop("id"),
            start(plan),
        ])) {
            expect(reply).toMatchObject({ ok: false, code: "SCOPE_VIOLATION", reason });
            if (!reply.ok) expect(reply.error).toContain(reason);
            expect(JSON.stringify(reply)).not.toContain("private");
        }
    },
);

test("preserves known thrown reasons and strips arbitrary broker text", async () => {
    PluginRegistry.configureScopedProcesses({
        request: async () => {
            throw denied;
        },
    });
    expect(await legacyStart("service", { command: primary.command })).toMatchObject({ code: denied.code, reason });
    install((_, correlationId) => ({ ...denied, reason: "private", correlationId }));
    const reply = await start(plan);
    expect(reply).toMatchObject({ code: denied.code });
    expect(reply).not.toHaveProperty("reason");
    expect(JSON.stringify(reply)).not.toContain("private");
    install(() => {
        throw null;
    });
    expect(await start(plan)).toMatchObject({ code: "UNAVAILABLE" });
});

test.each([
    ["validation", "SCOPE_NOT_CONFIGURED"],
    ["validation", "COMMAND_NOT_ALLOWLISTED"],
    ["approval", "APPROVAL_EXPIRED"],
    ["approval", "APPROVAL_DENIED"],
    ["approval", "REVOKED"],
    ["approval", "APPROVAL_TIMEOUT"],
    ["start", "PROCESS_SPAWN_ENOENT"],
    ["start", "PROCESS_SPAWN_PERMISSION_DENIED"],
    ["start", "START_TIMEOUT"],
    ["readiness", "READINESS_TIMEOUT"],
    ["readiness", "OUTPUT_LOST"],
    ["setup", "SETUP_TIMEOUT"],
    ["runtime", "UNEXPECTED_EXIT"],
    ["runtime", "WORKER_LOST"],
    ["runtime", "HOST_SHUTDOWN"],
    ["stop", "STOP_TIMEOUT"],
    ["cleanup", "CLEANUP_TIMEOUT"],
    ["release", "RELEASE_FAILED"],
])("preserves %s failure %s from host status", async (stage, code) => {
    serve(() => ({ ...base, phase: "failed", failure: { stage, code } }));
    expect(await status("op")).toMatchObject({ ok: true, result: { failure: { stage, code } } });
});

test("a newer broker failure cannot hide a running job on reload", async () => {
    serve(() => [
        base,
        { ...safe, operationId: "other", phase: "failed", failure: { stage: "start", code: "private" } },
    ]);
    const reply = await list();
    expect(reply).toMatchObject({
        ok: true,
        result: [base, { operationId: "other", retrySafe: false, failure: { code: "UNKNOWN_FAILURE" } }],
    });
    expect(JSON.stringify(reply)).not.toContain("private");
});

test("records an original failure and subsequent shutdown failures independently", async () => {
    const failure = { stage: "setup", stepIndex: 1, code: "SCOPE_VIOLATION", reason, elapsedMs: 5 };
    const stopFailure = { stage: "stop", code: "STOP_TIMEOUT", elapsedMs: 4000 };
    const releaseFailure = { stage: "release", code: "RELEASE_FAILED", elapsedMs: 100 };
    const cleanup = { stage: "cleanup", stepIndex: 2, code: "NONZERO_EXIT", elapsedMs: 8, exitCode: 7 };
    const result = {
        ...base,
        phase: "failed",
        failure,
        stopFailure,
        releaseFailure,
        cleanupFailures: [cleanup],
        orphaned: true,
        terminationConfirmed: false,
        authorization: "release-failed",
        retrySafe: false,
    };
    serve(() => ({
        ...result,
        failure: { ...failure, error: "private" },
        stopFailure: { ...stopFailure, argv: ["private"] },
        cleanupFailures: [{ ...cleanup, stdout: "private" }],
        releaseFailure: { ...releaseFailure, token: "private" },
    }));
    expect(await status("op")).toMatchObject({ ok: true });
    const reply = await status("op");
    expect(reply.ok && reply.result).toEqual(result);
});

test("preserves ordered rollback evidence for a partially configured service", async () => {
    const steps = [
        { stage: "approval", outcome: "succeeded", elapsedMs: 18000 },
        { stage: "start", outcome: "succeeded", elapsedMs: 40 },
        { stage: "readiness", outcome: "succeeded", elapsedMs: 15 },
        { stage: "setup", stepIndex: 0, outcome: "succeeded", elapsedMs: 1, exitCode: 0 },
        { stage: "setup", stepIndex: 1, outcome: "failed", elapsedMs: 5, code: "NONZERO_EXIT", exitCode: 2 },
        { stage: "stop", outcome: "succeeded", elapsedMs: 10 },
        { stage: "cleanup", stepIndex: 0, outcome: "ignored", exitCode: 3, elapsedMs: 2 },
        { stage: "cleanup", stepIndex: 1, outcome: "skipped", elapsedMs: 0 },
        { stage: "cleanup", stepIndex: 2, outcome: "succeeded", elapsedMs: 5, exitCode: 0 },
        { stage: "release", outcome: "succeeded", elapsedMs: 15 },
    ];
    const result = {
        ...safe,
        phase: "failed",
        elapsedMs: 18100,
        failure: { stage: "setup", stepIndex: 1, code: "NONZERO_EXIT" },
        steps,
    };
    serve(() => ({ ...result, steps: steps.map((step) => ({ ...step, args: ["private"], stderr: "private" })) }));
    const reply = await status("op");
    expect(reply.ok && reply.result).toEqual(result);
});

test.each([
    { steps: [{ stage: "setup", outcome: "succeeded", elapsedMs: 10 }] },
    { steps: [{ stage: "cleanup", stepIndex: 0, outcome: "ignored", elapsedMs: 10, exitCode: 0 }] },
    { steps: [{ stage: "setup", stepIndex: 0, outcome: "ignored", elapsedMs: 1, exitCode: 1 }] },
    { steps: [{ stage: "stop", outcome: "failed", elapsedMs: 1 }] },
    { steps: [{ stage: "runtime", outcome: "succeeded", elapsedMs: 1, signal: "SIGTERM" }] },
    { steps: [{ stage: "release", outcome: "skipped", elapsedMs: 1, exitCode: 1 }] },
    { steps: Array(81).fill({}) },
    { authorization: "private" },
    { orphaned: true },
    { retrySafe: 1 },
    { signal: "SIGKILL", exitCode: 0 },
    { phase: "exited", terminationConfirmed: false },
    { cleanupFailures: [{ stage: "approval", code: "TIMEOUT" }] },
    { stopFailure: { stage: "start", code: "TIMEOUT" } },
    { authorization: undefined },
    { phase: "failed", failure: { stage: "runtime", code: "ORPHANED" } },
    { phase: "running" },
    { terminationConfirmed: undefined },
    { authorization: "active" },
    { orphaned: undefined },
    { stopFailure: { stage: "stop", code: "TIMEOUT" } },
    { releaseFailure: { stage: "release", code: "RELEASE_FAILED" } },
    { cleanupFailures: [{ stage: "cleanup", code: "TIMEOUT" }] },
    { steps: [{ stage: "stop", outcome: "failed", code: "TIMEOUT", elapsedMs: 20 }] },
])("rejects malformed evidence or unsafe restart claims %#", async (change) => {
    serve(() => ({ ...safe, ...change }));
    expect(await status("op")).toMatchObject({ code: "INVALID_REQUEST" });
});

test.each([
    { timeouts: { approval: 0 } },
    { timeouts: { readiness: 1.5 } },
    { timeouts: { start: 2147483648 } },
    { timeouts: { unknown: 1 } },
    { timeouts: { readiness: 100 }, readyWhen: undefined },
    { setup: undefined, cleanup: [{ ...admin, ifSetupSucceeded: 0 }] },
])("rejects invalid budgets and ownership references %#", async (change) => {
    const host = serve(() => null);
    expect(await start({ ...plan, ...change } as ScopedProcessPlan)).toMatchObject({ code: "INVALID_REQUEST" });
    expect(host).not.toHaveBeenCalled();
});

test("a foreground service survives delayed approval and accepts cancellation during authorization", async () => {
    vi.useFakeTimers();
    let phase = "authorizing",
        revision = 0,
        operationId = "";
    const host = serve((message) => {
        if (message.action === "start") {
            operationId = message.operationId;
            return { operationId };
        }
        if (message.action === "cancel") {
            phase = "cleanup";
            revision++;
        }
        const snapshot = { operationId, phase, revision, elapsedMs: 20000 };
        return message.action === "list" ? [snapshot] : snapshot;
    });
    expect(await start(plan)).toMatchObject({ ok: true });
    expect(host.mock.calls[0][0]).toMatchObject({ plan });
    await vi.advanceTimersByTimeAsync(20000);
    expect(await status(operationId)).toMatchObject({ result: { phase: "authorizing" } });
    const pending = cancel(operationId);
    const first = stop(operationId),
        second = stop(operationId);
    expect(first).toBe(second);
    for (const reply of await Promise.all([pending, first, second, status(operationId)])) {
        expect(reply).toMatchObject({ result: { phase: "cleanup" } });
    }
    expect(host.mock.calls.filter(([message]) => message.action === "stop")).toHaveLength(1);
    phase = "cancelled";
    revision++;
    expect(await stop(operationId)).toMatchObject({ result: { phase } });
    expect(await list()).toMatchObject({ result: [{ phase }] });
});

test("a short-lived tool needs no marker, elevation, or setup", async () => {
    const host = serve((message) => {
        if (message.action === "list") return [];
        if (message.action === "start") return { operationId: message.operationId };
        return {
            ...base,
            operationId: message.operationId,
            phase: "exited",
            exitCode: 0,
            authorization: "not-required",
            terminationConfirmed: true,
            orphaned: false,
            retrySafe: true,
        };
    });
    const receipt = await start({ primary: { ...primary, timeoutMs: 500 }, timeouts: { stop: 10 } });
    if (!receipt.ok) throw Error("Missing job receipt");
    expect(host.mock.calls[0][0]).not.toHaveProperty("plan.reuseElevation");
    expect(await status(receipt.result.operationId)).toMatchObject({ result: { exitCode: 0, retrySafe: true } });
});

test("older reads and lists cannot resurrect a terminated process or mutate cached state", async () => {
    let complete!: (value: unknown) => void;
    const done = { ...safe, revision: 5 };
    serve((message) => {
        if (message.action === "status")
            return new Promise((resolve) => {
                complete = resolve;
            });
        if (message.action === "list") return [{ ...base, revision: 5 }];
        if (message.action === "cancel") return { ...base, revision: 6 };
        return done;
    });
    const pending = status("op");
    const reply = await stop("op");
    if (!reply.ok) throw Error("Stop failed");
    reply.result.phase = "running";
    complete(base);
    expect(await pending).toMatchObject({ result: done });
    expect(await list()).toMatchObject({ result: [done] });
    expect(await cancel("op")).toMatchObject({ result: done });
    serve(() => base);
    expect(await status("op")).toMatchObject({ result: base });
});

test("limits retained state and rejects oversized lists", async () => {
    const batch = Array.from({ length: 64 }, (_, i) => ({ ...safe, operationId: "job-" + i }));
    serve((message) => (message.action === "list" ? batch : safe));
    expect(await status("op")).toMatchObject({ ok: true });
    expect(await list()).toMatchObject({ result: batch });
    batch.push(safe);
    expect(await list()).toMatchObject({ code: "INVALID_REQUEST" });
});

test("an old stop cannot clear a replacement worker's pending request", async () => {
    let finish!: (value: unknown) => void;
    serve(
        () =>
            new Promise((resolve) => {
                finish = resolve;
            }),
    );
    const old = stop("op");
    serve(() => safe);
    const current = stop("op");
    finish(base);
    expect(await old).toMatchObject({ code: "UNAVAILABLE" });
    expect(await current).toMatchObject({ result: safe });
});

test("rejects incomplete control envelopes, conflicting receipts, and new requests during shutdown", async () => {
    install((_, correlationId) => ({ correlationId }));
    expect(await status("op")).toMatchObject({ code: "INVALID_REQUEST" });
    serve(() => ({ operationId: "other" }));
    expect(await start(plan)).toMatchObject({ code: "INVALID_REQUEST" });
    serve((msg) => (msg.action === "start" ? { operationId: msg.operationId } : null));
    expect(await start({ ...plan, output: true })).toMatchObject({ code: "INVALID_REQUEST" });
    const shuttingDown = disposeScopedProcesses();
    expect(await status("op")).toMatchObject({ code: "UNAVAILABLE" });
    await shuttingDown;
});

test("the output queue ignores empty chunks", () => {
    const queue = new ScopedProcessQueue();
    queue.push({ type: "output", data: Buffer.alloc(0), stream: "stderr", sequence: 0, sessionId: "job" });
    expect(queue.shift()).toBeUndefined();
});

test.each([
    "ARGUMENT_NOT_ALLOWED",
    "ARGUMENT_PATH_OUTSIDE_ALLOWED_ROOTS",
    "ARGUMENT_PATH_REQUIRES_ABSOLUTE",
    "ENV_KEYS_NOT_ALLOWED",
    "TIMEOUT_EXCEEDS_SCOPE_CEILING",
    "COMMAND_NOT_ALLOWLISTED",
    "SCOPE_CHANGED",
])("keeps the exact %s reason without echoing the offending argument", async (reason) => {
    install((_, correlationId) => ({ ...denied, reason, correlationId }));
    const reply = await start(plan);
    expect(reply).toMatchObject({ code: "SCOPE_VIOLATION", reason });
    expect(JSON.stringify(reply)).not.toContain("private");
});

test("a nonprivileged command reports its actual streams and exit through the operation API", async () => {
    // Fixed local fixture only. The adapter never executes arbitrary plugin input.
    const sessionId = "compiler";
    const args = ["-e", "console.log('building'); console.error('compile failed'); process.exitCode = 7"];
    let terminal!: Promise<{ exitCode: number | null; signal: string | null }>;
    const packets: unknown[] = [];
    PluginRegistry.configureScopedProcesses({
        async requestOperationV1(message, correlationId) {
            if (message.action === "start") {
                const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"], timeout: 3000 });
                for (const stream of ["stdout", "stderr"] as const) {
                    let sequence = 0;
                    child[stream].on("data", (data: Buffer) =>
                        packets.push({
                            type: "output",
                            sessionId,
                            stream,
                            sequence: sequence++,
                            dataBase64: data.toString("base64"),
                        }),
                    );
                }
                terminal = new Promise((resolve, reject) => {
                    child.once("error", reject);
                    child.once("close", (exitCode, signal) => {
                        packets.push({
                            type: "terminal",
                            sessionId,
                            result: { sessionId, reason: "exited", exitCode, signal },
                        });
                        resolve({ exitCode, signal });
                    });
                });
                return { ok: true, correlationId, result: { operationId: message.operationId, sessionId } };
            }
            if (message.action !== "status") throw Error("Unexpected action");
            return {
                ok: true,
                correlationId,
                result: {
                    ...base,
                    operationId: message.operationId,
                    phase: "failed",
                    ...(await terminal),
                    terminationConfirmed: true,
                    authorization: "not-required",
                    failure: { stage: "runtime", code: "NONZERO_EXIT" },
                },
            };
        },
        async request(action) {
            if (action === "process.ack") return {};
            if (action !== "process.next") throw Error("Unexpected action");
            await terminal;
            return { event: packets.shift() };
        },
    });
    const reply = await start({ primary: { scopeId: "service", command: process.execPath, args }, output: true });
    if (!reply.ok || !reply.result.session) throw Error("Missing session");
    const { operationId, session } = reply.result;
    const output = { stdout: "", stderr: "" };
    for await (const event of session.events!) {
        if (event.type === "output") output[event.stream] += event.data;
    }
    expect(output).toEqual({ stdout: "building\n", stderr: "compile failed\n" });
    expect(await session.exited).toMatchObject({ exitCode: 7, signal: null });
    expect(await status(operationId)).toMatchObject({
        result: { phase: "failed", exitCode: 7, terminationConfirmed: true },
    });
});

test("a late stop acknowledgement cannot overwrite a newer cleanup or release decision", async () => {
    vi.useFakeTimers();
    let finish!: (value: unknown) => void;
    let snapshot = { ...base, phase: "cleanup" };
    const host = serve((message) =>
        message.action === "stop"
            ? new Promise((resolve) => {
                  finish = resolve;
              })
            : snapshot,
    );
    const pending = stop("op");
    expect(await status("op")).toMatchObject({ result: snapshot });
    await vi.advanceTimersByTimeAsync(5000);
    expect(await pending).toMatchObject({ ok: false, code: "TIMEOUT" });
    snapshot = { ...base, phase: "releasing", revision: 2 };
    expect(await status("op")).toMatchObject({ result: snapshot });
    finish(base);
    snapshot = { ...safe, revision: 3 };
    expect(await status("op")).toMatchObject({ result: snapshot });
    expect(host.mock.calls.filter(([request]) => request.action === "stop")).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
});

test("tracks a VPN operation through setup, an unexpected exit, cleanup, and release", async () => {
    const phases = [
        "accepted",
        "authorizing",
        "starting",
        "waiting-ready",
        "setup",
        "running",
        "stopping",
        "cleanup",
        "releasing",
        "failed",
    ];
    let revision = 0;
    const host = serve((message) => {
        if (message.action === "start") return { operationId: message.operationId };
        if (message.action === "list") return [];
        const phase = phases[revision];
        return {
            operationId: message.operationId,
            phase,
            revision,
            elapsedMs: revision * 100,
            ...(["setup", "cleanup"].includes(phase) ? { stepIndex: 0 } : {}),
            ...(revision >= 6
                ? {
                      failure: { stage: "runtime", code: "SIGNALLED", signal: "SIGTERM" },
                      signal: "SIGTERM",
                      exitCode: null,
                  }
                : {}),
            ...(phase === "failed"
                ? { authorization: "released", terminationConfirmed: true, orphaned: false, retrySafe: true }
                : {}),
        };
    });
    const receipt = await start({ ...plan, readyWhen: "Initialization Sequence Completed" });
    if (!receipt.ok) throw Error("Missing VPN receipt");
    for (const phase of phases) {
        const reply = await status(receipt.result.operationId);
        expect(reply).toMatchObject({ result: { phase, revision } });
        if (phase === "failed") expect(reply).toMatchObject({ result: { signal: "SIGTERM", retrySafe: true } });
        revision++;
    }
    expect(host.mock.calls.filter(([message]) => message.action === "start")).toHaveLength(1);
});

test("approval time advances without a phase change and cannot regress on a late poll", async () => {
    let elapsedMs = 3;
    serve(() => ({ ...base, phase: "authorizing", elapsedMs }));
    for (const [elapsed, expected] of [[3, 3], [15200, 15200], [400, 15200]]) {
        elapsedMs = elapsed;
        expect(await status("op")).toMatchObject({ result: { revision: 1, elapsedMs: expected } });
    }
});
