"use client"

import { useEffect } from "react"
import { useQueryClient } from "@tanstack/react-query"

export function useRealtimeInvalidation() {
  const queryClient = useQueryClient()

  useEffect(() => {
    const es = new EventSource("/api/events")

    es.addEventListener("update", (event: MessageEvent) => {
      try {
        const payload = JSON.parse(event.data)

        if (payload.groupId) {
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
    })

    return () => es.close()
  }, [queryClient])
}
