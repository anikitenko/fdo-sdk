import { randomUUID } from "node:crypto";
import {
    AIOperationError, authorize, call, count, fail, failureCode, getAIHost, identifier, record, startOperation, validatePrompt,
    type AIFailureCode, type AIOperation,
} from "./aiOperations";

const engines = ["firefox", "webkit"] as const;
const availability = [
    "available", "not-installed", "missing-dependencies", "unsupported-platform", "assistant-unsupported", "disabled",
] as const;
export type AIBrowserEngine = typeof engines[number];
export type AIBrowserAccess = "inspect" | "interact";
export type AIBrowserAvailability = { engine: AIBrowserEngine; status: typeof availability[number] };
type Selection = { assistantId: string; access: AIBrowserAccess };
export type AIBrowserLaunchOptions = { assistantId: string; engine: AIBrowserEngine; access?: AIBrowserAccess };
type Session = Selection & { browserSessionId: string; engine: AIBrowserEngine };
export type AIBrowserStatus = Session & { revision: number } & (
    | { phase: "awaiting-approval" | "launching" | "closed" }
    | { phase: "ready"; origin: string }
    | { phase: "failed"; code: AIFailureCode }
);

export type AIBrowserSession = Readonly<Session> & {
    status(): Promise<AIBrowserStatus>;
    /** Only available after observing ready. Each interaction still requires host approval. */
    start(prompt: string): Promise<AIOperation>;
    /** Also cancels a pending launch. Safe to retry after a lost reply. */
    disconnect(): Promise<void>;
};

export type BrowserHostRequest =
    | ({ action: "browser.list" } & Selection)
    | ({ action: "browser.launch" } & Session)
    | { action: "browser.status" | "browser.disconnect"; browserSessionId: string };

export type BrowserHostResponse =
    | ({ ok: true; engines: AIBrowserAvailability[] } & Selection)
    | ({ ok: true } & Session)
    | ({ ok: true } & AIBrowserStatus)
    | { ok: true; browserSessionId: string };

function validateSelection(assistantId: string, access: AIBrowserAccess) {
    if (!identifier(assistantId) || (access !== "inspect" && access !== "interact")) fail("INVALID_REQUEST");
}

/** Probe the selected assistant and access mode without starting a browser. */
export async function listAIBrowserEngines(
    assistantId: string, access: AIBrowserAccess = "inspect",
): Promise<AIBrowserAvailability[]> {
    validateSelection(assistantId, access);
    const endpoint = getAIHost();
    const check = () => authorize(access, true);
    check();
    const reply = await call(endpoint, { action: "browser.list", assistantId, access }, check);
    const items = reply.engines;
    if (reply.assistantId !== assistantId || reply.access !== access || !Array.isArray(items)
        || items.length !== engines.length) fail("INVALID_RESPONSE");
    return engines.map(engine => {
        const item = items.find(value => record(value) && value.engine === engine);
        const status = availability.find(value => value === item?.status);
        if (!status) fail("INVALID_RESPONSE");
        return { engine, status };
    });
}

function checkIdentity(reply: Record<string, unknown>, session: Session) {
    if (reply.browserSessionId !== session.browserSessionId || reply.engine !== session.engine
        || reply.assistantId !== session.assistantId || reply.access !== session.access) fail("INVALID_RESPONSE");
}

function validOrigin(value: unknown): value is string {
    if (typeof value !== "string" || value.length > 2048) return false;
    try {
        const url = new URL(value);
        return (url.protocol === "https:" || url.protocol === "http:") && url.origin === value;
    } catch {
        return false;
    }
}

function parseStatus(reply: Record<string, unknown>, session: Session): AIBrowserStatus {
    checkIdentity(reply, session);
    const { revision, phase, origin } = reply;
    if (!count(revision)) fail("INVALID_RESPONSE");
    const base = { ...session, revision };
    if (phase === "awaiting-approval" || phase === "launching" || phase === "closed") return { ...base, phase };
    if (phase === "ready" && validOrigin(origin)) return { ...base, phase, origin };
    if (phase === "failed") return { ...base, phase, code: failureCode(reply.code) };
    fail("INVALID_RESPONSE");
}

function advance(previous: AIBrowserStatus | undefined, next: AIBrowserStatus): AIBrowserStatus {
    if (previous) {
        if (next.revision < previous.revision) fail("STALE_STATUS");
        if (previous.phase === "ready" && next.phase === "ready" && previous.origin !== next.origin) fail("ORIGIN_CHANGED");
        if (next.revision === previous.revision) {
            if (previous.phase !== next.phase) fail("INVALID_RESPONSE");
            return previous;
        }
        if (previous.phase === "closed" || previous.phase === "failed") return previous;
        if ((previous.phase === "ready" && next.phase === "launching")
            || (previous.phase !== "awaiting-approval" && next.phase === "awaiting-approval")) fail("INVALID_RESPONSE");
    }
    return Object.freeze(next);
}

/** Core collects the destination and consent. Plugins cannot supply a URL, profile, token or executable. */
export async function launchAIBrowserSession(options: AIBrowserLaunchOptions): Promise<AIBrowserSession> {
    if (!record(options) || Object.keys(options).some(k => !["assistantId", "engine", "access"].includes(k))) {
        fail("INVALID_REQUEST");
    }
    const { assistantId, engine, access = "inspect" } = options;
    validateSelection(assistantId, access);
    if (!engines.includes(engine)) fail("INVALID_REQUEST");
    const endpoint = getAIHost();
    const browserSessionId = randomUUID();
    const session = { browserSessionId, assistantId, engine, access };
    let latest: AIBrowserStatus | undefined;
    let closing = false;
    let receipt: Promise<void> | undefined;
    const disconnect = () => {
        closing = true;
        receipt ??= call(endpoint, { action: "browser.disconnect", browserSessionId }).then(reply => {
            if (reply.browserSessionId !== browserSessionId) fail("INVALID_RESPONSE");
        }).catch(error => { receipt = undefined; throw error; });
        return receipt;
    };
    const cleanup = () => { void disconnect().catch(() => {}); };
    const check = () => {
        if (closing) fail("BROWSER_CLOSED");
        try {
            authorize(access, true);
        } catch (error) {
            cleanup();
            throw error;
        }
    };
    authorize(access, true);
    try {
        checkIdentity(await call(endpoint, { action: "browser.launch", ...session }, check), session);
    } catch (error) {
        // Launch may have succeeded even when the receipt was lost.
        cleanup();
        throw error;
    }

    const status = async (): Promise<AIBrowserStatus> => {
        check();
        if (latest?.phase === "failed" || latest?.phase === "closed") return latest;
        try {
            const reply = await call(endpoint, { action: "browser.status", browserSessionId }, check);
            latest = advance(latest, parseStatus(reply, session));
            return latest;
        } catch (error) {
            if (!(error instanceof AIOperationError && error.code === "STALE_STATUS")) cleanup();
            throw error;
        }
    };
    const checkReady = () => {
        check();
        if (latest?.phase === "failed" || latest?.phase === "closed") fail("BROWSER_CLOSED");
        if (latest?.phase !== "ready") fail("BROWSER_NOT_READY");
    };
    const start = async (prompt: string) => {
        validatePrompt(prompt);
        return startOperation(endpoint, { action: "browser.start", browserSessionId, assistantId, access, prompt }, checkReady);
    };
    return Object.freeze({ ...session, status, start, disconnect });
}
