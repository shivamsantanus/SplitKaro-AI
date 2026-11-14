"use client"

import { useState } from "react"
import Link from "next/link"
import { signOut } from "next-auth/react"
import { AlertTriangle, Trash2 } from "lucide-react"
import { Modal } from "@/components/ui/Modal"
import { RupeeSpinner } from "@/components/ui/RupeeSpinner"
import { useLanguage } from "@/contexts/LanguageContext"
import {
  DeleteAccountError,
  useAccountDeletionCheck,
  useDeleteAccount,
  type AccountDeletionBlock,
} from "@/hooks/useDeleteAccount"

export function DeleteAccountSection() {
  const { t } = useLanguage()
  const check = useAccountDeletionCheck()
  const deletion = useDeleteAccount()
  const [open, setOpen] = useState(false)
  const [blocked, setBlocked] = useState<AccountDeletionBlock | null>(null)
  const [error, setError] = useState("")
  const [checkError, setCheckError] = useState("")
  const [signingOut, setSigningOut] = useState(false)

  const busy = deletion.isPending || signingOut

  const leave = () => {
    setSigningOut(true)
    void signOut({ callbackUrl: "/" })
  }

  const close = () => {
    if (busy) return
    setOpen(false)
    setBlocked(null)
    setError("")
  }

  const start = () => {
    if (check.isPending || busy) return
    setCheckError("")
    setError("")
    check.mutate(undefined, {
      onSuccess: (block) => {
        setBlocked(block)
        setOpen(true)
      },
      onError: (failure) => {
        const status = failure instanceof DeleteAccountError ? failure.status : 0
        // The session or the account is already gone (e.g. deleted from another device).
        if (status === 401 || status === 404) leave()
        else setCheckError(t(status === 429 ? "profile.deleteAccount.tooManyAttempts" : "profile.deleteAccount.checkFailed"))
      },
    })
  }

  const confirm = () => {
    setError("")
    deletion.mutate(undefined, {
      onSuccess: leave,
      onError: (failure) => {
        const status = failure instanceof DeleteAccountError ? failure.status : 0
        if (failure instanceof DeleteAccountError && failure.code === "ACCOUNT_UNSETTLED") {
          // A balance changed since the check.
          setBlocked({ groups: failure.groups, hasIndividualBalances: failure.hasIndividualBalances })
        } else if (status === 401 || status === 404) {
          leave()
        } else {
          setError(t(status === 429 ? "profile.deleteAccount.tooManyAttempts" : "profile.deleteAccount.failed"))
        }
      },
    })
  }

  return (
    <>
      <div className="rounded-2xl border border-rose-200 bg-white px-4 py-4 dark:border-rose-900/50 dark:bg-slate-800/60">
        <div className="flex items-center gap-2.5">
          <Trash2 className="h-4 w-4 text-rose-500 dark:text-rose-400" />
          <span className="text-sm font-bold text-slate-700 dark:text-slate-300">{t("profile.deleteAccount.title")}</span>
        </div>
        <p className="mt-1.5 text-xs font-medium text-slate-500 dark:text-slate-400">
          {t("profile.deleteAccount.description")}
        </p>
        <button
          onClick={start}
          disabled={check.isPending}
          className="mt-3 w-full rounded-xl border border-rose-200 px-4 py-2.5 text-sm font-bold text-rose-600 transition-colors hover:bg-rose-50 disabled:opacity-60 dark:border-rose-900/60 dark:text-rose-400 dark:hover:bg-rose-900/20"
        >
          {check.isPending ? (
            <span className="flex items-center justify-center gap-2">
              <RupeeSpinner className="h-4 w-4" />
              {t("profile.deleteAccount.checking")}
            </span>
          ) : (
            t("profile.deleteAccount.button")
          )}
        </button>
        {checkError && <p className="mt-2 text-xs font-semibold text-rose-600 dark:text-rose-400">{checkError}</p>}
      </div>

      <Modal isOpen={open} onClose={close} className="dark:bg-slate-900">
        {blocked ? (
          <div className="space-y-4">
            <div className="flex items-center gap-2.5">
              <AlertTriangle className="h-5 w-5 shrink-0 text-amber-500" />
              <h2 className="text-xl font-extrabold tracking-tight text-slate-900 dark:text-white">
                {t("profile.deleteAccount.unsettledTitle")}
              </h2>
            </div>
            <p className="text-sm font-medium text-slate-600 dark:text-slate-300">{t("profile.deleteAccount.unsettledIntro")}</p>

            {blocked.groups.length > 0 && (
              <ul className="space-y-2">
                {blocked.groups.map((group) => (
                  <li key={group.id}>
                    {group.isMember ? (
                      <Link
                        href={`/groups/${group.id}`}
                        className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3 text-sm font-bold text-slate-900 transition-colors hover:border-primary/30 hover:bg-white dark:border-slate-700 dark:bg-slate-800 dark:text-white dark:hover:bg-slate-700"
                      >
                        <span className="truncate">{group.name}</span>
                        <span className="shrink-0 text-xs font-black uppercase tracking-[0.2em] text-primary">{t("common.open")}</span>
                      </Link>
                    ) : (
                      <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3 text-sm font-bold text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-white">
                        <span className="truncate">{group.name}</span>
                        <span className="ml-1.5 text-xs font-medium text-slate-500 dark:text-slate-400">
                          ({t("profile.deleteAccount.formerGroup")})
                        </span>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}

            {blocked.hasIndividualBalances && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3 dark:border-slate-700 dark:bg-slate-800">
                <p className="text-sm font-medium text-slate-600 dark:text-slate-300">{t("profile.deleteAccount.unsettledIndividual")}</p>
                <Link href="/groups/solo-transactions" className="mt-1.5 inline-block text-sm font-bold text-primary">
                  {t("profile.deleteAccount.openIndividual")}
                </Link>
              </div>
            )}

            <button
              onClick={close}
              className="h-12 w-full rounded-2xl bg-slate-100 text-sm font-bold text-slate-700 transition-colors hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              {t("common.close")}
            </button>
          </div>
        ) : (
          <div className="space-y-4">
            <h2 className="text-xl font-extrabold tracking-tight text-slate-900 dark:text-white">
              {t("profile.deleteAccount.confirmTitle")}
            </h2>
            <div className="space-y-1.5">
              <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">{t("profile.deleteAccount.confirmIntro")}</p>
              <p className="text-sm font-medium text-slate-600 dark:text-slate-300">{t("profile.deleteAccount.confirmEffect")}</p>
            </div>

            {error && <p className="text-sm font-semibold text-rose-600 dark:text-rose-400">{error}</p>}

            <div className="flex flex-col gap-3 pt-2">
              <button
                onClick={confirm}
                disabled={busy}
                className="h-14 w-full rounded-2xl bg-rose-600 text-base font-black text-white shadow-lg shadow-rose-600/20 transition-all hover:bg-rose-700 active:scale-95 disabled:opacity-60"
              >
                {busy ? (
                  <span className="flex items-center justify-center gap-2">
                    <RupeeSpinner className="h-5 w-5" />
                    {t("profile.deleteAccount.deleting")}
                  </span>
                ) : (
                  t("profile.deleteAccount.confirmButton")
                )}
              </button>
              <button
                onClick={close}
                disabled={busy}
                className="h-12 w-full rounded-2xl bg-slate-100 text-sm font-bold text-slate-700 transition-colors hover:bg-slate-200 disabled:opacity-60 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                {t("common.cancel")}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </>
  )
}
