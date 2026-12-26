import { ApiError, isAbortError } from "./api";

const BUSY_MESSAGE =
  "The kitchen is busy right now. Give it a few seconds, then try again.";
const ASSISTANT_DOWN_MESSAGE =
  "Genie's assistant service is taking a short break. Please try again in a moment.";
const QUOTA_MESSAGE = "Genie is resting, daily limit reached";
const PROVIDER_UNAVAILABLE_MESSAGE = "Genie is having trouble right now. Please try again shortly.";
const SESSION_STORAGE_MESSAGE =
  "Genie couldn't open your saved session just now. Please try again shortly.";
const GENERIC_AGENT_ERROR = "Genie couldn't finish that request. Please try again.";

/**
 * Maps only the server's safe error codes to friendly copy. Raw provider or
 * upstream error text is never shown to the user.
 */
export function friendlyAgentError(code?: string | null, fallback = GENERIC_AGENT_ERROR): string {
  const safe = (code || "").trim();
  switch (safe) {
    case "RATE_LIMITED":
      return BUSY_MESSAGE;
    case "provider_rate_limited":
      return "Genie's thinking queue is full right now. Give it a few seconds, then try again.";
    case "provider_quota_exhausted":
      return QUOTA_MESSAGE;
    case "provider_unavailable":
      return PROVIDER_UNAVAILABLE_MESSAGE;
    case "provider_auth":
    case "provider_model_not_found":
    case "provider_error":
    case "provider_timeout":
      return ASSISTANT_DOWN_MESSAGE;
    case "checkpointer_error":
      return SESSION_STORAGE_MESSAGE;
    case "AUTH_REQUIRED":
    case "AUTH_INVALID":
      return "Your table session has expired. Please start again.";
    case "VALIDATION_ERROR":
      return "Please check your message and try again.";
    case "EMPTY_CART":
      return "Your cart is empty right now. Add a dish first.";
    case "ALLERGEN_CONFLICT":
      return "That item conflicts with one of your allergens. Pick a safe dish instead.";
    case "DIET_CONFLICT":
      return "That item doesn't fit your diet preference. Pick a safe dish instead.";
    case "RESTAURANT_CLOSED":
      return "That restaurant is closed right now. Try another open kitchen.";
    case "DISH_UNAVAILABLE":
      return "That dish is unavailable right now. Pick another one.";
    case "DIFFERENT_RESTAURANT":
      return "Your cart already has items from another restaurant. Finish or clear that cart first.";
    case "CONFIRMATION_REQUIRED":
    case "CONFIRMATION_INVALID":
    case "CONFIRMATION_USED":
    case "CART_CHANGED":
      return "That preview is no longer valid. Ask Genie for a fresh preview.";
    case "CONFIRMATION_EXPIRED":
      return "That preview expired. Ask Genie for a fresh preview.";
    case "HIGH_VALUE_ACK_REQUIRED":
    case "OVER_BUDGET":
      return "Please confirm the total once more before placing the order.";
    case "CANNOT_CANCEL":
      return "This order can no longer be cancelled.";
    case "NOT_FOUND":
      return "That item could not be found.";
    case "agent_error":
      return GENERIC_AGENT_ERROR;
    default:
      return fallback;
  }
}

/** Friendly copy for profile PUT validation errors from the backend. */
export function friendlyProfileValidation(error: ApiError): string {
  const message = (error.message || "").toLowerCase();
  const hint = (error.hint || "").toLowerCase();
  if (message.includes("budget")) {
    return "Budget must be a positive rupee amount, or leave it blank for no cap.";
  }
  if (message.includes("diet")) {
    return "Pick one of the diets shown above.";
  }
  if (message.includes("allergen")) {
    return "One of those allergens isn't supported. Use the allergen chips above.";
  }
  if (message.includes("city")) {
    return "Pick a city from the list above.";
  }
  if (message.includes("lat") || message.includes("lng")) {
    return "Location values must be numbers.";
  }
  if (hint) return `${friendlyValidationMessage(error.message)} Use one of the supported options.`;
  return friendlyValidationMessage(error.message) || "Please check the form and try again.";
}

function friendlyValidationMessage(message: string): string {
  const text = message.trim();
  if (!text) return "Please check the form and try again.";
  return text.endsWith(".") ? text : `${text}.`;
}

export function friendlyError(
  error: unknown,
  fallback = "Something went wrong. Please try again.",
): string {
  if (isAbortError(error)) return "";

  if (error instanceof ApiError) {
    if (error.code.startsWith("provider_")) {
      return friendlyAgentError(error.code);
    }
    if (error.code === "RATE_LIMITED" || error.status === 429) {
      return BUSY_MESSAGE;
    }
    if (error.code === "AUTH_REQUIRED" || error.code === "AUTH_INVALID") {
      return "Your table session has expired. Please start again.";
    }
    if (error.code === "checkpointer_error") {
      return SESSION_STORAGE_MESSAGE;
    }
    if (
      error.code === "NETWORK_ERROR" ||
      error.code === "CONFIG_ERROR" ||
      error.status >= 500
    ) {
      return "Genie could not be reached. The server may still be waking up — try again in a moment.";
    }
    if (error.status === 404) {
      return "This service is not available right now. Please try again shortly.";
    }
    if (error.code === "VALIDATION_ERROR") {
      const message = friendlyValidationMessage(error.message);
      return error.hint ? `${message} ${error.hint}` : message;
    }
    return error.message || fallback;
  }

  return fallback;
}

export function isAuthError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.code === "AUTH_REQUIRED" || error.code === "AUTH_INVALID" || error.status === 401)
  );
}
