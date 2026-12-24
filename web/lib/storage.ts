const AUTH_KEY = "twiggy.auth.v1";

export interface StoredAuth {
  token: string;
  sessionId: string;
}

export function loadAuth(): StoredAuth | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(AUTH_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredAuth>;
    if (
      typeof parsed?.token === "string" &&
      parsed.token.length > 0 &&
      typeof parsed?.sessionId === "string" &&
      parsed.sessionId.length > 0
    ) {
      return { token: parsed.token, sessionId: parsed.sessionId };
    }
  } catch {
    // Corrupt or unavailable storage: treat as signed out.
  }
  return null;
}

export function saveAuth(auth: StoredAuth): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(AUTH_KEY, JSON.stringify(auth));
  } catch {
    // Storage can be blocked; the in-memory session still works for this tab.
  }
}

export function clearAuth(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(AUTH_KEY);
  } catch {
    // Ignore storage errors on sign out.
  }
}

export function newSessionId(): string {
  const randomPart =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
  return `web-${randomPart}`.slice(0, 64);
}

export function startAuth(token: string): StoredAuth {
  const auth: StoredAuth = { token, sessionId: newSessionId() };
  saveAuth(auth);
  return auth;
}
