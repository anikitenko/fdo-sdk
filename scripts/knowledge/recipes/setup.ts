import { defineRenderOnLoadActions } from "@anikitenko/fdo-sdk";

// Render <button type="button" id="refresh">Refresh</button> first.
// Use a unique stable lifecycle key for each simultaneously mounted view.
export function bindRefresh() {
  return defineRenderOnLoadActions({
    lifecycleKey: "refresh-view",
    strict: true,
    setup: () => {
      const button = document.getElementById("refresh");
      if (!button) throw new Error("Missing refresh button");
      button.dataset.bound = "true";
      return () => { delete button.dataset.bound; };
    },
    handlers: {
      refresh: ({ element }) => {
        element.textContent = "Ready";
      },
    },
    bindings: [{ selector: "#refresh", event: "click", handler: "refresh", required: true }],
  });
}
