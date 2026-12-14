import {
    createAICapabilityBundle, launchAIBrowserSession, listAIBrowserEngines,
    type AIBrowserEngine, type AIBrowserSession,
} from "@anikitenko/fdo-sdk";

export const capabilities = createAICapabilityBundle(["assistants.list", "browser.launch"]);

// Use the developer's assistant selection. Offer both engines with their availability.
export async function choices(assistantId: string) {
    return listAIBrowserEngines(assistantId);
}

// Call only on an explicit launch action. Retain this controller in the plugin backend.
export async function launch(assistantId: string, engine: AIBrowserEngine) {
    const session: AIBrowserSession = await launchAIBrowserSession({ assistantId, engine });
    return {
        // Poll with backoff until ready, failed or closed. Core collects the target and consent.
        progress: session.status,
        // Call on Generate after ready. Poll the operation and render completed text as inert source.
        generate: (prompt: string) => session.start(prompt),
        // Also call on disposal or when changing the assistant or engine.
        disconnect: session.disconnect,
    };
}
