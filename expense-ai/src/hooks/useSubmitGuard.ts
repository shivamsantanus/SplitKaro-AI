import { useMemo, useRef } from "react"
import { IDEMPOTENCY_KEY_REUSED, newIdempotencyKey } from "@/lib/api-client"

export function useSubmitGuard() {
  // One key per scope, so retrying a row after trying another row still reuses the first row's key.
  const keysRef = useRef(new Map<string, string>())
  const activeScopeRef = useRef("")
  const inFlightRef = useRef(false)

  return useMemo(
    () => ({
      // null while a submit is in flight: a second click in the same tick lands before React re-renders the button disabled.
      start(scope = ""): string | null {
        if (inFlightRef.current) return null
        inFlightRef.current = true
        activeScopeRef.current = scope
        // The key survives a failed attempt so a retry after a lost response can't save the same thing twice.
        let key = keysRef.current.get(scope)
        if (!key) {
          key = newIdempotencyKey()
          keysRef.current.set(scope, key)
        }
        return key
      },
      finish(succeeded: boolean, code?: string) {
        inFlightRef.current = false
        // A reused-key 422 means an earlier, different submission owns the key; the next attempt needs a fresh one.
        if (succeeded || code === IDEMPOTENCY_KEY_REUSED) keysRef.current.delete(activeScopeRef.current)
      },
      reset() {
        keysRef.current.clear()
      },
    }),
    []
  )
}
