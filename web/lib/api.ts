import { getApiBaseUrl, MISSING_API_MESSAGE } from "./config";

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly hint?: string | null;

  constructor(code: string, message: string, status = 0, hint?: string | null) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
    this.hint = hint ?? null;
  }
}

export function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === "AbortError") ||
    (typeof error === "object" &&
      error !== null &&
      "name" in error &&
      (error as { name?: string }).name === "AbortError")
  );
}

function defaultMessageForStatus(status: number): string {
  if (status === 401) return "Your session is not valid. Please start again.";
  if (status === 404) return "That item could not be found.";
  if (status === 422) return "Please check the details you entered.";
  if (status === 429) return "Too many requests right now. Please wait a moment.";
  if (status >= 500) return "The server had a problem. Please try again shortly.";
  return `Request failed with status ${status}.`;
}

export async function errorFromResponse(response: Response): Promise<ApiError> {
  let code = `HTTP_${response.status}`;
  let message = defaultMessageForStatus(response.status);
  let hint: string | null = null;

  try {
    const payload = (await response.json()) as {
      error?: { code?: unknown; message?: unknown; hint?: unknown };
      detail?: unknown;
    };
    const apiError = payload?.error;
    if (apiError && typeof apiError === "object") {
      if (typeof apiError.code === "string" && apiError.code) code = apiError.code;
      if (typeof apiError.message === "string" && apiError.message) message = apiError.message;
      if (typeof apiError.hint === "string") hint = apiError.hint;
    } else if (typeof payload?.detail === "string") {
      message = payload.detail;
    } else if (Array.isArray(payload?.detail)) {
      const first = payload.detail[0] as { msg?: unknown } | undefined;
      if (typeof first?.msg === "string") message = first.msg;
    }
  } catch {
    // Non-JSON error body; keep the status-based fallback.
  }

  return new ApiError(code, message, response.status, hint);
}

export interface ApiRequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  token?: string;
  body?: unknown;
  signal?: AbortSignal;
}

export async function apiJson<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  const base = getApiBaseUrl();
  if (!base) throw new ApiError("CONFIG_ERROR", MISSING_API_MESSAGE, 0);

  const headers: Record<string, string> = { Accept: "application/json" };
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  if (options.token) headers.Authorization = `Bearer ${options.token}`;

  let response: Response;
  try {
    response = await fetch(`${base}${path}`, {
      method: options.method ?? "GET",
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: options.signal,
      cache: "no-store",
    });
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw new ApiError(
      "NETWORK_ERROR",
      "Could not reach the server. It may be waking up.",
      0,
    );
  }

  if (!response.ok) throw await errorFromResponse(response);
  if (response.status === 204) return undefined as T;
  try {
    return (await response.json()) as T;
  } catch {
    throw new ApiError("BAD_RESPONSE", "The server sent an unexpected response.", response.status);
  }
}
