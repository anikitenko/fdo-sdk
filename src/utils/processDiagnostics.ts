// Both legacy session replies and operation snapshots cross an untrusted boundary.
// Never forward the broker's free-form error, command, arguments, paths or output.
const scopeReasons = [
    "SCOPE_NOT_CONFIGURED",
    "COMMAND_PATH_NOT_ABSOLUTE",
    "COMMAND_NOT_ALLOWLISTED",
    "CWD_PATH_NOT_ABSOLUTE",
    "CWD_OUTSIDE_ALLOWED_ROOTS",
    "ENV_KEYS_NOT_ALLOWED",
    "ARGUMENT_NOT_ALLOWED",
    "ARGUMENT_PATH_OUTSIDE_ALLOWED_ROOTS",
    "ARGUMENT_PATH_REQUIRES_ABSOLUTE",
    "ARGUMENT_POLICY_VIOLATION",
    "TIMEOUT_EXCEEDS_SCOPE_CEILING",
    "SCOPE_CHANGED",
] as const;
export type ScopedProcessScopeReason = (typeof scopeReasons)[number];

const codes = [
    ...scopeReasons,
    "INVALID_REQUEST",
    "CAPABILITY_DENIED",
    "CANCELLED",
    "SCOPE_DENIED",
    "SCOPE_VIOLATION",
    "PROCESS_SPAWN_ENOENT",
    "PROCESS_SPAWN_PERMISSION_DENIED",
    "PROCESS_SPAWN_FAILED",
    "PROCESS_STOP_FAILED",
    "SESSION_NOT_FOUND",
    "SESSION_LIMIT",
    "ACCESS_DENIED",
    "OPERATION_NOT_FOUND",
    "OPERATION_CONFLICT",
    "REVOKED",
    "HOST_UNSUPPORTED",
    "UNAVAILABLE",
    "BACKPRESSURE",
    "TIMEOUT",
    "NONZERO_EXIT",
    "SIGNALLED",
    "APPROVAL_EXPIRED",
    "APPROVAL_DENIED",
    "APPROVAL_TIMEOUT",
    "START_TIMEOUT",
    "READINESS_TIMEOUT",
    "SETUP_TIMEOUT",
    "STOP_TIMEOUT",
    "CLEANUP_TIMEOUT",
    "RELEASE_TIMEOUT",
    "RELEASE_FAILED",
    "WORKER_LOST",
    "HOST_SHUTDOWN",
    "OUTPUT_LOST",
    "UNEXPECTED_EXIT",
    "TERMINATION_UNCONFIRMED",
    "ORPHANED",
    "UNKNOWN_FAILURE",
] as const;
export type ScopedProcessFailureCode = (typeof codes)[number];
export type ScopedProcessResponse<T> =
    | { ok: true; result: T; correlationId: string }
    | {
          ok: false;
          code: ScopedProcessFailureCode;
          reason?: ScopedProcessScopeReason;
          error: string;
          correlationId: string;
      };

export function safeProcessCode(code: unknown): ScopedProcessFailureCode {
    return codes.includes(code as ScopedProcessFailureCode) ? (code as ScopedProcessFailureCode) : "UNKNOWN_FAILURE";
}

type BrokerFailure = { code?: unknown; reason?: unknown; details?: { scopeViolation?: { reason?: unknown } } };
export function scopeDiagnostic(value: BrokerFailure): { reason?: ScopedProcessScopeReason } {
    if (value.code !== "SCOPE_VIOLATION") return {};
    const reason = value.reason ?? value.details?.scopeViolation?.reason;
    return scopeReasons.includes(reason as ScopedProcessScopeReason)
        ? { reason: reason as ScopedProcessScopeReason }
        : {};
}

export class ScopedProcessError extends Error {
    readonly code: ScopedProcessFailureCode;
    readonly reason?: ScopedProcessScopeReason;
    constructor(code: unknown, source?: BrokerFailure) {
        const safe = safeProcessCode(code);
        const { reason } = source ? scopeDiagnostic(source) : {};
        super(`Scoped process request failed (${reason ? safe + " / " + reason : safe}).`);
        this.name = "ScopedProcessError";
        this.code = safe;
        this.reason = reason;
    }
}

export function brokerError(value: unknown): ScopedProcessError {
    const source = value as BrokerFailure | null;
    return new ScopedProcessError(source?.code ?? "UNAVAILABLE", source ?? undefined);
}
