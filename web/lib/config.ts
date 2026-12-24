export function getApiBaseUrl(): string {
  const raw = process.env.NEXT_PUBLIC_API_URL ?? "";
  return raw.trim().replace(/\/+$/, "");
}

export const MISSING_API_MESSAGE =
  "The app is missing NEXT_PUBLIC_API_URL. Add it to .env.local and restart the dev server.";
