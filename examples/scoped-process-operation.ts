import {
    PluginRegistry, requestScopedProcessOperationStart, getScopedProcessOperationStatus,
    listScopedProcessOperations, cancelScopedProcessOperation, requestScopedProcessOperationStop,
    type ScopedProcessPlan,
} from "@anikitenko/fdo-sdk";

// Example only. These placeholder tools must be installed and scoped by the host.
// Declare process.exec, process.start, process.start.elevated, process.session.elevated
// and both scope grants under system.process in the plugin's capability list.
const network = {scopeId: "network-demo", command: "/opt/demo/network", elevated: true, timeoutMs: 10000};
const plan: ScopedProcessPlan = {
    primary: {scopeId: "tunnel-demo", command: "/opt/demo/tunnel", elevated: true},
    readyWhen: "Connection Established",
    timeouts: {approval: 90000, readiness: 30000, stop: 5000, cleanup: 25000, release: 5000},
    setup: [
        {...network, args: ["add", "office"]},
        {...network, args: ["refresh"]},
    ],
    cleanup: [
        {...network, args: ["remove", "office"], ifSetupSucceeded: 0, ignoreNonzeroExit: true},
        {...network, args: ["refresh"]},
    ],
    elevationMessage: "Open the tunnel, configure the office route and restore networking on disconnect.",
    reuseElevation: true,
};

// Call once from init(). The UI disables repeated Connect clicks until reconciliation.
// No handler waits for the user to authorize, for process exit, or for cleanup.
export function registerTunnelHandlers() {
    PluginRegistry.registerHandler("tunnel.connect", async () => {
        const reply = await requestScopedProcessOperationStart(plan);
        if (!reply.ok) return reply; // On TIMEOUT use correlationId to look up the operation.
        return {operationId: reply.result.operationId};
    });
    PluginRegistry.registerHandler("tunnel.reconcile", () => listScopedProcessOperations());
    for (const [name, action] of [
        ["status", getScopedProcessOperationStatus],
        ["cancel", cancelScopedProcessOperation],
        ["disconnect", requestScopedProcessOperationStop],
    ] as const) {
        PluginRegistry.registerHandler("tunnel." + name, (id: unknown) => {
            if (typeof id !== "string") throw new Error("An operation ID is required.");
            return action(id);
        });
    }
}

// A local preview service needs a different readiness marker and no administrator approval.
// Only unregister a preview that this operation registered successfully.
export const previewService: ScopedProcessPlan = {
    primary: {scopeId: "preview", command: "/opt/demo/preview", args: ["serve"]},
    readyWhen: "Listening on",
    timeouts: {start: 5000, readiness: 15000, stop: 3000, cleanup: 5000},
    setup: [{scopeId: "catalog", command: "/opt/demo/catalog", args: ["register", "preview"]}],
    cleanup: [{
        scopeId: "catalog", command: "/opt/demo/catalog", args: ["unregister", "preview"],
        ifSetupSucceeded: 0,
    }],
};

// A finite job has no readiness marker and a bounded runtime.
export const buildJob: ScopedProcessPlan = {
    primary: {scopeId: "build", command: "/opt/demo/compiler", args: ["build"], timeoutMs: 120000},
};

export async function inspectJob(id: string) {
    const reply = await getScopedProcessOperationStatus(id);
    if (!reply.ok) return {code: reply.code, reason: reply.reason, retrySafe: false};
    const {phase, failure, stopFailure, cleanupFailures, releaseFailure, steps, retrySafe} = reply.result;
    return {phase, failure, stopFailure, cleanupFailures, releaseFailure, steps, retrySafe: retrySafe === true};
}
