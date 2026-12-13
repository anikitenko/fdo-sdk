import { parseProcessStatus, validateProcessPlan } from "./processOperationContract";
import type { ScopedProcessOperationRequest, ScopedProcessPlan, ScopedProcessReceipt, ScopedProcessStatus } from "./processOperationContract";
import { StringDecoder } from "node:string_decoder";
import { randomUUID } from "node:crypto";
import type { PrivilegedActionResponse, ProcessExecActionPayloadInput } from "../types";
import { requireCapability } from "./capabilities";
import { createProcessExecActionRequest } from "./privilegedActions";
import { ScopedProcessQueue, ProcessPacket } from "./scopedProcessQueue";

export type ScopedProcessStartPayload = Omit<ProcessExecActionPayloadInput, "dryRun" | "encoding">;
export type ScopedProcessStartOptions = {
    output?: boolean;
    elevated?: boolean;
    /** Plugin-provided explanation shown during elevated approval. Single line, up to 240 UTF-16 code units. */
    elevationMessage?: string;
    correlationId?: string;
};
export type ScopedProcessTerminal = {
    sessionId: string; reason: "exited" | "stopped" | "unloaded" | "timeout";
    exitCode: number | null; signal: string | null;
};
export type ScopedProcessOutput = {
    type: "output"; sessionId: string; stream: "stdout" | "stderr"; sequence: number; data: string;
};
export type ScopedProcessGap = {
    type: "gap"; sessionId: string; stream: "stdout" | "stderr";
    fromSequence: number; toSequence: number; droppedBytes: number;
};
export type ScopedProcessEvent = ScopedProcessOutput | ScopedProcessGap
    | { type: "terminal"; sessionId: string; result: ScopedProcessTerminal };
export type ScopedProcessSession = {
    sessionId: string; exited: Promise<ScopedProcessTerminal>;
    events?: AsyncIterable<ScopedProcessEvent>; unsubscribe(): Promise<void>;
};
export type ScopedProcessOperation = "process.start" | "process.next" | "process.exited"
    | "process.unsubscribe" | "process.ack" | "process.stop";
/** Host bootstrap only. Identity must come from the authenticated worker endpoint. */
export type ScopedProcessesConfiguration = {
    request(operation: ScopedProcessOperation, payload: unknown): Promise<unknown>;
    /** Optional host-owned lifecycle. Respond to control requests before waiting for OS consent. */
    requestOperationV1?(request: ScopedProcessOperationRequest, correlationId: string): Promise<unknown>;
};

const codes = new Set(["INVALID_REQUEST", "CAPABILITY_DENIED", "CANCELLED", "SCOPE_DENIED",
    "SCOPE_VIOLATION", "PROCESS_SPAWN_ENOENT", "PROCESS_SPAWN_PERMISSION_DENIED",
    "PROCESS_SPAWN_FAILED", "PROCESS_STOP_FAILED", "SESSION_NOT_FOUND", "SESSION_LIMIT",
    "ACCESS_DENIED", "OPERATION_NOT_FOUND", "OPERATION_CONFLICT", "CWD_OUTSIDE_ALLOWED_ROOTS",
    "COMMAND_NOT_ALLOWLISTED", "REVOKED", "HOST_UNSUPPORTED", "UNAVAILABLE", "BACKPRESSURE", "TIMEOUT"]);
export class ScopedProcessError extends Error {
    readonly code: string;
    constructor(code: string) {
        const safe = codes.has(code) ? code : "UNAVAILABLE";
        super(`Scoped process request failed (${safe}).`);
        this.name = "ScopedProcessError";
        this.code = safe;
    }
}
const record = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);
const integer = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const validId = (v: unknown): v is string => typeof v === "string" && /^[a-zA-Z0-9-]{1,80}$/.test(v);
let configuration: ScopedProcessesConfiguration | undefined;
let closing = false;
const sessions = new Map<string, { invalidate(): void; stop(): Promise<unknown> }>();
type LaunchCleanup = { stopped?: Promise<ScopedProcessTerminal> };
const starts = new Map<Promise<PrivilegedActionResponse<ScopedProcessSession>>, LaunchCleanup>();

export function configureScopedProcesses(value: ScopedProcessesConfiguration | null): void {
    if (value !== null && (typeof value?.request !== "function"
        || value.requestOperationV1 !== undefined && typeof value.requestOperationV1 !== "function")) {
        throw new ScopedProcessError("INVALID_REQUEST");
    }
    for (const session of sessions.values()) {
        void session.stop().catch(() => {});
        session.invalidate();
    }
    sessions.clear();
    configuration = value === null ? undefined : {
        request: value.request.bind(value),
        requestOperationV1: value.requestOperationV1?.bind(value),
    };
    closing = false;
}

export async function disposeScopedProcesses(): Promise<void> {
    const current = configuration;
    closing = true;
    const stopping = [...sessions.values()].map(session => session.stop());
    const opening = new Map(starts);
    try {
        await Promise.all([...stopping, ...opening.keys()]);
        await Promise.all([...opening.values()].map(launch => launch.stopped));
    }
    finally { if (configuration === current) configureScopedProcesses(null); }
}

function failure<T>(code: string, correlationId: string): PrivilegedActionResponse<T> {
    const error = new ScopedProcessError(code);
    return { ok: false, code: error.code, error: error.message, correlationId };
}
function terminal(value: unknown, sessionId: string): ScopedProcessTerminal {
    if (!record(value) || value.sessionId !== sessionId
        || !["exited", "stopped", "unloaded", "timeout"].includes(value.reason)
        || !(value.exitCode === null || Number.isSafeInteger(value.exitCode))
        || !(value.signal === null || typeof value.signal === "string" && value.signal.length <= 64)) {
        throw new ScopedProcessError("INVALID_REQUEST");
    }
    return { sessionId, reason: value.reason, exitCode: value.exitCode, signal: value.signal };
}
async function stopSession(adapter: ScopedProcessesConfiguration, sessionId: string): Promise<ScopedProcessTerminal> {
    try {
        const reply = await adapter.request("process.stop", { sessionId });
        if (!record(reply) || reply.ok !== true) throw new ScopedProcessError(record(reply) ? reply.code : "UNAVAILABLE");
        return terminal(reply.result, sessionId);
    } catch (error) { throw new ScopedProcessError(record(error) ? error.code : "UNAVAILABLE"); }
}
async function request(adapter: ScopedProcessesConfiguration, operation: ScopedProcessOperation, payload: unknown): Promise<unknown> {
    if (configuration !== adapter) throw new ScopedProcessError("UNAVAILABLE");
    try {
        const result = await adapter.request(operation, payload);
        if (configuration !== adapter && operation !== "process.start") throw new ScopedProcessError("UNAVAILABLE");
        return result;
    } catch (error) { throw new ScopedProcessError(record(error) ? error.code : "UNAVAILABLE"); }
}

function observe(sessionId: string, output: boolean, adapter: ScopedProcessesConfiguration): ScopedProcessSession {
    const queue = new ScopedProcessQueue();
    const sequence = { stdout: 0, stderr: 0 };
    const decoders = { stdout: new StringDecoder("utf8"), stderr: new StringDecoder("utf8") };
    let subscribed = output, consumed = false, finished = false, ended = false;
    let unavailable: ScopedProcessError | undefined;
    let wake: (() => void) | undefined;
    let resolve!: (result: ScopedProcessTerminal) => void;
    let reject!: (error: ScopedProcessError) => void;
    const exited = new Promise<ScopedProcessTerminal>((done, fail) => { resolve = done; reject = fail; });
    void exited.catch(() => {});
    const invalidate = () => {
        unavailable = new ScopedProcessError("UNAVAILABLE");
        queue.clear(); ended = true; reject(unavailable); wake?.();
    };
    let stopping: Promise<unknown> | undefined;
    const resource = { invalidate, stop: () => stopping ||= stopSession(adapter, sessionId) };
    sessions.set(sessionId, resource);
    const unsubscribe = async () => {
        if (!subscribed) return;
        subscribed = false; queue.clear(); ended = true; wake?.();
        if (!finished) await request(adapter, "process.unsubscribe", { sessionId });
    };
    const acceptTerminal = (value: unknown) => {
        const result = terminal(value, sessionId);
        finished = true;
        if (subscribed) queue.push({ type: "terminal", sessionId, result });
        sessions.delete(sessionId);
        resolve(result); wake?.();
        void request(adapter, "process.ack", { sessionId }).catch(() => {});
    };
    void (async () => {
        try {
            while (!finished) {
                const readingOutput = subscribed;
                const reply = await request(adapter, readingOutput ? "process.next" : "process.exited", { sessionId });
                if (!record(reply)) throw new ScopedProcessError("INVALID_REQUEST");
                if (reply.pending === true || reply.unsubscribed === true) continue;
                if (readingOutput && !subscribed) {
                    if (reply.event?.type === "terminal") acceptTerminal(reply.event.result);
                    continue;
                }
                if (!subscribed) { acceptTerminal(reply.result); break; }
                const event = reply.event;
                if (!record(event) || event.sessionId !== sessionId) throw new ScopedProcessError("INVALID_REQUEST");
                if (event.type === "terminal") { acceptTerminal(event.result); break; }
                if (event.stream !== "stdout" && event.stream !== "stderr") throw new ScopedProcessError("INVALID_REQUEST");
                const stream: "stdout" | "stderr" = event.stream;
                let packet: ProcessPacket;
                if (event.type === "output") {
                    if (event.sequence !== sequence[stream] || typeof event.dataBase64 !== "string"
                        || event.dataBase64.length > 43692) throw new ScopedProcessError("INVALID_REQUEST");
                    const data = Buffer.from(event.dataBase64, "base64");
                    if (!data.length || data.length > 32768 || data.toString("base64") !== event.dataBase64) throw new ScopedProcessError("INVALID_REQUEST");
                    sequence[stream]++;
                    packet = { type: "output", sessionId, stream, sequence: event.sequence, data };
                } else {
                    if (event.type !== "gap" || event.fromSequence !== sequence[stream]
                        || !integer(event.toSequence) || event.toSequence < event.fromSequence
                        || !integer(event.droppedBytes) || !event.droppedBytes) throw new ScopedProcessError("INVALID_REQUEST");
                    sequence[stream] = event.toSequence + 1;
                    packet = { type: "gap", sessionId, stream, fromSequence: event.fromSequence,
                        toSequence: event.toSequence, droppedBytes: event.droppedBytes };
                }
                queue.push(packet); wake?.();
            }
        } catch (error) {
            unavailable = error instanceof ScopedProcessError ? error : new ScopedProcessError("UNAVAILABLE");
            reject(unavailable); ended = true; queue.clear(); wake?.();
            void resource.stop().catch(() => {});
        } finally { sessions.delete(sessionId); }
    })();
    return {
        sessionId, exited, unsubscribe,
        ...(output ? { events: {
            [Symbol.asyncIterator](): AsyncIterator<ScopedProcessEvent> {
                if (consumed) throw new ScopedProcessError("INVALID_REQUEST");
                consumed = true;
                const iterate = async function* (): AsyncGenerator<ScopedProcessEvent> {
                try {
                    while (!ended) {
                        if (unavailable) throw unavailable;
                        const event = queue.shift();
                        if (!event) {
                            await new Promise<void>(done => { wake = done; });
                            wake = undefined;
                            continue;
                        }
                        if (event.type === "output") {
                            yield { ...event, data: decoders[event.stream].write(Buffer.from(event.data)) };
                        } else if (event.type === "gap") {
                            decoders[event.stream] = new StringDecoder("utf8");
                            yield event;
                        } else {
                            for (const stream of ["stdout", "stderr"] as const) {
                                const data = decoders[stream].end();
                                if (data) yield { type: "output", sessionId, stream, sequence: sequence[stream], data };
                            }
                            yield event;
                            return;
                        }
                    }
                    if (unavailable) throw unavailable;
                } finally { await unsubscribe(); }
                };
                const iterator = iterate();
                return {
                    next: () => iterator.next(),
                    async return() {
                        await unsubscribe();
                        return iterator.return(undefined);
                    },
                };
            },
        } } : {}),
    };
}

export function requestScopedProcessStart(
    scopeId: string, payload: ScopedProcessStartPayload, options: ScopedProcessStartOptions = {}
): Promise<PrivilegedActionResponse<ScopedProcessSession>> {
    const launch: LaunchCleanup = {};
    const pending = startScopedProcess(scopeId, payload, options, launch);
    starts.set(pending, launch);
    void pending.then(() => starts.delete(pending), () => starts.delete(pending));
    return pending;
}

async function startScopedProcess(
    scopeId: string, payload: ScopedProcessStartPayload, options: ScopedProcessStartOptions, launch: LaunchCleanup
): Promise<PrivilegedActionResponse<ScopedProcessSession>> {
    const correlationId = validId(options?.correlationId) ? options.correlationId : randomUUID();
    const adapter = configuration;
    if (!adapter) return failure("HOST_UNSUPPORTED", correlationId);
    if (closing) return failure("UNAVAILABLE", correlationId);
    try {
        if (typeof document !== "undefined" || !record(payload) || !record(options)
            || Object.keys(options).some(key => !["output", "elevated", "elevationMessage", "correlationId"].includes(key))
            || options.elevated !== undefined && typeof options.elevated !== "boolean"
            || options.elevationMessage !== undefined && (options.elevated !== true
                || typeof options.elevationMessage !== "string" || !options.elevationMessage.trim()
                || options.elevationMessage.length > 240 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(options.elevationMessage))
            || options.output !== undefined && typeof options.output !== "boolean"
            || options.correlationId !== undefined && !validId(options.correlationId)
            || Object.keys(payload).some(key => !["command", "args", "cwd", "env", "timeoutMs", "input", "reason"].includes(key))) {
            return failure("INVALID_REQUEST", correlationId);
        }
        createProcessExecActionRequest({ action: "system.process.exec", payload: { ...payload, scope: scopeId } });
        try {
            if (options.elevated) requireCapability("system.process.start.elevated", "start elevated scoped processes");
            requireCapability("system.process.start", "start scoped processes");
            requireCapability("system.process.exec", "start scoped processes");
            requireCapability(`system.process.scope.${scopeId}`, "start scoped processes");
        } catch { return failure("CAPABILITY_DENIED", correlationId); }
        const response = await request(adapter, "process.start", {
            scopeId, payload, output: options.output === true, correlationId,
            ...(options.elevated === true ? { elevated: true } : {}),
            ...(options.elevationMessage !== undefined ? { elevationMessage: options.elevationMessage.trim() } : {}),
        });
        if (configuration !== adapter || closing) {
            if (record(response) && response.ok === true && validId(response.result?.sessionId)) {
                launch.stopped = stopSession(adapter, response.result.sessionId);
                await launch.stopped;
            }
            return failure("UNAVAILABLE", correlationId);
        }
        if (!record(response)) return failure("INVALID_REQUEST", correlationId);
        if (response.ok !== true) return failure(response.code, correlationId);
        if (!validId(response.result?.sessionId)) return failure("INVALID_REQUEST", correlationId);
        return { ok: true, correlationId, result: observe(response.result.sessionId, options.output === true, adapter) };
    } catch (error) { return failure(error instanceof ScopedProcessError ? error.code : "INVALID_REQUEST", correlationId); }
}

export async function requestScopedProcessStop(sessionId: string): Promise<PrivilegedActionResponse<ScopedProcessTerminal>> {
    const correlationId = randomUUID();
    const adapter = configuration;
    if (!adapter) return failure("HOST_UNSUPPORTED", correlationId);
    if (!validId(sessionId) || typeof document !== "undefined") return failure("INVALID_REQUEST", correlationId);
    try {
        const response = await request(adapter, "process.stop", { sessionId });
        if (!record(response)) return failure("INVALID_REQUEST", correlationId);
        return response.ok === true
            ? { ok: true, correlationId, result: terminal(response.result, sessionId) }
            : failure(response.code, correlationId);
    } catch (error) { return failure(error instanceof ScopedProcessError ? error.code : "UNAVAILABLE", correlationId); }
}

// This budget covers the IPC acknowledgement only. Approval, runtime and cleanup
// are separate phases owned by the host, even if this worker disconnects.
async function control<T>(
    message: ScopedProcessOperationRequest,
    parse: (result: unknown, adapter: ScopedProcessesConfiguration, request: ScopedProcessOperationRequest) => T
): Promise<PrivilegedActionResponse<T>> {
    const correlationId = message.action === "start" ? message.operationId : randomUUID();
    const adapter = configuration;
    if (!adapter?.requestOperationV1 || typeof document !== "undefined") return failure("HOST_UNSUPPORTED", correlationId);
    if (closing) return failure("UNAVAILABLE", correlationId);
    if (message.action !== "list" && !validId(message.operationId)) return failure("INVALID_REQUEST", correlationId);

    if (message.action === "start") {
        let commands;
        try {
            // Snapshot once so neither the caller nor a getter can change the approved plan.
            message = structuredClone(message);
            commands = validateProcessPlan(message.plan);
        } catch { return failure("INVALID_REQUEST", correlationId); }
        try {
            requireCapability("system.process.start", "start a scoped operation");
            requireCapability("system.process.exec", "start a scoped operation");
            for (const command of commands) {
                requireCapability(`system.process.scope.${command.scopeId}`, "run an operation step");
                if (command.elevated) requireCapability("system.process.start.elevated", "elevate an operation step");
            }
            if (message.plan.reuseElevation) requireCapability("system.process.session.elevated", "reuse connection approval");
        } catch { return failure("CAPABILITY_DENIED", correlationId); }
    }

    // Reads and termination remain available to the authenticated owner after revocation.
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        const reply = await Promise.race([
            adapter.requestOperationV1(message, correlationId),
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new ScopedProcessError("TIMEOUT")), 5000);
            }),
        ]);
        if (adapter !== configuration || closing) return failure("UNAVAILABLE", correlationId);
        if (!record(reply) || reply.correlationId !== correlationId) return failure("INVALID_REQUEST", correlationId);
        if (reply.ok === false) return failure(reply.code, correlationId);
        if (reply.ok !== true) return failure("INVALID_REQUEST", correlationId);
        try {
            return {ok: true, correlationId, result: parse(reply.result, adapter, message)};
        } catch { return failure("INVALID_REQUEST", correlationId); }
    } catch (error) {
        return failure(record(error) ? error.code : "UNAVAILABLE", correlationId);
    } finally {
        clearTimeout(timer);
    }
}

/** Acknowledge submission before spawn. On a lost acknowledgement reconcile by correlationId; never retry blindly. */
export function requestScopedProcessOperationStart(plan: ScopedProcessPlan): Promise<PrivilegedActionResponse<ScopedProcessReceipt>> {
    const operationId = randomUUID();
    return control({action: "start", operationId, plan}, (receipt, adapter, request) => {
        if (!record(receipt) || receipt.operationId !== operationId) throw new ScopedProcessError("INVALID_REQUEST");
        if (request.action !== "start" || !request.plan.output) return {operationId};
        const {sessionId} = receipt;
        if (!validId(sessionId) || sessions.has(sessionId)) throw new ScopedProcessError("INVALID_REQUEST");
        return {operationId, session: observe(sessionId, true, adapter)};
    });
}

function operationStatus(action: "status" | "stop" | "cancel", operationId: string) {
    return control({action, operationId}, result => parseProcessStatus(result, operationId));
}

export function getScopedProcessOperationStatus(operationId: string): Promise<PrivilegedActionResponse<ScopedProcessStatus>> {
    return operationStatus("status", operationId);
}

/** Idempotent acknowledgement. Wait for a terminal status before reporting completion. */
export function requestScopedProcessOperationStop(operationId: string): Promise<PrivilegedActionResponse<ScopedProcessStatus>> {
    return operationStatus("stop", operationId);
}

/** Cancel pending authorization or setup. Cleanup remains owned by the host. */
export function cancelScopedProcessOperation(operationId: string): Promise<PrivilegedActionResponse<ScopedProcessStatus>> {
    return operationStatus("cancel", operationId);
}

/** Reconcile active and recently completed operations after UI reload. */
export function listScopedProcessOperations(): Promise<PrivilegedActionResponse<ScopedProcessStatus[]>> {
    return control({action: "list"}, entries => {
        if (!Array.isArray(entries) || entries.length > 64) throw new ScopedProcessError("INVALID_REQUEST");
        const snapshots = Array.from(entries, entry => parseProcessStatus(entry, entry.operationId));
        if (new Set(snapshots.map(entry => entry.operationId)).size !== snapshots.length) throw new ScopedProcessError("INVALID_REQUEST");
        return snapshots;
    });
}
