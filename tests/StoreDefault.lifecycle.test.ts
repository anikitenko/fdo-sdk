import { type StoreWithLifecycle } from "../src";
import { createDefaultStore } from "../src/StoreDefault";

test("a successful default store flush does not make memory persistent", async () => {
    const memory: StoreWithLifecycle = createDefaultStore();
    memory.set("theme", "night");
    expect(memory.capabilities?.persistent).toBe(false);
    expect(typeof memory.flush).toBe("function");
    await expect(memory.flush!()).resolves.toBeUndefined();
    expect(memory.get("theme")).toBe("night");
    expect(createDefaultStore().get("theme")).toBeUndefined();
});
