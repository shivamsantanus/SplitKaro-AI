import { useMutation } from "@tanstack/react-query"

export type UnsettledAccountGroup = { id: string; name: string; isMember: boolean }

export class DeleteAccountError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    readonly groups: UnsettledAccountGroup[],
    readonly hasIndividualBalances: boolean
  ) {
    super(`Account deletion failed (${status})`)
  }
}

function parseGroups(value: unknown): UnsettledAccountGroup[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return []
    const { id, name, isMember } = item as Record<string, unknown>
    if (typeof id !== "string" || typeof name !== "string") return []
    // isMember was added after groups; a missing flag means the group can be opened.
    return [{ id, name, isMember: isMember !== false }]
  })
}

async function deleteAccount(): Promise<void> {
  const res = await fetch("/api/me", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ confirm: true }),
  })
  if (res.ok) return

  let data: Record<string, unknown> = {}
  try {
    const parsed: unknown = await res.json()
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) data = parsed as Record<string, unknown>
  } catch {
    // A non-JSON error page still fails with its status.
  }
  throw new DeleteAccountError(
    res.status,
    typeof data.code === "string" ? data.code : undefined,
    parseGroups(data.groups),
    data.hasIndividualBalances === true
  )
}

// Never retried: a deletion that reached the server must not be sent twice blindly.
export function useDeleteAccount() {
  return useMutation({ mutationFn: deleteAccount, retry: false })
}
