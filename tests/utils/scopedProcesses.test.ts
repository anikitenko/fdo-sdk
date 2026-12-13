import {
    PluginRegistry, requestScopedProcessStart, requestScopedProcessStop,
    ScopedProcessSession, ScopedProcessEvent, ScopedProcessOperation, ScopedProcessTerminal,
    runCapabilityPreflight,
    validatePluginInitPayload,
} from "../../src";
import { disposeScopedProcesses } from "../../src/utils/scopedProcesses";
import { resetCapabilityStateForTests } from "../../src/utils/capabilities";

const grants = ["system.process.start", "system.process.exec", "system.process.scope.demo"] as const;
const payload = { command: "/usr/bin/demo", cwd: "/tmp" };
const result: ScopedProcessTerminal = { sessionId: "session-1", reason: "exited", exitCode: 7, signal: null };
const output = (stream: "stdout" | "stderr", sequence: number, data: Buffer | string) => ({
    type: "output", sessionId: result.sessionId, stream, sequence,
    dataBase64: Buffer.from(data).toString("base64"),
});
function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(done => { resolve = done; });
    return { promise, resolve };
}
function transport() {
    const events: unknown[] = [];
    let waiting: ((value: unknown) => void) | undefined;
    const completed = deferred<unknown>();
    let terminal: ScopedProcessTerminal | undefined;
    const request = vi.fn(async (operation: ScopedProcessOperation) => {
        switch (operation) {
            case "process.start": return { ok: true, result: { sessionId: result.sessionId } };
            case "process.next":
                if (events.length) return { event: events.shift() };
                return new Promise(resolve => { waiting = resolve; });
            case "process.exited": return terminal ? { result: terminal } : completed.promise;
            case "process.stop": return completed.promise.then(() => ({ ok: true, result: terminal }));
            case "process.unsubscribe": waiting?.({ unsubscribed: true }); waiting = undefined; return {};
            case "process.ack": return {};
        }
    });
    const send = (event: unknown) => {
        if (waiting) { const done = waiting; waiting = undefined; done({ event }); }
        else events.push(event);
    };
    return {
        request, send,
        finish(value = result) {
            terminal = value;
            send({ type: "terminal", sessionId: value.sessionId, result: value });
            completed.resolve({ result: value });
        },
    };
}
async function start(host: ReturnType<typeof transport>, outputEnabled = true): Promise<ScopedProcessSession> {
    PluginRegistry.configureCapabilities({ granted: [...grants] });
    PluginRegistry.configureScopedProcesses({ request: host.request });
    const response = await requestScopedProcessStart("demo", payload, { output: outputEnabled });
    if (!response.ok || !response.result) throw new Error("Start failed");
    return response.result;
}
async function drain(session: ScopedProcessSession): Promise<ScopedProcessEvent[]> {
    const events: ScopedProcessEvent[] = [];
    for await (const event of session.events!) events.push(event);
    return events;
}
afterEach(() => {
    PluginRegistry.configureScopedProcesses(null);
    resetCapabilityStateForTests();
    vi.unstubAllGlobals();
});

test("old hosts fail closed without an Exec fallback", async () => {
    expect(await requestScopedProcessStart("demo", payload)).toMatchObject({ ok: false, code: "HOST_UNSUPPORTED" });
});

test.each(grants)("Start requires the separate %s grant before transport", async missing => {
    const host = transport();
    PluginRegistry.configureScopedProcesses({ request: host.request });
    PluginRegistry.configureCapabilities({ granted: grants.filter(grant => grant !== missing) });
    expect(await requestScopedProcessStart("demo", payload)).toMatchObject({ ok: false, code: "CAPABILITY_DENIED" });
    expect(host.request).not.toHaveBeenCalled();
});

test("Start grant participates in prerequisite preflight", () => {
    expect(() => validatePluginInitPayload({ capabilities: [...grants] })).not.toThrow();
    const report = runCapabilityPreflight({ declared: ["system.process.start"], granted: [] });
    expect(report.missing[0].requiredCapabilities).toEqual(["system.process.exec", "system.process.start"]);
});

test("pump completes independently of iteration and decodes stream-local split UTF-8", async () => {
    const host = transport();
    const session = await start(host);
    const ready = Buffer.from("ready ✓\n");
    host.send(output("stdout", 0, ready.subarray(0, 7)));
    host.send(output("stderr", 0, "diagnostic\n"));
    host.send(output("stdout", 1, ready.subarray(7)));
    host.send(output("stderr", 1, Buffer.from([0xe2])));
    host.finish();
    expect(await session.exited).toEqual(result);
    const events = await drain(session);
    expect(events.flatMap(event => event.type === "output" && event.stream === "stdout" ? [event.data] : []).join("")).toBe("ready ✓\n");
    expect(events.flatMap(event => event.type === "output" && event.stream === "stderr" ? [event.data] : []).join("")).toBe("diagnostic\n�");
    expect(events.at(-1)).toEqual({ type: "terminal", sessionId: result.sessionId, result });
    expect(host.request.mock.calls.filter(([op]) => op === "process.ack")).toHaveLength(1);
    expect(await requestScopedProcessStop(session.sessionId)).toMatchObject({ ok: true, result });
});

test("SDK byte overflow reports exact dropped source bytes before retained output and terminal", async () => {
    const host = transport(), session = await start(host);
    for (let sequence = 0; sequence < 7; sequence++) host.send(output("stdout", sequence, Buffer.alloc(32768, 97)));
    host.finish();
    await session.exited;
    const events = await drain(session);
    expect(events[0]).toEqual({ type: "gap", sessionId: result.sessionId, stream: "stdout", fromSequence: 0, toSequence: 2, droppedBytes: 98304 });
    expect(events.filter(event => event.type === "output").map(event => event.sequence)).toEqual([3, 4, 5, 6]);
    expect(events.at(-1)?.type).toBe("terminal");
});

test("record cap coalesces per-stream gaps and later host gaps absorb queued predecessors", async () => {
    const host = transport(), session = await start(host);
    for (let sequence = 0; sequence < 258; sequence++) host.send(output("stdout", sequence, "x"));
    host.send({ type: "gap", sessionId: result.sessionId, stream: "stdout", fromSequence: 258, toSequence: 260, droppedBytes: 9 });
    host.send(output("stdout", 261, "last"));
    host.finish();
    await session.exited;
    expect(await drain(session)).toEqual([
        { type: "gap", sessionId: result.sessionId, stream: "stdout", fromSequence: 0, toSequence: 260, droppedBytes: 267 },
        { type: "output", sessionId: result.sessionId, stream: "stdout", sequence: 261, data: "last" },
        { type: "terminal", sessionId: result.sessionId, result },
    ]);
});

test("a gap resets the decoder instead of joining bytes across lost output", async () => {
    const host = transport(), session = await start(host);
    const iterator = session.events![Symbol.asyncIterator]();
    host.send(output("stdout", 0, Buffer.from([0xe2])));
    expect((await iterator.next()).value).toMatchObject({ type: "output", data: "" });
    host.send({ type: "gap", sessionId: result.sessionId, stream: "stdout", fromSequence: 1, toSequence: 1, droppedBytes: 1 });
    expect((await iterator.next()).value).toMatchObject({ type: "gap" });
    host.send(output("stdout", 2, Buffer.from([0x9c, 0x93])));
    expect((await iterator.next()).value).toMatchObject({ data: "��" });
    host.finish();
    expect((await iterator.next()).value).toMatchObject({ type: "terminal" });
});

test("iterator return interrupts a pending read without stopping exit observation", async () => {
    const host = transport(), session = await start(host);
    const iterator = session.events![Symbol.asyncIterator]();
    const next = iterator.next();
    await iterator.return!();
    expect(await next).toEqual({ value: undefined, done: true });
    expect(host.request.mock.calls.some(([op]) => op === "process.stop")).toBe(false);
    expect(() => session.events![Symbol.asyncIterator]()).toThrow();
    host.finish();
    expect(await session.exited).toEqual(result);
});

test("unsubscribe racing an already delivered packet drops output without stopping the child", async () => {
    const host = transport(), session = await start(host);
    host.send(output("stdout", 0, "already in flight"));
    await session.unsubscribe();
    host.finish();
    expect(await session.exited).toEqual(result);
    expect(await drain(session)).toEqual([]);
    expect(host.request.mock.calls.some(([op]) => op === "process.stop")).toBe(false);
});

test("disposal waits for confirmed Stop and blocks new Starts while closing", async () => {
    const host = transport(), session = await start(host, false);
    const disposal = disposeScopedProcesses();
    expect(await requestScopedProcessStart("demo", payload)).toMatchObject({ ok: false, code: "UNAVAILABLE" });
    host.finish({ ...result, reason: "stopped", exitCode: null, signal: "SIGTERM" });
    await disposal;
    expect((await session.exited).reason).toBe("stopped");
    expect(session.events).toBeUndefined();
    expect(host.request.mock.calls.filter(([op]) => op === "process.stop")).toHaveLength(1);
});

test.each(["stopped", "PROCESS_STOP_FAILED", "UNAVAILABLE"])("pending-Start disposal propagates termination outcome: %s", async outcome => {
    const confirmed = outcome === "stopped";
    const host = transport();
    const launch = deferred<unknown>(), stopping = deferred<void>(), stopped = deferred<unknown>();
    host.request.mockImplementation(async operation => {
        if (operation === "process.start") return launch.promise;
        if (operation === "process.stop") { stopping.resolve(); return stopped.promise; }
        throw new Error("Unexpected observation.");
    });
    PluginRegistry.configureCapabilities({ granted: [...grants] });
    PluginRegistry.configureScopedProcesses({ request: host.request });
    const starting = requestScopedProcessStart("demo", payload);
    let disposed = false;
    const disposal = disposeScopedProcesses().then(() => { disposed = true; });
    void disposal.catch(() => {});
    launch.resolve({ ok: true, result: { sessionId: result.sessionId } });
    await stopping.promise;
    expect(disposed).toBe(false);
    stopped.resolve(confirmed
        ? { ok: true, result: { ...result, reason: "stopped" } }
        : { ok: false, code: outcome });
    expect(await starting).toMatchObject({ ok: false, code: confirmed ? "UNAVAILABLE" : outcome });
    if (confirmed) await disposal;
    else await expect(disposal).rejects.toMatchObject({ code: outcome });
});

test("replacing an adapter stops a late successful Start through its original endpoint", async () => {
    const host = transport(), launch = deferred<unknown>(), replacement = transport();
    host.request.mockImplementation(async operation => {
        if (operation === "process.start") return launch.promise;
        if (operation === "process.stop") return { ok: true, result: { ...result, reason: "stopped" } };
        throw new Error("Unexpected observation.");
    });
    PluginRegistry.configureCapabilities({ granted: [...grants] });
    PluginRegistry.configureScopedProcesses({ request: host.request });
    const starting = requestScopedProcessStart("demo", payload);
    PluginRegistry.configureScopedProcesses({ request: replacement.request });
    launch.resolve({ ok: true, result: { sessionId: result.sessionId } });
    expect(await starting).toMatchObject({ ok: false, code: "UNAVAILABLE" });
    expect(host.request.mock.calls.filter(([op]) => op === "process.stop")).toHaveLength(1);
    expect(replacement.request).not.toHaveBeenCalled();
});

test("clearing the registry preserves confirmed cleanup while invalidating observations", async () => {
    const host = transport(), session = await start(host, false);
    const clearing = PluginRegistry.clearPlugin();
    host.finish({ ...result, reason: "stopped" });
    await expect(clearing).resolves.toBeUndefined();
    await expect(session.exited).rejects.toMatchObject({ code: "UNAVAILABLE" });
});

test("bridge loss rejects exited with safe text rather than inventing a terminal result", async () => {
    const host = transport();
    host.request.mockImplementation(async op => {
        if (op === "process.start") return { ok: true, result: { sessionId: result.sessionId } };
        throw { code: "UNAVAILABLE", message: "SECRET-MARKER" };
    });
    const session = await start(host);
    await expect(session.exited).rejects.toMatchObject({ code: "UNAVAILABLE", message: "Scoped process request failed (UNAVAILABLE)." });
});

test("cleared adapters invalidate pending observations", async () => {
    const host = transport(), session = await start(host, false);
    PluginRegistry.configureScopedProcesses(null);
    await expect(session.exited).rejects.toMatchObject({ code: "UNAVAILABLE" });
    host.finish();
    expect(await requestScopedProcessStop(session.sessionId)).toMatchObject({ ok: false, code: "HOST_UNSUPPORTED" });
});

test("iframe calls and unsupported Start fields fail before transport", async () => {
    const host = transport();
    PluginRegistry.configureScopedProcesses({ request: host.request });
    PluginRegistry.configureCapabilities({ granted: [...grants] });
    vi.stubGlobal("document", {});
    expect(await requestScopedProcessStart("demo", payload)).toMatchObject({ ok: false, code: "INVALID_REQUEST" });
    vi.unstubAllGlobals();
    expect(await requestScopedProcessStart("demo", { ...payload, dryRun: true } as never)).toMatchObject({ ok: false, code: "INVALID_REQUEST" });
    expect(host.request).not.toHaveBeenCalled();
});

test.each(["CANCELLED", "ACCESS_DENIED", "HOST_UNSUPPORTED"])("elevation preserves host failure %s", async code => {
    const request = vi.fn(async () => ({ ok: false, code }));
    PluginRegistry.configureScopedProcesses({ request });
    PluginRegistry.configureCapabilities({ granted: [...grants, "sudo.prompt"] });
    expect(await requestScopedProcessStart("demo", payload, { elevated: true })).toMatchObject({ code: "CAPABILITY_DENIED" });
    expect(request).not.toHaveBeenCalled();
    PluginRegistry.configureCapabilities({ granted: [...grants, "system.process.start.elevated"] });
    expect(await requestScopedProcessStart("demo", payload, { elevated: true })).toMatchObject({ ok: false, code });
    expect(request).toHaveBeenCalledWith("process.start", expect.objectContaining({ elevated: true }));
    await requestScopedProcessStart("demo", payload, { elevated: false });
    expect(request).toHaveBeenLastCalledWith("process.start", {
        scopeId: "demo", payload, output: false, correlationId: expect.any(String),
    });
});

test("elevated Start is declarable and requires both ordinary process grants", () => {
    const elevated = "system.process.start.elevated";
    expect(() => validatePluginInitPayload({ capabilities: [...grants, elevated] })).not.toThrow();
    const report = runCapabilityPreflight({ declared: [elevated], granted: [elevated] });
    expect(report.missing[0].missingPrerequisites).toEqual(["system.process.exec", "system.process.start"]);
});

test("forwards the plugin explanation as elevation metadata", async () => {
    const request = vi.fn(async () => ({ ok: false, code: "CANCELLED" }));
    PluginRegistry.configureCapabilities({ granted: [...grants, "system.process.start.elevated"] });
    PluginRegistry.configureScopedProcesses({ request });
    const elevationMessage = "Create the VPN interface.";
    const response = await requestScopedProcessStart("demo", payload, { elevated: true, elevationMessage });
    expect(request).toHaveBeenCalledWith("process.start", expect.objectContaining({ payload, elevated: true, elevationMessage }));
    expect(response).toMatchObject({ok:false,code:"CANCELLED"});
});

test.each([
    { elevationMessage: "Needs approval" }, { elevated: false, elevationMessage: "Needs approval" },
    { elevated: true, elevationMessage: "  " }, { elevated: true, elevationMessage: "a".repeat(241) },
    { elevated: true, elevationMessage: "two\nlines" }, { elevated: true, elevationMessage: "\u202econtrol" },
])("rejects invalid elevation explanations before transport", async options => {
    const request = vi.fn();
    PluginRegistry.configureScopedProcesses({ request });
    expect(await requestScopedProcessStart("demo", payload, options)).toMatchObject({ ok: false, code: "INVALID_REQUEST" });
    expect(request).not.toHaveBeenCalled();
});

test("rejects an invalid host configuration without replacing the current adapter", async () => {
    const host = transport();
    PluginRegistry.configureScopedProcesses({request:host.request});
    expect(() => PluginRegistry.configureScopedProcesses({request:host.request,requestOperationV1:123} as never)).toThrow();
    expect(await requestScopedProcessStop("")).toMatchObject({code:"INVALID_REQUEST"});
});

test.each([
    null, {event:{}}, {event:{sessionId:result.sessionId,stream:"file"}},
    {event:output("stdout",2,"out of order")},
    {event:{...output("stdout",0,"x"),dataBase64:"!!"}},
    {event:{type:"gap",sessionId:result.sessionId,stream:"stdout",fromSequence:0,toSequence:1,droppedBytes:0}},
    {event:{type:"terminal",sessionId:result.sessionId,result:{...result,signal:"private"}}},
    {event:{type:"terminal",sessionId:result.sessionId,result:{...result,signal:"SIGTERM"}}},
])("a corrupt stream fails both observers and requests stop once %#", async reply => {
    const host = transport();
    const session = await start(host);
    const reading = drain(session);
    if (reply) host.send(reply.event);
    else {
        host.request.mockResolvedValueOnce(null);
        host.send(output("stdout",0,"ok"));
    }
    await expect(session.exited).rejects.toMatchObject({code:"INVALID_REQUEST"});
    await expect(reading).rejects.toMatchObject({code:"INVALID_REQUEST"});
    expect(host.request.mock.calls.filter(([op])=>op==="process.stop")).toHaveLength(1);
    host.finish();
});

test("an unexpected packet decoding error has a sanitized failure", async () => {
    const host = transport(), session = await start(host);
    host.send({get sessionId(){throw Error("private");}});
    await expect(session.exited).rejects.toMatchObject({code:"UNAVAILABLE"});
    host.finish();
});

test("pending replies yield to other requests and terminal delivery can race unsubscribe", async () => {
    vi.useFakeTimers();
    try {
        const host = transport();
        const session = await start(host);
        host.request.mockResolvedValueOnce({pending:true});
        host.send(output("stderr",0,"progress"));
        await vi.advanceTimersByTimeAsync(21);
        host.finish();
        await session.unsubscribe();
        expect(await session.exited).toEqual(result);
    } finally { vi.useRealTimers(); }
});

test("reset with an active subscription invalidates the iterator even when stopping fails", async () => {
    const host = transport(), session = await start(host);
    host.request.mockRejectedValueOnce({code:"PROCESS_STOP_FAILED"});
    PluginRegistry.configureScopedProcesses(null);
    await expect(drain(session)).rejects.toMatchObject({code:"UNAVAILABLE"});
    host.finish();
});

test("failed acknowledgement cannot undo observed process exit", async () => {
    const host = transport(), session = await start(host);
    host.request.mockRejectedValueOnce({code:"UNAVAILABLE"});
    host.finish();
    expect(await session.exited).toEqual(result);
    expect(await drain(session)).toContainEqual({type:"terminal",sessionId:session.sessionId,result});
});

test("legacy controls reject malformed replies and preserve request IDs", async () => {
    const request = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ok:true,result:{sessionId:""}})
        .mockResolvedValueOnce(null).mockRejectedValueOnce({code:"PROCESS_STOP_FAILED"});
    PluginRegistry.configureScopedProcesses({request});
    PluginRegistry.configureCapabilities({granted:[...grants]});
    expect(await requestScopedProcessStart("demo",payload,{correlationId:"job-1"})).toMatchObject({code:"INVALID_REQUEST",correlationId:"job-1"});
    expect(await requestScopedProcessStart("demo",payload)).toMatchObject({code:"INVALID_REQUEST"});
    expect(await requestScopedProcessStop("job")).toMatchObject({code:"INVALID_REQUEST"});
    expect(await requestScopedProcessStop("job")).toMatchObject({code:"PROCESS_STOP_FAILED"});
    expect(await requestScopedProcessStart("demo",{command:"relative"})).toMatchObject({code:"INVALID_REQUEST"});
    expect(await requestScopedProcessStart("demo",payload,{correlationId:"bad id"})).toMatchObject({code:"INVALID_REQUEST"});
    expect(request).toHaveBeenCalledTimes(4);
});

test("a rejected late start cannot affect a new worker", async () => {
    const launch = deferred<unknown>();
    PluginRegistry.configureCapabilities({granted:[...grants]});
    PluginRegistry.configureScopedProcesses({request:()=>launch.promise});
    const pending = requestScopedProcessStart("demo",payload);
    PluginRegistry.configureScopedProcesses(null);
    launch.resolve({ok:false,code:"ACCESS_DENIED"});
    expect(await pending).toMatchObject({code:"UNAVAILABLE"});
});
