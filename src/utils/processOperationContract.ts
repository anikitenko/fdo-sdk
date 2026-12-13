import { createProcessExecActionRequest } from "./privilegedActions";
import {
    safeProcessCode,
    scopeDiagnostic,
    type ScopedProcessFailureCode,
    type ScopedProcessScopeReason,
} from "./processDiagnostics";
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
    /** Independent of the primary command's post-spawn lifetime. Host policy caps each budget. */
    timeouts?: Partial<Record<"approval" | "start" | "readiness" | "setup" | "stop" | "cleanup" | "release", number>>;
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
    "stopped",
    "cancelled",
    "exited",
    "failed",
] as const;
const stages = [
    "validation",
    "approval",
    "start",
    "readiness",
    "setup",
    "runtime",
    "stop",
    "cleanup",
    "release",
] as const;
const approvals = [
    "not-required",
    "pending",
    "denied",
    "active",
    "expired",
    "revoked",
    "released",
    "release-failed",
] as const;
const outcomes = ["succeeded", "failed", "skipped", "ignored", "cancelled"] as const;
export type ScopedProcessStage = (typeof stages)[number];
type Exit = { exitCode?: number | null; signal?: string | null };
export type ScopedProcessIssue = Exit & {
    stage: ScopedProcessStage;
    code: ScopedProcessFailureCode;
    reason?: ScopedProcessScopeReason;
    stepIndex?: number;
    elapsedMs?: number;
};
export type ScopedProcessStepResult = Exit & {
    stage: ScopedProcessStage;
    stepIndex?: number;
    elapsedMs: number;
    outcome: (typeof outcomes)[number];
    code?: ScopedProcessFailureCode;
    reason?: ScopedProcessScopeReason;
};

export type ScopedProcessStatus = Exit & {
    operationId: string;
    revision: number;
    phase: (typeof phases)[number];
    elapsedMs: number;
    stepIndex?: number;
    failure?: ScopedProcessIssue;
    stopFailure?: ScopedProcessIssue;
    cleanupFailures?: ScopedProcessIssue[];
    releaseFailure?: ScopedProcessIssue;
    /** Ordered stage history, including skipped and tolerated cleanup steps. */
    steps?: ScopedProcessStepResult[];
    authorization?: (typeof approvals)[number];
    terminationConfirmed?: boolean;
    orphaned?: boolean;
    /** Only true after the host confirms all resources are accounted for. */
    retrySafe?: boolean;
};

export type ScopedProcessOperationRequest =
    | { action: "start"; operationId: string; plan: ScopedProcessPlan }
    | { action: "status" | "stop" | "cancel"; operationId: string }
    | { action: "list" };

const maxSteps = 16;
const check = (ok: boolean) => {
    if (!ok) throw new Error("Invalid process operation.");
};
function fields(value: unknown, allowed: string[]) {
    check(
        !!value &&
            typeof value === "object" &&
            !Array.isArray(value) &&
            Object.keys(value).every((key) => allowed.includes(key)),
    );
}
function singleLine(value: string) {
    check(
        typeof value === "string" &&
            !!value.trim() &&
            value.length <= 240 &&
            !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value),
    );
}

export function validateProcessPlan(plan: ScopedProcessPlan) {
    fields(plan, [
        "primary",
        "readyWhen",
        "setup",
        "cleanup",
        "output",
        "elevationMessage",
        "reuseElevation",
        "timeouts",
    ]);
    if (plan.timeouts !== undefined) {
        fields(plan.timeouts, ["approval", "start", "readiness", "setup", "stop", "cleanup", "release"]);
        for (const ms of Object.values(plan.timeouts)) check(Number.isInteger(ms) && ms > 0 && ms <= 2147483647);
        check(plan.timeouts.readiness === undefined || plan.readyWhen !== undefined);
    }
    for (const steps of [plan.setup, plan.cleanup]) {
        check(steps === undefined || (Array.isArray(steps) && steps.length <= maxSteps));
    }
    check(plan.output === undefined || typeof plan.output === "boolean");
    check(plan.reuseElevation === undefined || typeof plan.reuseElevation === "boolean");
    if (plan.readyWhen !== undefined) singleLine(plan.readyWhen);
    const commands = [plan.primary, ...(plan.setup ?? []), ...(plan.cleanup ?? [])];
    const keys = ["scopeId", "command", "args", "cwd", "timeoutMs", "elevated"];
    commands.forEach((item, index) => {
        fields(item, index > (plan.setup?.length ?? 0) ? [...keys, "ifSetupSucceeded", "ignoreNonzeroExit"] : keys);
        const { scopeId, command, args, cwd, timeoutMs, elevated } = item;
        check(elevated === undefined || typeof elevated === "boolean");
        createProcessExecActionRequest({
            action: "system.process.exec",
            payload: { scope: scopeId, command, args, cwd, timeoutMs },
        });
        check(timeoutMs === undefined || (Number.isInteger(timeoutMs) && timeoutMs <= 2147483647));
        check(!command.includes("\0") && !cwd?.includes("\0"));
        // Array methods such as some() skip holes, which cannot be serialized as string arguments.
        for (const arg of args ?? []) check(typeof arg === "string" && !arg.includes("\0"));
    });
    for (const step of plan.cleanup ?? []) {
        const index = step.ifSetupSucceeded;
        check(index === undefined || (Number.isSafeInteger(index) && index >= 0 && index < (plan.setup?.length ?? 0)));
        check(step.ignoreNonzeroExit === undefined || typeof step.ignoreNonzeroExit === "boolean");
    }
    const elevated = commands.some((item) => item.elevated);
    if (plan.elevationMessage !== undefined) singleLine(plan.elevationMessage);
    check(elevated || (!plan.reuseElevation && plan.elevationMessage === undefined));
    return commands;
}

function count(n: number) {
    check(Number.isSafeInteger(n) && n >= 0);
    return n;
}

function indexOfStep(stepIndex: number | undefined, stage: string) {
    if (stepIndex === undefined) return {};
    check((stage === "cleanup" || stage === "setup") && count(stepIndex) < maxSteps);
    return { stepIndex };
}

function parseExit({ exitCode, signal }: Exit): Exit {
    check(exitCode == null || Number.isSafeInteger(exitCode));
    check(signal == null || (typeof signal === "string" && /^SIG[A-Z0-9]{1,16}$/.test(signal)));
    check(exitCode == null || signal == null);
    return {
        ...(exitCode !== undefined ? { exitCode } : {}),
        ...(signal !== undefined ? { signal } : {}),
    };
}

function issue(value: ScopedProcessIssue, expected?: ScopedProcessStage): ScopedProcessIssue {
    const { stage, code, elapsedMs } = value;
    check(stages.includes(stage) && (expected === undefined || expected === stage));
    check(typeof code === "string" && code.length > 0);
    return {
        stage,
        code: safeProcessCode(code),
        ...scopeDiagnostic(value),
        ...indexOfStep(value.stepIndex, stage),
        ...parseExit(value),
        ...(elapsedMs === undefined ? {} : { elapsedMs: count(elapsedMs) }),
    };
}

function parseStep(value: ScopedProcessStepResult): ScopedProcessStepResult {
    const { stage, outcome, stepIndex, elapsedMs, code } = value;
    check(stages.includes(stage) && outcomes.includes(outcome));
    if (stage === "setup" || stage === "cleanup") check(stepIndex !== undefined);
    if (outcome === "ignored") {
        check(stage === "cleanup" && typeof value.exitCode === "number" && value.exitCode !== 0);
    }
    if (outcome === "failed") check(code !== undefined);
    if (outcome === "succeeded") check(value.signal == null && (value.exitCode == null || value.exitCode === 0));
    if (outcome === "skipped") check(value.signal == null && value.exitCode == null);
    return {
        stage,
        outcome,
        elapsedMs: count(elapsedMs),
        ...indexOfStep(stepIndex, stage),
        ...parseExit(value),
        ...(code === undefined ? {} : { code: safeProcessCode(code), ...scopeDiagnostic(value) }),
    };
}

export function terminalPhase(phase: ScopedProcessStatus["phase"]) {
    return ["stopped", "cancelled", "exited", "failed"].includes(phase);
}

function validateRetry(status: ScopedProcessStatus) {
    // An acknowledgement, missing status or a terminal label alone is never proof of safe retry.
    check(terminalPhase(status.phase) && status.terminationConfirmed === true && status.orphaned === false);
    check(
        status.authorization !== undefined &&
            ["not-required", "released", "denied", "expired", "revoked"].includes(status.authorization),
    );
    check(!status.stopFailure && !status.releaseFailure && !status.cleanupFailures?.length);
    check(
        !status.steps?.some((step) => ["stop", "cleanup", "release"].includes(step.stage) && step.outcome === "failed"),
    );
    if (status.failure) {
        check(!["stop", "cleanup", "release"].includes(status.failure.stage));
        check(!["TERMINATION_UNCONFIRMED", "ORPHANED"].includes(status.failure.code));
    }
}

// Rebuild every level. Raw host errors, credentials and command data never become status fields.
export function parseProcessStatus(input: unknown, expectedId: string): ScopedProcessStatus {
    const value = input as ScopedProcessStatus;
    const { operationId, revision, phase, elapsedMs, failure, cleanupFailures, steps, authorization } = value;
    check(typeof operationId === "string" && /^[a-zA-Z0-9-]{1,80}$/.test(operationId) && operationId === expectedId);
    check(phases.includes(phase));
    check(phase !== "failed" || !!failure);
    const status: ScopedProcessStatus = {
        operationId,
        phase,
        revision: count(revision),
        elapsedMs: count(elapsedMs),
        ...indexOfStep(value.stepIndex, phase),
        ...parseExit(value),
    };
    if (failure !== undefined) status.failure = issue(failure);
    if (value.stopFailure !== undefined) status.stopFailure = issue(value.stopFailure, "stop");
    if (value.releaseFailure !== undefined) status.releaseFailure = issue(value.releaseFailure, "release");
    if (cleanupFailures !== undefined) {
        check(Array.isArray(cleanupFailures) && cleanupFailures.length <= maxSteps);
        status.cleanupFailures = Array.from(cleanupFailures, (item) => issue(item, "cleanup"));
    }
    if (steps !== undefined) {
        check(Array.isArray(steps) && steps.length <= 80);
        status.steps = Array.from(steps, parseStep);
    }
    if (authorization !== undefined) {
        check(approvals.includes(authorization));
        status.authorization = authorization;
    }
    for (const key of ["orphaned", "terminationConfirmed", "retrySafe"] as const) {
        if (value[key] !== undefined) {
            check(typeof value[key] === "boolean");
            status[key] = value[key];
        }
    }
    if (status.orphaned) check(!status.terminationConfirmed);
    if (status.terminationConfirmed === false || status.orphaned) {
        check(!terminalPhase(phase) || phase === "failed");
    }
    if (status.retrySafe) {
        // A newer host may know a failure code that this SDK cannot interpret.
        if (
            status.failure?.code === "UNKNOWN_FAILURE" ||
            status.steps?.some((step) => step.code === "UNKNOWN_FAILURE")
        ) {
            status.retrySafe = false;
        } else validateRetry(status);
    }
    return status;
}
