"use client"

import { useEffect, useRef } from "react"
import { usePathname, useRouter } from "next/navigation"
import { useQueryClient } from "@tanstack/react-query"

const RETRY_MIN_MS = 3000
const RETRY_MAX_MS = 60000
const RETRY_JITTER_MS = 1000

export function useRealtimeInvalidation() {
  const queryClient = useQueryClient()
  const router = useRouter()
  const pathname = usePathname()
  const pathnameRef = useRef(pathname)

  useEffect(() => {
    pathnameRef.current = pathname
  }, [pathname])

  useEffect(() => {
    let es: EventSource | null = null
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    let retryDelayMs = RETRY_MIN_MS
    let disposed = false

    const handleUpdate = (event: MessageEvent) => {
      try {
        const payload = JSON.parse(event.data)

        if (payload.type === "GROUP_DELETED" && typeof payload.groupId === "string") {
          queryClient.invalidateQueries({ queryKey: ["groups"] })
          queryClient.invalidateQueries({ queryKey: ["analytics"] })
          queryClient.invalidateQueries({ queryKey: ["activities"] })
          queryClient.invalidateQueries({ queryKey: ["friends"] })
          // The deleted group's detail would refetch into a 404, so leave it instead of invalidating it.
          if (pathnameRef.current === `/groups/${payload.groupId}`) {
            router.replace("/dashboard/groups")
          } else {
            queryClient.removeQueries({ queryKey: ["group", payload.groupId], exact: true })
          }
        } else if (payload.groupId) {
          queryClient.invalidateQueries({ queryKey: ["group", payload.groupId] })
          queryClient.invalidateQueries({ queryKey: ["groups"] })
          queryClient.invalidateQueries({ queryKey: ["analytics"] })
          queryClient.invalidateQueries({ queryKey: ["activities"] })
          queryClient.invalidateQueries({ queryKey: ["friends"] })
        } else if (payload.userId) {
          queryClient.invalidateQueries({ queryKey: ["groups"] })
          queryClient.invalidateQueries({ queryKey: ["analytics"] })
          queryClient.invalidateQueries({ queryKey: ["activities"] })
          queryClient.invalidateQueries({ queryKey: ["friends"] })
          // A counterpart's profile change only reaches their individual payments this way.
          queryClient.invalidateQueries({ queryKey: ["group", "solo-transactions"] })
        }
      } catch {
        // ignore malformed events
      }
    }

    const connect = () => {
      const source = new EventSource("/api/events")
      es = source

      // Events published before the subscribe finished (first load included, since the query read and SUBSCRIBE race) or while reconnecting are lost, so refetch on every connect.
      source.addEventListener("connected", () => {
        retryDelayMs = RETRY_MIN_MS
        queryClient.invalidateQueries({ queryKey: ["group"] })
        queryClient.invalidateQueries({ queryKey: ["groups"] })
        queryClient.invalidateQueries({ queryKey: ["analytics"] })
        queryClient.invalidateQueries({ queryKey: ["activities"] })
        queryClient.invalidateQueries({ queryKey: ["friends"] })
      })

      source.addEventListener("update", handleUpdate)

      // EventSource retries on its own except after a non-200 answer, which leaves it CLOSED for good.
      source.addEventListener("error", () => {
        if (disposed || source.readyState !== EventSource.CLOSED) return
        source.close()
        const delayMs = retryDelayMs + Math.random() * RETRY_JITTER_MS
        retryDelayMs = Math.min(retryDelayMs * 2, RETRY_MAX_MS)
        retryTimer = setTimeout(connect, delayMs)
      })
    }

    connect()

    return () => {
      disposed = true
      clearTimeout(retryTimer)
      es?.close()
    }
  }, [queryClient, router])
}
