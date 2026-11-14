import { useMutation } from "@tanstack/react-query"

export type UnsettledAccountGroup = { id: string; name: string; isMember: boolean }

export type AccountDeletionBlock = { groups: UnsettledAccountGroup[]; hasIndividualBalances: boolean }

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

async function readObject(res: Response): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = await res.json()
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>
  } catch {
    // A non-JSON body (e.g. an error page) still fails with its status.
  }
  return {}
}

async function deleteAccount(): Promise<void> {
  const res = await fetch("/api/me", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ confirm: true }),
  })
  if (res.ok) return

  const data = await readObject(res)
  throw new DeleteAccountError(
    res.status,
    typeof data.code === "string" ? data.code : undefined,
    parseGroups(data.groups),
    data.hasIndividualBalances === true
  )
}

// null when nothing blocks the deletion.
async function checkAccountDeletion(): Promise<AccountDeletionBlock | null> {
  const res = await fetch("/api/me/deletion", { cache: "no-store" })
  const data = await readObject(res)
  if (res.ok) {
    return data.allowed === false
      ? { groups: parseGroups(data.groups), hasIndividualBalances: data.hasIndividualBalances === true }
      : null
  }
  // A server without the route (404 without the JSON "User not found", or 405): the DELETE decides, as before.
  if (res.status === 405 || (res.status === 404 && data.message !== "User not found")) return null
  throw new DeleteAccountError(res.status, undefined, [], false)
}

// Never retried: a deletion that reached the server must not be sent twice blindly.
export function useDeleteAccount() {
  return useMutation({ mutationFn: deleteAccount, retry: false })
}

// Asked fresh on every click rather than cached as a query: a stale answer would offer the wrong view.
export function useAccountDeletionCheck() {
  return useMutation({ mutationFn: checkAccountDeletion, retry: false })
}
