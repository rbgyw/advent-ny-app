// Keep the SDK's storage key and cross-tab behavior. When a write fails, the
// in-memory value (including a deletion) must take precedence for this tab.
export function createAuthStorage() {
  const memory = new Map<string, string | null>();
  const failedWrites = new Set<string>();
  return {
    getItem(key: string) {
      if (!failedWrites.has(key)) {
        try {
          const value = window.localStorage.getItem(key);
          memory.set(key, value);
          return value;
        } catch { /* Use the last value available in this tab. */ }
      }
      return memory.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      memory.set(key, value);
      try {
        window.localStorage.setItem(key, value);
        failedWrites.delete(key);
      } catch { failedWrites.add(key); }
    },
    removeItem(key: string) {
      memory.set(key, null);
      try {
        window.localStorage.removeItem(key);
        failedWrites.delete(key);
      } catch { failedWrites.add(key); }
    },
  };
}
