"use client"

import { useState } from "react"
import Link from "next/link"
import { CheckCircle2, Link2, ShieldAlert, XCircle } from "lucide-react"
import { Button } from "@/components/ui/Button"
import { useLanguage } from "@/contexts/LanguageContext"

export type ChatLinkChannel = "telegram" | "whatsapp"
export type ChatLinkStatus = "confirm" | "missing" | "expired" | "taken" | "unavailable"

interface ChatLinkConfirmProps {
  channel: ChatLinkChannel
  status: ChatLinkStatus
  token: string | null
  name: string | null
  handle: string | null
  phoneLast4: string | null
  replacesExisting: boolean
}

type ResultState = "idle" | "linking" | "linked" | ChatLinkStatus | "sessionExpired" | "genericError"

const CHANNEL_LABEL: Record<ChatLinkChannel, string> = { telegram: "Telegram", whatsapp: "WhatsApp" }

function statusFromResponse(status: number): ResultState {
  if (status === 401) return "sessionExpired"
  if (status === 409) return "taken"
  if (status === 400 || status === 410) return "expired"
  if (status === 503) return "unavailable"
  return "genericError"
}

export function ChatLinkConfirm({
  channel,
  status,
  token,
  name,
  handle,
  phoneLast4,
  replacesExisting,
}: ChatLinkConfirmProps) {
  const { t } = useLanguage()
  const [state, setState] = useState<ResultState>(status === "confirm" ? "idle" : status)
  const label = CHANNEL_LABEL[channel]

  const confirm = async () => {
    if (!token) return
    setState("linking")
    try {
      const res = await fetch(`/api/${channel}/link`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      })
      setState(res.ok ? "linked" : statusFromResponse(res.status))
    } catch {
      setState("genericError")
    }
  }

  if (state === "linked") {
    return (
      <Shell icon={<CheckCircle2 className="h-14 w-14 text-emerald-500" />} title={t("linkChat.successTitle", { channel: label })}>
        <p className="text-muted-foreground max-w-sm">{t("linkChat.successBody", { channel: label })}</p>
        <Link href="/dashboard" className="text-primary font-medium hover:underline">
          {t("linkChat.goToDashboard")}
        </Link>
      </Shell>
    )
  }

  if (state !== "idle" && state !== "linking") {
    return (
      <Shell icon={<XCircle className="h-14 w-14 text-red-500" />} title={t("linkChat.failedTitle")}>
        <p className="text-muted-foreground max-w-sm">{t(`linkChat.${state}`, { channel: label })}</p>
      </Shell>
    )
  }

  const identity = [name, handle ? `@${handle}` : null].filter(Boolean).join(" · ")

  return (
    <Shell icon={<Link2 className="h-14 w-14 text-primary" />} title={t("linkChat.confirmTitle", { channel: label })}>
      <div className="w-full max-w-sm rounded-2xl border border-slate-200 dark:border-white/10 bg-white dark:bg-gray-900 p-4 text-left">
        <p className="text-xs uppercase tracking-wide text-muted-foreground">
          {t("linkChat.accountLabel", { channel: label })}
        </p>
        <p className="mt-1 font-semibold break-words">{identity || t("linkChat.unknownAccount")}</p>
        {phoneLast4 && (
          <p className="text-sm text-muted-foreground">{t("linkChat.phoneEnding", { digits: phoneLast4 })}</p>
        )}
      </div>
      <p className="text-sm text-muted-foreground max-w-sm">{t("linkChat.confirmBody")}</p>
      <div className="flex max-w-sm items-start gap-2 rounded-xl bg-amber-50 dark:bg-amber-500/10 p-3 text-left text-sm text-amber-800 dark:text-amber-300">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
        <span>{t("linkChat.warning")}</span>
      </div>
      {replacesExisting && (
        <p className="text-sm text-muted-foreground max-w-sm">{t("linkChat.replaceNote", { channel: label })}</p>
      )}
      <div className="flex w-full max-w-sm flex-col gap-2">
        <Button onClick={confirm} disabled={state === "linking"}>
          {state === "linking" ? t("linkChat.linking") : t("linkChat.confirm")}
        </Button>
        <Link
          href="/dashboard"
          className="inline-flex h-11 items-center justify-center rounded-xl text-sm font-medium text-muted-foreground hover:bg-accent"
        >
          {t("linkChat.cancel")}
        </Link>
      </div>
    </Shell>
  )
}

function Shell({ icon, title, children }: { icon: React.ReactNode; title: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center min-h-screen px-4 pt-20 pb-10 text-center gap-4">
      {icon}
      <h1 className="text-2xl font-bold">{title}</h1>
      {children}
    </div>
  )
}
