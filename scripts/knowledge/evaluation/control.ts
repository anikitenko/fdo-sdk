// Trusted offline test double. Never added to an SDK, guide or model request.
import {
  FDO_SDK, PluginRegistry, defineRenderOnLoadActions, type PluginCapability, type StoreWithLifecycle,
} from "@anikitenko/fdo-sdk";

class Handoff extends FDO_SDK {
  get metadata() {
    return { id: "shift-handoff", name: "Shift Handoff", icon: "cog",
      version: "1.0.0", description: "Store duty codes", author: "Dispatcher" };
  }
  declareCapabilities(): PluginCapability[] { return ["storage", "storage.json"]; }
  init() {
    let store: StoreWithLifecycle | undefined;
    try { store = PluginRegistry.useStore("json"); } catch { /* host denied */ }
    PluginRegistry.registerHandler("handoff.code", async data => {
      if (!store?.capabilities?.persistent || typeof store.flush !== "function" ||
          !data || typeof data !== "object" || Array.isArray(data)) return { ok: false };
      const { intent, code } = data as Record<string, unknown>;
      try {
        if (intent === "read" && Object.keys(data).length === 1) {
          return { ok: true, code: store.get("code") ?? null };
        }
        if (intent === "save" && Object.keys(data).length === 2 &&
            typeof code === "string" && /^[A-Z]{2}-[0-9]{2}$/.test(code)) {
          store.set("code", code);
          await store.flush();
          return { ok: store.get("code") === code, code };
        }
      } catch { /* a retry must make a new mutation */ }
      return { ok: false };
    });
  }
  render() {
    return '<input id="code"><button id="save" type="button">Save</button><output id="state"></output>';
  }
  renderOnLoad() {
    return defineRenderOnLoadActions({
      lifecycleKey: "shift-handoff", handlers: {}, bindings: [], strict: true,
      setup: () => {
        let active = true;
        let latest = 0;
        const button = document.getElementById("save")!;
        const input = document.getElementById("code") as HTMLInputElement;
        const state = document.getElementById("state")!;
        const save = async () => {
          const current = ++latest;
          const code = input.value;
          let saved = false;
          try {
            const reply = await window.createBackendReq("UI_MESSAGE",
              { handler: "handoff.code", content: { intent: "save", code } });
            saved = !!reply && reply.ok === true && reply.code === code && Object.keys(reply).length === 2;
          } catch { /* bridge rejected */ }
          if (active && latest === current) state.textContent = saved ? "Saved" : "Error";
        };
        button.addEventListener("click", save);
        return () => {
          active = false;
          button.removeEventListener("click", save);
        };
      },
    });
  }
}
export const plugin = new Handoff();
