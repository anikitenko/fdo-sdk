import type { StoreWithLifecycle } from "@anikitenko/fdo-sdk";

// One owner per store and key. Route every theme mutation through this helper.
const latest = new WeakMap<StoreWithLifecycle, object>();

export async function saveTheme(store: StoreWithLifecycle, theme: string) {
  if (store.capabilities?.persistent !== true || typeof store.flush !== "function") {
    throw new Error("Persistent storage with a flush barrier required");
  }
  const attempt = {};
  latest.set(store, attempt);
  store.set("theme", theme);
  // A newer full snapshot can satisfy this barrier without writing our value.
  await store.flush();
  return latest.get(store) === attempt && store.get("theme") === theme
    ? "saved" : "superseded";
}
// On rejection retain only the latest desired value. Retry by calling saveTheme again.
