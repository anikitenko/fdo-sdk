import { PluginRegistry } from "@anikitenko/fdo-sdk";

// Backend only. Call from synchronous init().
export function registerEcho() {
  PluginRegistry.registerHandler("example.echo", (content: unknown) => {
    if (!content || typeof content !== "object" || Array.isArray(content)) return { ok: false };
    const { intent, value } = content as Record<string, unknown>;
    return intent === "echo" && typeof value === "string" && value.trim()
      ? { ok: true, value } : { ok: false };
  });
}

// Iframe only. Serialize this self-contained function, never the backend import.
// Supply the host window. Treat any failure (including rejection) as unsuccessful.
export async function requestEcho(host: Pick<Window, "createBackendReq">, value: string) {
  if (!value.trim()) throw new Error("Nonempty input required");
  const result: unknown = await host.createBackendReq("UI_MESSAGE", {
    handler: "example.echo", content: { intent: "echo", value },
  });
  if (!result || typeof result !== "object" || Array.isArray(result) ||
      Object.keys(result).length !== 2 || !Object.prototype.hasOwnProperty.call(result, "ok") ||
      !Object.prototype.hasOwnProperty.call(result, "value") || "error" in result || "success" in result ||
      !("ok" in result && result.ok === true && "value" in result && result.value === value)) {
    throw new Error("Unexpected echo response");
  }
  return value;
}
