import {
    createAICapabilityBundle, listAIDesktopChoices, openAIDesktopSession, type AIDesktopChoice,
} from "@anikitenko/fdo-sdk";

// In the plugin backend, return these grants from declareCapabilities().
export const desktopGrants = createAICapabilityBundle(["desktop"]);
export const listChoices = listAIDesktopChoices;

// Pass the user's selection, keep the handle in the backend and bind close to disposal.
export async function openSession(choice: AIDesktopChoice, target: string) {
    const { assistantId, serverId } = choice;
    const session = await openAIDesktopSession({ assistantId, serverId, target });
    return {
        send: (prompt: string) => session.send(prompt),
        progress: () => session.status(),
        cancel: () => session.cancel(),
        close: () => session.close(),
    };
}
