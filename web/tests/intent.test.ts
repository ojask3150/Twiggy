import { describe, expect, it } from "vitest";
import {
  CHAT_DRAFT_KEY,
  INTENT_KEY,
  clearIntent,
  intentLabel,
  intentToFilter,
  loadIntent,
  saveChatDraft,
  saveIntent,
  takeChatDraft,
  type StorageLike,
} from "../lib/intent";

function memoryStorage(): StorageLike & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key) => (values.has(key) ? values.get(key)! : null),
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
  };
}

describe("stored discovery intent flow", () => {
  it("remembers a chosen cuisine and converts it to Home filters", () => {
    const storage = memoryStorage();
    const saved = saveIntent({ kind: "cuisine", cuisine: "South Indian" }, storage);
    expect(saved?.kind).toBe("cuisine");

    const loaded = loadIntent(storage);
    expect(loaded).toMatchObject({ kind: "cuisine", cuisine: "South Indian" });
    expect(typeof loaded?.savedAt).toBe("number");
    expect(intentToFilter(loaded)).toEqual({ cuisine: "South Indian", query: "" });
    expect(intentLabel(loaded)).toBe("South Indian");
  });

  it("remembers a chosen dish photo with its cuisine and applies both as filters", () => {
    const storage = memoryStorage();
    saveIntent({ kind: "dish", dishName: "Masala Dosa", cuisine: "South Indian" }, storage);

    const loaded = loadIntent(storage);
    expect(loaded).toMatchObject({
      kind: "dish",
      dishName: "Masala Dosa",
      cuisine: "South Indian",
    });
    expect(intentToFilter(loaded)).toEqual({ cuisine: "South Indian", query: "Masala Dosa" });
    expect(intentLabel(loaded)).toBe("Masala Dosa");
  });

  it("defaults to all cuisines and ignores corrupt or invalid stored data", () => {
    const storage = memoryStorage();
    expect(intentToFilter(null)).toEqual({ cuisine: "All", query: "" });
    expect(intentLabel(null)).toBe("All cuisines");

    storage.setItem(INTENT_KEY, "{not-json");
    expect(loadIntent(storage)).toBeNull();

    storage.setItem(INTENT_KEY, JSON.stringify({ kind: "cuisine", cuisine: "Pizza" }));
    expect(loadIntent(storage)).toBeNull();

    storage.setItem(INTENT_KEY, JSON.stringify({ kind: "dish", dishName: " ", cuisine: "Biryani" }));
    expect(loadIntent(storage)).toBeNull();
  });

  it("clears the stored intent when browsing all cuisines again", () => {
    const storage = memoryStorage();
    saveIntent({ kind: "cuisine", cuisine: "Desserts" }, storage);
    expect(loadIntent(storage)).not.toBeNull();
    clearIntent(storage);
    expect(loadIntent(storage)).toBeNull();
  });

  it("stores and consumes a prefilled chat draft once", () => {
    const storage = memoryStorage();
    saveChatDraft("  Add Masala Dosa (D0001)  ", storage);
    expect(storage.values.get(CHAT_DRAFT_KEY)).toBe("Add Masala Dosa (D0001)");
    expect(takeChatDraft(storage)).toBe("Add Masala Dosa (D0001)");
    expect(takeChatDraft(storage)).toBeNull();
  });
});
