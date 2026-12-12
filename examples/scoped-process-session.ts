import {
    requestScopedProcessStart, requestScopedProcessStop, ScopedProcessSession,
} from "@anikitenko/fdo-sdk";

// The host must configure a local-demo scope for this Node executable and cwd,
// then grant system.process.start, system.process.exec and system.process.scope.local-demo.
export async function startLocalDemo(
    nodeExecutable: string, cwd: string, onReady: () => void
): Promise<ScopedProcessSession> {
    const response = await requestScopedProcessStart("local-demo", {
        command: nodeExecutable, cwd,
        args: ["-e", `
const timer = setInterval(() => {}, 1000);
process.on('SIGTERM', () => clearInterval(timer));
process.stdout.write('rea');
setImmediate(() => process.stdout.write('dy\\n'));
`],
    }, { output: true });
    if (!response.ok || !response.result) throw new Error(response.ok ? "Missing session." : response.error);
    const session = response.result;
    let pending = "", ready = false;
    void (async () => {
        try {
            for await (const event of session.events!) {
                if (event.type === "gap" && event.stream === "stdout") pending = "";
                if (event.type !== "output" || event.stream !== "stdout") continue;
                pending += event.data;
                const lines = pending.split("\n");
                pending = lines.pop()!.slice(-4096);
                if (!ready && lines.includes("ready")) { ready = true; onReady(); }
            }
        } catch {
            await requestScopedProcessStop(session.sessionId);
        }
    })();
    return session;
}
