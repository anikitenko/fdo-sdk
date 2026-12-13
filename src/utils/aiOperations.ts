import { randomUUID } from "node:crypto";
import { createAICapabilityBundle, requireCapability } from "./capabilities";

export type AIAccess = "text" | "inspect" | "interact";
export interface AIAssistant {
    id: string;
    name: string;
    provider: string;
    model: string;
    purpose: "chat" | "coding";
    default: boolean;
    /** Modes supported by this assistant and its current host configuration. */
    modes: AIAccess[];
}

export interface AIStartOptions {
    assistantId: string;
    prompt: string;
    /** Defaults to text with no browser access. */
    access?: AIAccess;
}

const failureCodes = [
    "INVALID_REQUEST", "INVALID_RESPONSE", "HOST_UNSUPPORTED", "HOST_UNAVAILABLE",
    "ACCESS_DENIED", "ASSISTANT_STALE", "PROVIDER_UNAVAILABLE", "MCP_UNAVAILABLE",
    "APPROVAL_DENIED", "TAB_CLOSED", "INSPECTION_FAILED", "OPERATION_NOT_FOUND",
    "TIMEOUT", "CANCELLED", "RATE_LIMITED", "PROVIDER_FAILED", "STALE_STATUS",
] as const;
export type AIFailureCode = typeof failureCodes[number];

export class AIOperationError extends Error {
    constructor(readonly code: AIFailureCode) {
        super(`AI operation failed (${code}).`);
        this.name = "AIOperationError";
    }
}

type Identity = { operationId: string; assistantId: string; access: AIAccess };
const activePhases = ["queued", "awaiting-approval", "awaiting-tab", "inspecting", "generating", "cancelling"] as const;
export type AIStatus = Identity & { revision: number; snapshots: number } & (
    | { phase: typeof activePhases[number] | "cancelled" }
    | { phase: "failed"; code: AIFailureCode }
    | { phase: "completed"; text: string }
);

export type AIOperation = Readonly<Identity> & {
    status(): Promise<AIStatus>;
    /** Acknowledges the cancellation request. Check status for the terminal outcome. */
    cancel(): Promise<void>;
};

export type AIHostRequest =
    | { action: "list" }
    | ({ action: "start"; prompt: string } & Identity)
    | { action: "status" | "cancel"; operationId: string };

/** Responses constructed by the host. The SDK validates them after crossing the bridge. */
export type AIHostResponse =
    | { ok: false; code: AIFailureCode }
    | { ok: true; assistants: AIAssistant[] }
    | ({ ok: true } & Identity)
    | ({ ok: true } & AIStatus)
    | { ok: true; operationId: string };

export interface AIOperationsConfiguration {
    /** Host bootstrap only. The host owns identity, authorization, tool access and teardown. */
    requestV1(request: AIHostRequest, signal: AbortSignal): Promise<unknown>;
}

let host: { request: AIOperationsConfiguration["requestV1"]; lifetime: AbortController } | undefined;
type Host = NonNullable<typeof host>;

export function configureAIOperations(value: AIOperationsConfiguration | null): void {
    if (value !== null && typeof value?.requestV1 !== "function") fail("INVALID_REQUEST");
    const previous = host;
    host = value === null ? undefined : { request: value.requestV1.bind(value), lifetime: new AbortController() };
    previous?.lifetime.abort();
}

function fail(code: AIFailureCode): never {
    throw new AIOperationError(code);
}

function record(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

function identifier(value: unknown): value is string {
    return typeof value === "string" && /^[a-zA-Z0-9_.:-]{1,128}$/.test(value);
}

function access(value: unknown): value is AIAccess {
    return value === "text" || value === "inspect" || value === "interact";
}

function label(value: unknown): value is string {
    return typeof value === "string" && value.length <= 256 && !!value.trim() && !/[\x00-\x1f\x7f]/.test(value);
}

function count(value: unknown): value is number {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function failureCode(value: unknown): AIFailureCode {
    return failureCodes.find(code => code === value) ?? "INVALID_RESPONSE";
}

function authorize(mode: AIAccess | "list"): void {
    const operation = mode === "list" ? "assistants.list" : mode === "text" ? "request" : `browser.${mode}` as const;
    try {
        for (const grant of createAICapabilityBundle([operation])) requireCapability(grant, "use the selected AI operation");
    } catch {
        fail("ACCESS_DENIED");
    }
}

// Only control messages have a short deadline. Generation and consent happen in Core.
async function call(endpoint: Host, request: AIHostRequest, mode?: AIAccess | "list") {
    if (host !== endpoint) fail("HOST_UNAVAILABLE");
    const lifetime = endpoint.lifetime.signal;
    const controller = new AbortController();
    const abort = () => controller.abort();
    lifetime.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(abort, 5000);
    let response: unknown;
    try {
        const deadline = new Promise<never>((_, reject) => {
            controller.signal.addEventListener("abort", () => reject(), { once: true });
        });
        response = await Promise.race([endpoint.request(request, controller.signal), deadline]);
    } catch {
        fail(lifetime.aborted || !controller.signal.aborted ? "HOST_UNAVAILABLE" : "TIMEOUT");
    } finally {
        clearTimeout(timer);
        lifetime.removeEventListener("abort", abort);
    }
    if (host !== endpoint) fail("HOST_UNAVAILABLE");
    if (mode) authorize(mode);
    if (!record(response)) fail("INVALID_RESPONSE");
    if (response.ok === false) fail(failureCode(response.code));
    if (response.ok !== true) fail("INVALID_RESPONSE");
    return response;
}

export async function listAIAssistants(): Promise<AIAssistant[]> {
    if (!host) fail("HOST_UNSUPPORTED");
    authorize("list");
    const { assistants } = await call(host, { action: "list" }, "list");
    if (!Array.isArray(assistants) || assistants.length > 100) fail("INVALID_RESPONSE");
    const seen = new Set<string>();
    return Array.from(assistants, item => {
        if (!record(item)) fail("INVALID_RESPONSE");
        const { id, name, provider, model, purpose, modes } = item;
        if (!identifier(id) || seen.has(id) || !label(name) || !label(provider) || !label(model)
            || (purpose !== "coding" && purpose !== "chat") || typeof item.default !== "boolean"
            || !Array.isArray(modes) || modes.length > 3 || !modes.every(access)
            || new Set(modes).size !== modes.length || (modes.includes("interact") && !modes.includes("inspect"))) {
            fail("INVALID_RESPONSE");
        }
        seen.add(id);
        return { id, name, provider, model, purpose, default: item.default, modes: [...modes] };
    });
}

function statusOf(response: Record<string, unknown>, identity: Identity): AIStatus {
    const { operationId, assistantId, access, revision, snapshots, phase, text } = response;
    if (operationId !== identity.operationId || assistantId !== identity.assistantId || access !== identity.access
        || !count(revision) || !count(snapshots)
        || (access === "text" && (snapshots !== 0 || phase === "inspecting" || phase === "awaiting-tab"))) {
        fail("INVALID_RESPONSE");
    }
    const base = { ...identity, revision, snapshots };
    if (phase === "completed") {
        if (access !== "text" && !snapshots) fail("INSPECTION_FAILED");
        if (typeof text !== "string" || text.length > 524288 || !text.trim()) fail("INVALID_RESPONSE");
        return { ...base, phase, text };
    }
    if (phase === "failed") return { ...base, phase, code: failureCode(response.code) };
    if (phase === "cancelled") return { ...base, phase };
    const active = activePhases.find(candidate => candidate === phase);
    if (!active) fail("INVALID_RESPONSE");
    return { ...base, phase: active };
}

function isTerminal(status: AIStatus): boolean {
    return status.phase === "completed" || status.phase === "cancelled" || status.phase === "failed";
}

export async function startAIOperation(options: AIStartOptions): Promise<AIOperation> {
    if (!record(options) || Object.keys(options).some(key => !["assistantId", "prompt", "access"].includes(key))) {
        fail("INVALID_REQUEST");
    }
    const { assistantId, prompt, access: mode = "text" } = options;
    if (!identifier(assistantId) || !access(mode) || typeof prompt !== "string" || prompt.length > 131072 || !prompt.trim()) {
        fail("INVALID_REQUEST");
    }
    const endpoint = host;
    if (!endpoint) fail("HOST_UNSUPPORTED");
    const operationId = randomUUID();
    const identity = { operationId, assistantId, access: mode };
    let cancellation: Promise<void> | undefined;
    const cancel = () => {
        // Cancellation cannot disclose output and remains available after a grant is removed.
        cancellation ??= call(endpoint, { action: "cancel", operationId }).then(reply => {
            if (reply.operationId !== operationId) fail("INVALID_RESPONSE");
        }).catch(error => { cancellation = undefined; throw error; });
        return cancellation;
    };

    authorize(mode);
    try {
        const reply = await call(endpoint, { action: "start", ...identity, prompt }, mode);
        if (reply.operationId !== operationId || reply.assistantId !== assistantId || reply.access !== mode) {
            fail("INVALID_RESPONSE");
        }
    } catch (error) {
        // A lost receipt can hide an accepted start. Never replay the prompt.
        void cancel().catch(() => {});
        throw error;
    }
    let latest: AIStatus | undefined;
    const status = async (): Promise<AIStatus> => {
        if (host !== endpoint) fail("HOST_UNAVAILABLE");
        authorize(mode);
        if (latest && isTerminal(latest)) return latest;
        const result = statusOf(await call(endpoint, { action: "status", operationId }, mode), identity);
        if (latest) {
            if (result.revision < latest.revision) fail("STALE_STATUS");
            if (result.revision === latest.revision || isTerminal(latest)) return latest;
            if (result.snapshots < latest.snapshots) fail("INVALID_RESPONSE");
        }
        latest = Object.freeze(result);
        return latest;
    };
    return Object.freeze({ ...identity, status, cancel });
}
