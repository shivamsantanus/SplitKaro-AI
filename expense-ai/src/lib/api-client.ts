export function newIdempotencyKey(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID()
  // randomUUID only exists in secure contexts; plain-http LAN dev still has getRandomValues.
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")
}

export function createRequestHeaders(idempotencyKey: string): Record<string, string> {
  return { "Content-Type": "application/json", "Idempotency-Key": idempotencyKey }
}

export const IDEMPOTENCY_KEY_REUSED = "IDEMPOTENCY_KEY_REUSED"

export type ApiError = { message?: string; code?: string }

export async function readApiError(response: Response): Promise<ApiError> {
  try {
    const data: unknown = await response.json()
    if (!data || typeof data !== "object") return {}
    const { message, code } = data as Record<string, unknown>
    return {
      message: typeof message === "string" && message.trim() ? message : undefined,
      code: typeof code === "string" ? code : undefined,
    }
  } catch {
    return {}
  }
}

// Mirrors of the server's LIMITS; @/lib/validation can't be imported here because it pulls in next/server.
export const DESCRIPTION_MAX_LENGTH = 200
export const NAME_MAX_LENGTH = 100
export const TRANSACTION_DATE_MIN = "2000-01-01"

function toDateInputValue(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`
}

// 365 days, not "same date next year": from a leap day that lands on 1 March, past the server's 366-day window in eastern time zones.
export function transactionDateMax(now = new Date()): string {
  return toDateInputValue(new Date(now.getTime() + 365 * 24 * 60 * 60 * 1000))
}

// An empty date is allowed (the server defaults it to today); YYYY-MM-DD strings compare correctly as text.
export function isTransactionDateOutOfRange(date: string, max = transactionDateMax()): boolean {
  return Boolean(date) && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < TRANSACTION_DATE_MIN || date > max)
}
