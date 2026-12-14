import { randomUUID } from "node:crypto";
import {
    authorize, call, count, fail, failureCode, getAIHost, identifier, label, record,
    type AIFailureCode,
} from "./aiOperations";

type Selection = { assistantId: string; serverId: string };
export type AIDesktopChoice = Selection & {
    assistant: string; model: string; server: string; tools: string[];
};
export type AIDesktopOptions = Selection & { target: string };
export type AIDesktopStep = { label: string; at: number };
type Progress = { steps: AIDesktopStep[]; actions: number; snapshots: number };
type Active = Progress & { phase: "awaiting-approval" | "inspecting" | "generating" };
export type AIDesktopStatus =
    | { phase: "idle" }
    | Active
    | (Progress & { endedAt: number } & (
        | { phase: "completed"; answer: string }
        | { phase: "cancelled" }
        | { phase: "failed"; code: AIFailureCode }
    ));

type Identity = { desktopSessionId: string };
export type AIDesktopSession = Readonly<AIDesktopOptions & Identity> & {
    /** Starts one turn. Screenshots are off unless explicitly requested for that turn. */
    send(prompt: string, vision?: boolean): Promise<Active>;
    status(): Promise<AIDesktopStatus>;
    /** Check status for the outcome. An action may already have taken effect. */
    cancel(): Promise<void>;
    close(): Promise<void>;
};

export type DesktopHostRequest =
    | { action: "desktop.list" }
    | ({ action: "desktop.open" } & Identity & AIDesktopOptions)
    | ({ action: "desktop.send"; prompt: string; vision: boolean } & Identity)
    | ({ action: "desktop.status" | "desktop.cancel" | "desktop.close" } & Identity);
export type DesktopHostResponse =
    | { ok: true; choices: AIDesktopChoice[] }
    | ({ ok: true } & Identity)
    | ({ ok: true } & Identity & AIDesktopStatus);

/** Only assigned assistant/server pairs. Listing and opening do not start an MCP process. */
export async function listAIDesktopChoices(): Promise<AIDesktopChoice[]> {
    const endpoint = getAIHost();
    const check = () => authorize("desktop");
    check();
    const { choices } = await call(endpoint, { action: "desktop.list" }, check);
    if (!Array.isArray(choices) || choices.length > 1000) fail("INVALID_RESPONSE");
    const seen = new Set<string>();
    return Array.from(choices, item => {
        if (!record(item)) fail("INVALID_RESPONSE");
        const { assistantId, serverId, assistant, model, server, tools } = item;
        if (!identifier(assistantId) || !identifier(serverId) || !label(assistant) || !label(model)
            || !label(server) || !Array.isArray(tools) || !tools.length || tools.length > 64
            || !Array.from(tools).every(identifier)) fail("INVALID_RESPONSE");
        const key = JSON.stringify([assistantId, serverId]);
        if (seen.has(key)) fail("INVALID_RESPONSE");
        seen.add(key);
        return { assistantId, serverId, assistant, model, server, tools: [...tools] };
    });
}

function parseStatus(reply: Record<string, unknown>): AIDesktopStatus {
    const { phase, actions, snapshots, steps, endedAt, answer } = reply;
    if (phase === "idle") return { phase };
    if (!count(actions) || !count(snapshots) || !Array.isArray(steps) || !steps.length || steps.length > 512)
        fail("INVALID_RESPONSE");
    const progress = {
        actions, snapshots,
        steps: Array.from(steps, step => {
            if (!record(step) || !count(step.at) || !label(step.label)) fail("INVALID_RESPONSE");
            return { at: step.at, label: step.label };
        }),
    };
    if (phase === "awaiting-approval" || phase === "inspecting" || phase === "generating")
        return { ...progress, phase };
    if (!count(endedAt)) fail("INVALID_RESPONSE");
    if (phase === "cancelled") return { ...progress, phase, endedAt };
    if (phase === "failed") return { ...progress, phase, endedAt, code: failureCode(reply.code) };
    if (phase === "completed" && typeof answer === "string" && answer.trim() && answer.length <= 64000)
        return { ...progress, phase, endedAt, answer };
    fail("INVALID_RESPONSE");
}

/** Core owns the target, permissions, MCP connection and desktop interaction. */
export async function openAIDesktopSession(options: AIDesktopOptions): Promise<AIDesktopSession> {
    if (!record(options) || Object.keys(options).some(k => !["assistantId", "serverId", "target"].includes(k)))
        fail("INVALID_REQUEST");
    const { assistantId, serverId, target } = options;
    if (!identifier(assistantId) || !identifier(serverId) || typeof target !== "string" || target.trim() !== target
        || target.length > 64 || !/^[\p{L}\p{N}][\p{L}\p{N} ._()+-]*$/u.test(target)) fail("INVALID_REQUEST");
    const endpoint = getAIHost();
    authorize("desktop");
    const desktopSessionId = randomUUID();
    const session = { assistantId, serverId, target, desktopSessionId };
    let closing = false;
    let receipt: Promise<void> | undefined;
    const verify = (reply: Record<string, unknown>) => {
        if (reply.desktopSessionId !== desktopSessionId) fail("INVALID_RESPONSE");
        return reply;
    };
    const close = () => {
        closing = true;
        receipt ??= call(endpoint, { action: "desktop.close", desktopSessionId })
            .then(reply => { verify(reply); })
            .catch(error => { receipt = undefined; throw error; });
        return receipt;
    };
    const cleanup = () => { void close().catch(() => {}); };
    const check = () => {
        if (closing) fail("SESSION_CLOSED");
        try { authorize("desktop"); }
        catch (error) { cleanup(); throw error; }
    };
    try {
        verify(await call(endpoint, { action: "desktop.open", ...session }, check));
    } catch (error) {
        cleanup();
        throw error;
    }
    const send = async (prompt: string, vision = false): Promise<Active> => {
        check();
        if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 1200 || typeof vision !== "boolean"
            || /[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(prompt)) fail("INVALID_REQUEST");
        const state = parseStatus(verify(await call(endpoint, { action: "desktop.send", desktopSessionId, prompt, vision }, check)));
        if (state.phase !== "awaiting-approval") fail("INVALID_RESPONSE");
        return state;
    };
    const status = async () => {
        check();
        return parseStatus(verify(await call(endpoint, { action: "desktop.status", desktopSessionId }, check)));
    };
    const cancel = async () => {
        check();
        verify(await call(endpoint, { action: "desktop.cancel", desktopSessionId }, check));
    };
    return Object.freeze({ ...session, send, status, cancel, close });
}
