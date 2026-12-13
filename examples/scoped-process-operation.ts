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
        return {operationId: reply.result!.operationId};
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
