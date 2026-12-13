import { createProcessExecActionRequest } from "./privilegedActions";
import type { ScopedProcessSession } from "./scopedProcesses";

/** Each command is fixed before consent. There is no API to append commands. */
export type ScopedProcessCommand = {
    scopeId: string;
    command: string;
    args?: string[];
    cwd?: string;
    timeoutMs?: number;
    elevated?: boolean;
};

export type ScopedProcessPlan = {
    primary: ScopedProcessCommand;
    /** Literal substring of a complete stdout or stderr line. Omit for readiness on spawn. */
    readyWhen?: string;
    setup?: ScopedProcessCommand[];
    /** Each condition references a zero-based index in setup. */
    cleanup?: (ScopedProcessCommand & { ifSetupSucceeded?: number; ignoreNonzeroExit?: boolean })[];
    output?: boolean;
    elevationMessage?: string;
    /** Opt in only. The host must enforce separate per-scope consent. */
    reuseElevation?: boolean;
};

export type ScopedProcessReceipt = {
    operationId: string;
    /** Backend only. Reserved before spawn when output is requested. */
    session?: ScopedProcessSession;
};

const phases = ["accepted", "authorizing", "starting", "waiting-ready", "setup", "running",
    "stopping", "cleanup", "stopped", "cancelled", "exited", "failed"] as const;
const stages = ["validation", "approval", "start", "readiness", "setup", "runtime", "stop", "cleanup"] as const;
const reasons = ["CAPABILITY_DENIED", "SCOPE_DENIED", "SCOPE_VIOLATION", "CWD_OUTSIDE_ALLOWED_ROOTS",
    "COMMAND_NOT_ALLOWLISTED", "ACCESS_DENIED", "CANCELLED", "TIMEOUT", "PROCESS_SPAWN_FAILED",
    "PROCESS_STOP_FAILED", "NONZERO_EXIT", "SIGNALLED", "REVOKED", "UNAVAILABLE", "HOST_UNSUPPORTED"] as const;
export type ScopedProcessIssue = {
    stage: typeof stages[number];
    code: typeof reasons[number];
    stepIndex?: number;
};

export type ScopedProcessStatus = {
    operationId: string;
    revision: number;
    phase: typeof phases[number];
    elapsedMs: number;
    stepIndex?: number;
    exitCode?: number | null;
    signal?: string | null;
    failure?: ScopedProcessIssue;
    cleanupFailures?: ScopedProcessIssue[];
};

export type ScopedProcessOperationRequest =
    | { action: "start"; operationId: string; plan: ScopedProcessPlan }
    | { action: "status" | "stop" | "cancel"; operationId: string }
    | { action: "list" };

const maxSteps = 16;
const check = (ok: boolean) => { if (!ok) throw new Error("Invalid process operation."); };
function fields(value: unknown, allowed: string[]) {
    check(!!value && typeof value === "object" && !Array.isArray(value)
        && Object.keys(value).every(key => allowed.includes(key)));
}
function singleLine(value: string) {
    check(typeof value === "string" && !!value.trim() && value.length <= 240 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value));
}

export function validateProcessPlan(plan: ScopedProcessPlan) {
    fields(plan, ["primary", "readyWhen", "setup", "cleanup", "output", "elevationMessage", "reuseElevation"]);
    for (const steps of [plan.setup, plan.cleanup]) {
        check(steps === undefined || Array.isArray(steps) && steps.length <= maxSteps);
    }
    check(plan.output === undefined || typeof plan.output === "boolean");
    check(plan.reuseElevation === undefined || typeof plan.reuseElevation === "boolean");
    if (plan.readyWhen !== undefined) singleLine(plan.readyWhen);
    const commands = [plan.primary, ...(plan.setup ?? []), ...(plan.cleanup ?? [])];
    const keys = ["scopeId", "command", "args", "cwd", "timeoutMs", "elevated"];
    commands.forEach((item, index) => {
        fields(item, index > (plan.setup?.length ?? 0) ? [...keys, "ifSetupSucceeded", "ignoreNonzeroExit"] : keys);
        const {scopeId, command, args, cwd, timeoutMs, elevated} = item;
        check(elevated === undefined || typeof elevated === "boolean");
        createProcessExecActionRequest({action: "system.process.exec", payload: {scope: scopeId, command, args, cwd, timeoutMs}});
        check(timeoutMs === undefined || Number.isSafeInteger(timeoutMs));
        check(!command.includes("\0") && !cwd?.includes("\0"));
        // Array methods such as some() skip holes, which cannot be serialized as string arguments.
        for (const arg of args ?? []) check(typeof arg === "string" && !arg.includes("\0"));
    });
    for (const step of plan.cleanup ?? []) {
        const index = step.ifSetupSucceeded;
        check(index === undefined || Number.isSafeInteger(index) && index >= 0 && index < (plan.setup?.length ?? 0));
        check(step.ignoreNonzeroExit === undefined || typeof step.ignoreNonzeroExit === "boolean");
    }
    const elevated = commands.some(item => item.elevated);
    if (plan.elevationMessage !== undefined) singleLine(plan.elevationMessage);
    check(elevated || (!plan.reuseElevation && plan.elevationMessage === undefined));
    return commands;
}

function issue(input: unknown): ScopedProcessIssue {
    const value = input as ScopedProcessIssue;
    check(stages.includes(value.stage) && reasons.includes(value.code));
    return {stage: value.stage, code: value.code, ...step(value.stepIndex)};
}

function step(index?: number) {
    if (index === undefined) return {};
    check(Number.isSafeInteger(index) && index >= 0 && index < maxSteps);
    return {stepIndex: index};
}

// Construct an allowlisted snapshot. Never forward raw diagnostics or command data.
export function parseProcessStatus(input: unknown, expectedId: string): ScopedProcessStatus {
    const value = input as ScopedProcessStatus;
    const {operationId, revision, phase, elapsedMs, exitCode, signal, failure, cleanupFailures} = value;
    check(typeof operationId === "string" && /^[a-zA-Z0-9-]{1,80}$/.test(operationId) && operationId === expectedId);
    check(Number.isSafeInteger(revision) && revision >= 0 && Number.isSafeInteger(elapsedMs) && elapsedMs >= 0);
    check(phases.includes(phase));
    check(exitCode == null || Number.isSafeInteger(exitCode));
    check(signal == null || typeof signal === "string" && /^SIG[A-Z0-9]{1,16}$/.test(signal));
    check(cleanupFailures === undefined || Array.isArray(cleanupFailures) && cleanupFailures.length <= maxSteps);
    check(phase !== "failed" || !!failure);
    return {
        operationId, revision, phase, elapsedMs, ...step(value.stepIndex),
        ...(exitCode !== undefined ? {exitCode} : {}),
        ...(signal !== undefined ? {signal} : {}),
        ...(failure !== undefined ? {failure: issue(failure)} : {}),
        ...(cleanupFailures ? {cleanupFailures: Array.from(cleanupFailures, issue)} : {}),
    };
}
