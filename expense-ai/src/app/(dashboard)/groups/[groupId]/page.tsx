"use client"

import { useState, useEffect, useCallback, useRef } from "react"
import { useRouter, useParams } from "next/navigation"
import { useSession } from "next-auth/react"
import { useQueryClient } from "@tanstack/react-query"
import { useGroupDetailQuery } from "@/hooks/queries/useGroupDetail"
import { useFriendsQuery } from "@/hooks/queries/useFriends"
import { useRealtimeInvalidation } from "@/hooks/useRealtimeInvalidation"
import { Button } from "@/components/ui/Button"
import { Input } from "@/components/ui/Input"
import { Card } from "@/components/ui/Card"
import { Modal } from "@/components/ui/Modal"
import { Toast } from "@/components/ui/Toast"
import { PaymentConfirmModal } from "@/components/ui/PaymentConfirmModal"
import { RupeeSpinner } from "@/components/ui/RupeeSpinner"
import { EXPENSE_CATEGORIES, getExpenseCategoryIconName, getExpenseCategoryLabel, inferExpenseCategory } from "@/lib/expense-categories"
import { formatCurrency } from "@/lib/currency"
import { UpiPickerSheet } from "@/components/ui/UpiPickerSheet"
import { useToast } from "@/hooks/useToast"
import { useLanguage } from "@/contexts/LanguageContext"
import { usePaymentReturn, savePendingPayment } from "@/hooks/usePaymentReturn"
import { DESCRIPTION_MAX_LENGTH, IDEMPOTENCY_KEY_REUSED, NAME_MAX_LENGTH, TRANSACTION_DATE_MIN, createRequestHeaders, readApiError, transactionDateMax } from "@/lib/api-client"
import { useSubmitGuard } from "@/hooks/useSubmitGuard"
import type { PendingPayment } from "@/hooks/usePaymentReturn"
import {
  ArrowLeft,
  Settings,
  Send,
  Mic,
  MicOff,
  Plus,
  Sparkles,
  Check,
  UtensilsCrossed,
  Bus,
  Clock,
  ChevronRight,
  ChevronDown,
  Pencil,
  Film,
  HeartPulse,
  Home,
  Receipt,
  ShieldCheck,
  ShoppingBag,
  Trash2,
  Undo2,
  Briefcase,
  User,
  UserMinus,
  Wallet
} from "lucide-react"

type SpeechRecognitionAlternative = {
  transcript: string;
};

type SpeechRecognitionResult = {
  isFinal: boolean;
  0: SpeechRecognitionAlternative;
};

type SpeechRecognitionEvent = Event & {
  results: ArrayLike<SpeechRecognitionResult>;
};

type BrowserSpeechRecognition = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((event: Event) => void) | null;
  onresult: ((event: SpeechRecognitionEvent) => void) | null;
  start: () => void;
  stop: () => void;
};

type BrowserSpeechRecognitionConstructor = new () => BrowserSpeechRecognition;

const MAX_PARSE_MESSAGE_LENGTH = 1000;
// The server rounds balances to paise, so anything from half a paisa up is a real row the user must be able to settle.
const BALANCE_EPSILON = 0.005;

type FriendOption = {
  id: string;
  name: string | null;
  email: string;
};

function CategoryIcon({ category, className }: { category: string; className?: string }) {
  const iconName = getExpenseCategoryIconName(category)

  switch (iconName) {
    case "food":
      return <UtensilsCrossed className={className} />
    case "transport":
      return <Bus className={className} />
    case "groceries":
      return <ShoppingBag className={className} />
    case "entertainment":
      return <Film className={className} />
    case "travel":
      return <Briefcase className={className} />
    case "rent":
      return <Home className={className} />
    case "shopping":
      return <ShoppingBag className={className} />
    case "bills":
      return <Receipt className={className} />
    case "health":
      return <HeartPulse className={className} />
    default:
      return <Wallet className={className} />
  }
}

export default function GroupDetailPage() {
  type PendingAction =
    | {
        kind: "remove-member";
        memberId: string;
        title: string;
        message: string;
        confirmLabel: string;
      }
    | {
        kind: "leave-group";
        title: string;
        message: string;
        confirmLabel: string;
      }
    | {
        kind: "undo-settlement";
        settlementId: string;
        title: string;
        message: string;
        confirmLabel: string;
      };

  const router = useRouter()
  const params = useParams()
  const { data: session } = useSession()
  const queryClient = useQueryClient()
  const groupId = params.groupId as string
  const isSoloGroup = groupId === "solo-transactions"

  useRealtimeInvalidation()
  const { data: group, isLoading: loading, error: groupError } = useGroupDetailQuery(groupId)
  const [message, setMessage] = useState("")
  const [showExpenseModal, setShowExpenseModal] = useState(false)
  const [showMemberModal, setShowMemberModal] = useState(false)
  const { data: friendsRaw = [], isLoading: loadingFriends } = useFriendsQuery(showMemberModal && !isSoloGroup)
  const friends = friendsRaw as FriendOption[]
  const groupData = group as any
  const [amount, setAmount] = useState("")
  const [description, setDescription] = useState("")
  const [expenseCategory, setExpenseCategory] = useState("OTHER")
  const [targetEmail, setTargetEmail] = useState("")
  const [selectedMemberEmails, setSelectedMemberEmails] = useState<string[]>([])
  const [paidByUserId, setPaidByUserId] = useState("")
  const [isSaving, setIsSaving] = useState(false)
  const [isAddingMember, setIsAddingMember] = useState(false)
  const [memberError, setMemberError] = useState("")
  const [isParsing, setIsParsing] = useState(false)
  const [editingExpenseId, setEditingExpenseId] = useState<string | null>(null)

  const [showSettingsModal, setShowSettingsModal] = useState(false)
  const [editGroupName, setEditGroupName] = useState("")
  const [editSimplifyDebts, setEditSimplifyDebts] = useState(false)

  useEffect(() => {
    if (group) {
      setEditGroupName(group.name ?? "")
      setEditSimplifyDebts(Boolean(group.simplifyDebts))
    }
  }, [group])
  
  // Custom Delete Modals
  const [deleteExpenseId, setDeleteExpenseId] = useState<string | null>(null)
  const [showDeleteGroupConfirm, setShowDeleteGroupConfirm] = useState(false)
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null)
  const [notice, setNotice] = useState<{ title: string; message: string } | null>(null)

  // Advanced Splitting State
  const [splitMode, setSplitMode] = useState<"equal" | "custom">("equal")
  const [activeSplitMembers, setActiveSplitMembers] = useState<string[]>([])
  const [customSplits, setCustomSplits] = useState<Record<string, string>>({})
  const [expenseDate, setExpenseDate] = useState(() => {
    const d = new Date()
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
  })

  // Settlements State
  const [showInsights, setShowInsights] = useState(false)
  const [showWhoOwes, setShowWhoOwes] = useState(false)
  const [showSettleModal, setShowSettleModal] = useState(false)
  const [settlePayerId, setSettlePayerId] = useState("")
  const [settleReceiverId, setSettleReceiverId] = useState("")
  const [settleAmount, setSettleAmount] = useState("")
  const [settleCounterpartyName, setSettleCounterpartyName] = useState("")
  const [settleFormerCap, setSettleFormerCap] = useState<number | null>(null)
  const [isListening, setIsListening] = useState(false)

  // Guest ("placeholder") members
  const [guestName, setGuestName] = useState("")
  const [guestNames, setGuestNames] = useState<string[]>([])
  const [isAddingGuest, setIsAddingGuest] = useState(false)
  const [guestError, setGuestError] = useState("")
  const [manageGuest, setManageGuest] = useState<{ memberId: string; name: string } | null>(null)
  const [guestBalances, setGuestBalances] = useState<{ userId: string; name: string; amount: number; isFormerMember?: boolean }[] | null>(null)
  const [loadingGuestBalances, setLoadingGuestBalances] = useState(false)
  const [settlingGuestBalanceId, setSettlingGuestBalanceId] = useState<string | null>(null)

  // UPI / payment-return
  const { toast, showToast, dismissToast } = useToast()
  const { t } = useLanguage()
  const [pendingPayment, setPendingPayment] = useState<PendingPayment | null>(null)
  usePaymentReturn((payment) => setPendingPayment(payment))
  const [upiPickerOpen, setUpiPickerOpen] = useState(false)
  const [upiTarget, setUpiTarget] = useState<{
    upiId: string; receiverName: string; receiverId: string; amount: number; groupName: string
  } | null>(null)
  const [expandedExpenseId, setExpandedExpenseId] = useState<string | null>(null)
  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null)
  const transcriptRef = useRef("")
  const hadErrorRef = useRef(false)
  const expenseGuard = useSubmitGuard()
  const settleGuard = useSubmitGuard()
  const memberGuard = useSubmitGuard()
  const guestGuard = useSubmitGuard()
  const guestSettleGuard = useSubmitGuard()

  // Each opening of a form is a new logical submission; retries while it stays open reuse the key.
  useEffect(() => {
    if (showExpenseModal) expenseGuard.reset()
  }, [showExpenseModal, expenseGuard])

  useEffect(() => {
    if (showSettleModal) settleGuard.reset()
  }, [showSettleModal, settleGuard])

  const applyParsedSuggestion = useCallback((suggestion: {
    amount: number;
    description: string;
    paidByUserId?: string;
    splitMode?: "equal" | "custom";
    activeSplitMembers?: string[];
    customSplits?: Record<string, number>;
  }) => {
    setAmount(suggestion.amount.toString())
    setDescription(suggestion.description)
    setExpenseCategory(inferExpenseCategory(suggestion.description))
    setPaidByUserId(suggestion.paidByUserId || "")
    setSplitMode(suggestion.splitMode === "custom" ? "custom" : "equal")
    setActiveSplitMembers(
      suggestion.activeSplitMembers && suggestion.activeSplitMembers.length > 0
        ? suggestion.activeSplitMembers
        : group?.members.map((member: any) => member.userId) || []
    )
    setCustomSplits(
      Object.fromEntries(
        Object.entries(suggestion.customSplits || {}).map(([userId, splitAmount]) => [userId, splitAmount.toString()])
      )
    )
    setMessage("")
    // A parsed message is always a new expense; a leftover edit id would make Save overwrite it.
    setEditingExpenseId(null)
    const d = new Date()
    setExpenseDate(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`)
    setShowExpenseModal(true)
  }, [group?.members])

  const invalidateGroup = () =>
    queryClient.invalidateQueries({ queryKey: ["group", groupId] })

  useEffect(() => {
    if (groupError) router.push("/dashboard")
  }, [groupError, router])

  useEffect(() => {
    if (showMemberModal) {
      return
    }

    setTargetEmail("")
    setSelectedMemberEmails([])
    setMemberError("")
    memberGuard.reset()
    guestGuard.reset()
  }, [showMemberModal, memberGuard, guestGuard])

  const handleUpdateGroup = async () => {
    if (!editGroupName.trim()) return;
    setIsSaving(true);
    try {
      const response = await fetch(`/api/groups/${groupId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: editGroupName, simplifyDebts: editSimplifyDebts }),
      });
      if (response.ok) {
        setShowSettingsModal(false);
        invalidateGroup();
      } else {
        const { message } = await readApiError(response)
        setNotice({ title: t("groupDetail.errors.updateGroupTitle"), message: message || t("groupDetail.errors.updateGroup") })
      }
    } catch {
      setNotice({ title: t("groupDetail.errors.networkTitle"), message: t("common.connectionError") })
    } finally {
      setIsSaving(false);
    }
  }

  const handleDeleteGroup = () => setShowDeleteGroupConfirm(true)

  // A refused delete/leave/remove must leave the rows that block it on screen: refetch, and open the other-members list.
  const revealOpenBalances = (closeSettings: boolean) => {
    invalidateGroup()
    setShowWhoOwes(true)
    if (closeSettings) setShowSettingsModal(false)
  }

  const confirmDeleteGroup = async () => {
    setIsSaving(true);
    try {
      const response = await fetch(`/api/groups/${groupId}`, {
        method: "DELETE",
      });
      if (response.ok) {
        router.push("/dashboard/groups");
      } else {
        const { message, code } = await readApiError(response)
        if (code === "GROUP_UNSETTLED") revealOpenBalances(true)
        setNotice({
          title: t("groupDetail.errors.deleteGroupTitle"),
          message: code === "GROUP_UNSETTLED" ? t("groupDetail.errors.groupUnsettled") : message || t("groupDetail.errors.deleteGroup"),
        })
      }
    } catch {
      setNotice({ title: t("groupDetail.errors.networkTitle"), message: t("common.connectionError") })
    } finally {
      setIsSaving(false);
      setShowDeleteGroupConfirm(false);
    }
  }

  const handleArchiveGroup = async () => {
    setIsSaving(true);
    try {
      const response = await fetch(`/api/groups/${groupId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isArchived: true }),
      });
      if (response.ok) {
        router.push("/dashboard/groups");
      } else {
        const { message } = await readApiError(response)
        setNotice({ title: t("groupDetail.errors.archiveGroupTitle"), message: message || t("groupDetail.errors.archiveGroup") })
      }
    } catch {
      setNotice({ title: t("groupDetail.errors.networkTitle"), message: t("common.connectionError") })
    } finally {
      setIsSaving(false);
    }
  }

  const handlePromoteMember = async (memberId: string) => {
    setIsSaving(true)
    try {
      const response = await fetch(`/api/groups/${groupId}/members/${memberId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role: "ADMIN" }),
      })

      if (response.ok) {
        invalidateGroup()
      } else {
        const { message } = await readApiError(response)
        setNotice({ title: t("groupDetail.errors.updateRoleTitle"), message: message || t("groupDetail.errors.updateRole") })
      }
    } catch {
      setNotice({ title: t("groupDetail.errors.networkTitle"), message: t("common.connectionError") })
    } finally {
      setIsSaving(false)
    }
  }

  const handleRemoveMember = async (memberId: string) => {
    setIsSaving(true)
    try {
      const response = await fetch(`/api/groups/${groupId}/members/${memberId}`, {
        method: "DELETE",
      })

      if (response.ok) {
        invalidateGroup()
      } else {
        const { message, code } = await readApiError(response)
        if (code === "MEMBER_UNSETTLED") revealOpenBalances(false)
        setNotice({ title: t("groupDetail.errors.removeMemberTitle"), message: message || t("groupDetail.errors.removeMember") })
      }
    } catch {
      setNotice({ title: t("groupDetail.errors.networkTitle"), message: t("common.connectionError") })
    } finally {
      setIsSaving(false)
    }
  }

  const handleLeaveGroup = async () => {
    setIsSaving(true)
    try {
      const response = await fetch(`/api/groups/${groupId}/leave`, {
        method: "POST",
      })

      if (response.ok) {
        router.push("/dashboard/groups")
      } else {
        const { message, code } = await readApiError(response)
        if (code === "MEMBER_UNSETTLED") revealOpenBalances(false)
        setNotice({ title: t("groupDetail.errors.leaveGroupTitle"), message: message || t("groupDetail.errors.leaveGroup") })
      }
    } catch {
      setNotice({ title: t("groupDetail.errors.networkTitle"), message: t("common.connectionError") })
    } finally {
      setIsSaving(false)
    }
  }

  const handleUndoSettlement = async (settlementId: string) => {
    setIsSaving(true)
    try {
      const response = await fetch(`/api/settlements/${settlementId}`, { method: "DELETE" })
      invalidateGroup()
      // 404 means a retried or concurrent undo already removed it, which is what the user wanted.
      if (!response.ok && response.status !== 404) {
        const { message } = await readApiError(response)
        setNotice({ title: t("groupDetail.errors.undoPaymentTitle"), message: message || t("groupDetail.errors.undoPayment") })
      }
    } catch {
      setNotice({ title: t("groupDetail.errors.networkTitle"), message: t("common.connectionError") })
    } finally {
      setIsSaving(false)
    }
  }

  const confirmPendingAction = async () => {
    if (!pendingAction) {
      return
    }

    const action = pendingAction
    setPendingAction(null)

    if (action.kind === "remove-member") {
      await handleRemoveMember(action.memberId)
      return
    }

    if (action.kind === "leave-group") {
      await handleLeaveGroup()
      return
    }

    if (action.kind === "undo-settlement") {
      await handleUndoSettlement(action.settlementId)
    }
  }

  const settleErrorMessage = (code: string | undefined, message: string | undefined) => {
    if (code === IDEMPOTENCY_KEY_REUSED) return t("common.alreadySubmitted")
    if (code === "FORMER_MEMBER_SETTLEMENT_TOO_LARGE") return t("groupDetail.errors.formerMemberTooLarge")
    if (code === "FORMER_MEMBER_SETTLEMENT_DIRECTION") return t("groupDetail.errors.formerMemberDirection")
    return message || t("groupDetail.errors.settle")
  }

  const handleSettleUp = async () => {
    if (!settleAmount || parseFloat(settleAmount) <= 0) return;
    const amount = parseFloat(settleAmount);
    const currentUserId = (session?.user as any)?.id as string;
    const idempotencyKey = settleGuard.start()
    if (!idempotencyKey) return
    setIsSaving(true);
    let succeeded = false
    let errorCode: string | undefined
    try {
      const response = await fetch("/api/settlements", {
        method: "POST",
        headers: createRequestHeaders(idempotencyKey),
        body: JSON.stringify({
          amount,
          groupId: isSoloGroup ? null : groupId,
          payerId: settlePayerId,
          receiverId: settleReceiverId,
        }),
      });
      if (response.ok) {
        succeeded = true
        const newSettlement = await response.json();

        // Cancel any in-flight refetches before the optimistic update
        await queryClient.cancelQueries({ queryKey: ["group", groupId] });

        // Immediately apply the confirmed settlement to the cache so the UI
        // updates without waiting for the background refetch to complete.
        queryClient.setQueryData(["group", groupId], (old: any) => {
          if (!old) return old;

          const updatedDebts = old.debts
            .map((debt: any) => {
              if (settlePayerId === currentUserId && debt.userId === settleReceiverId) {
                // Current user paid — amount they owe decreases (or owed increases)
                return { ...debt, amount: debt.amount + amount };
              }
              if (settleReceiverId === currentUserId && debt.userId === settlePayerId) {
                // Current user received — amount owed to them decreases
                return { ...debt, amount: debt.amount - amount };
              }
              return debt;
            })
            .filter((debt: any) => Math.abs(debt.amount) >= BALANCE_EPSILON);

          return {
            ...old,
            settlements: [newSettlement, ...old.settlements],
            debts: updatedDebts,
          };
        });

        setShowSettleModal(false);
        setSettleAmount("");
        // Background refetch to sync debts that involve simplifyDebts recalculation
        invalidateGroup();
      } else {
        const { message, code } = await readApiError(response)
        errorCode = code
        setNotice({ title: t("groupDetail.errors.settleTitle"), message: settleErrorMessage(code, message) })
      }
    } catch {
      setNotice({ title: t("groupDetail.errors.networkTitle"), message: t("common.connectionError") })
    } finally {
      settleGuard.finish(succeeded, errorCode)
      setIsSaving(false);
    }
  }

  const openSettleModal = (debt: any) => {
    const currentUserId = (session?.user as any)?.id as string
    setSettleCounterpartyName(debt.name || t("groupDetail.someone"))
    // Someone who left can only be settled up to the balance shown; the server enforces the same cap.
    const isFormer = debt.isFormerMember === true && !group?.members.some((m: { userId: string }) => m.userId === debt.userId)
    setSettleFormerCap(isFormer ? Math.abs(debt.amount) : null)

    if (debt.amount > 0) {
      // They owe me — I'm receiving; use the manual settle modal
      setSettlePayerId(debt.userId)
      setSettleReceiverId(currentUserId)
      setSettleAmount(debt.amount.toString())
      setShowSettleModal(true)
      return
    }

    // I owe them — try UPI flow first
    const amount = Math.abs(debt.amount)
    const receiverMember = group?.members.find((m: any) => m.userId === debt.userId)
    const receiverIsPlaceholder = Boolean(receiverMember?.user?.isPlaceholder)
    const receiverUpiId  = receiverMember?.user?.upiId as string | undefined
    const receiverName   = (receiverMember?.user?.name as string | undefined) || debt.name || "them"

    // Guests have no account and can never receive via UPI — always settle manually.
    // A former member has no member row, so there is no UPI ID to look up and nothing to warn about.
    if (receiverIsPlaceholder || !receiverUpiId) {
      if (!receiverIsPlaceholder && !debt.isFormerMember) {
        showToast(t("groupDetail.upiUnavailable"), "info")
      }
      // Fall back to manual settle
      setSettlePayerId(currentUserId)
      setSettleReceiverId(debt.userId)
      setSettleAmount(amount.toString())
      setShowSettleModal(true)
      return
    }

    // Show UPI pay sheet
    setUpiTarget({
      upiId: receiverUpiId,
      receiverName,
      receiverId: debt.userId,
      amount,
      groupName: group?.name || "the group",
    })
    setUpiPickerOpen(true)
  }

  const handleUpiPay = (url: string) => {
    if (!upiTarget) return
    const currentUserId = (session?.user as any)?.id as string
    savePendingPayment({
      amount: upiTarget.amount,
      payerId: currentUserId,
      receiverId: upiTarget.receiverId,
      receiverName: upiTarget.receiverName,
      groupId: isSoloGroup ? "" : (groupId as string),
      groupName: upiTarget.groupName,
    })
    setUpiPickerOpen(false)
    window.location.href = url
  }

  const handleAlreadyPaid = () => {
    if (!upiTarget) return
    const currentUserId = (session?.user as any)?.id as string
    setUpiPickerOpen(false)
    setSettleFormerCap(null)
    setSettleCounterpartyName(upiTarget.receiverName)
    setSettlePayerId(currentUserId)
    setSettleReceiverId(upiTarget.receiverId)
    setSettleAmount(upiTarget.amount.toString())
    setShowSettleModal(true)
  }

  const handleSendMessage = useCallback(async (rawMessage?: string) => {
    const input = (rawMessage ?? message).trim()
    if (!input) return;
    // Voice transcripts skip the input's maxLength, so the server's cap is checked here too.
    if (input.length > MAX_PARSE_MESSAGE_LENGTH) {
      setNotice({ title: t("aiParse.title"), message: t("aiParse.tooLong", { max: MAX_PARSE_MESSAGE_LENGTH }) })
      return
    }
    setIsParsing(true);

    try {
      const response = await fetch(`/api/groups/${groupId}/parse`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: input }),
      });

      const data = response.ok ? await response.json() : null;

      if (data?.suggestion) {
        applyParsedSuggestion(data.suggestion);
      } else {
        let limitCode: unknown = null
        if (response.status === 429) {
          try {
            limitCode = (await response.json())?.code
          } catch {}
        }
        const reason =
          response.status === 403 ? "aiParse.notMember"
          : response.status === 429 ? (limitCode === "daily_limit" ? "aiParse.dailyLimit" : "aiParse.rateLimited")
          : response.status === 400 ? "aiParse.noAmount"
          : "aiParse.unavailable"
        setNotice({ title: t("aiParse.title"), message: t(reason) })
      }
    } catch {
      setNotice({ title: t("aiParse.networkTitle"), message: t("aiParse.network") })
    } finally {
      setIsParsing(false);
    }
  }, [applyParsedSuggestion, groupId, message, t])

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop()
    }
  }, [recognitionRef])

  const handleVoiceInput = () => {
    if (typeof window === "undefined") {
      return
    }

    const recognitionApi = (window as Window & {
      SpeechRecognition?: BrowserSpeechRecognitionConstructor;
      webkitSpeechRecognition?: BrowserSpeechRecognitionConstructor;
    }).SpeechRecognition || (window as Window & {
      SpeechRecognition?: BrowserSpeechRecognitionConstructor;
      webkitSpeechRecognition?: BrowserSpeechRecognitionConstructor;
    }).webkitSpeechRecognition

    if (!recognitionApi) {
      setNotice({
        title: "Voice Not Supported",
        message: "Your browser does not support speech recognition here yet. Please use Chrome or Edge for the mic input.",
      })
      return
    }

    if (isListening && recognitionRef.current) {
      recognitionRef.current.stop()
      return
    }

    const recognition = new recognitionApi()
    recognition.continuous = true
    recognition.interimResults = true
    recognition.lang = "en-IN"

    recognition.onstart = () => {
      setIsListening(true)
      setMessage("")
      transcriptRef.current = ""
      hadErrorRef.current = false
    }

    recognition.onend = () => {
      setIsListening(false)
      recognitionRef.current = null
      if (!hadErrorRef.current) {
        const text = transcriptRef.current.trim()
        if (text) void handleSendMessage(text)
      }
    }

    recognition.onerror = (event: Event) => {
      const { error } = event as Event & { error: string }
      hadErrorRef.current = true
      setIsListening(false)
      recognitionRef.current = null
      // "aborted" fires when recognition.stop() is called programmatically — not a real error
      // "no-speech" means the user just didn’t speak — also not worth alarming about
      if (error === "aborted" || error === "no-speech") return
      if (error === "not-allowed") {
        setNotice({
          title: "Mic Permission Required",
          message: "Please allow microphone access in your browser settings and try again.",
        })
      } else {
        setNotice({
          title: "Mic Error",
          message: "We couldn’t capture your voice just now. Please try again.",
        })
      }
    }

    recognition.onresult = (event) => {
      let final = ""
      let interim = ""
      for (let i = 0; i < event.results.length; i++) {
        if (event.results[i].isFinal) {
          final += event.results[i][0]?.transcript ?? ""
        } else {
          interim += event.results[i][0]?.transcript ?? ""
        }
      }
      transcriptRef.current = final
      setMessage(final + interim)
    }

    recognitionRef.current = recognition
    recognition.start()
  }

  const handleAddExpense = async () => {
    if (!amount || !description) return

    if (activeSplitMembers.length === 0) {
       setNotice({ title: t("groupDetail.errors.saveExpenseTitle"), message: t("groupDetail.errors.selectSplitMember") })
       return
    }

    let splitsToSave: any[] = [];
    const parsedAmount = parseFloat(amount);

    if (splitMode === "equal") {
       const splitAmount = parsedAmount / activeSplitMembers.length;
       splitsToSave = activeSplitMembers.map(userId => ({ userId, amount: splitAmount }));
    } else {
       splitsToSave = activeSplitMembers.map(userId => ({
           userId,
           amount: parseFloat(customSplits[userId] || "0")
       }));
       const totalCustom = splitsToSave.reduce((sum, s) => sum + s.amount, 0);
       if (Math.abs(totalCustom - parsedAmount) > 0.1) {
          setNotice({
            title: t("groupDetail.errors.splitMismatchTitle"),
            message: t("groupDetail.addExpenseModal.splitMismatch", { totalEntered: totalCustom.toFixed(2), amount: parsedAmount.toFixed(2) }),
          })
          return;
       }
    }

    const idempotencyKey = expenseGuard.start()
    if (!idempotencyKey) return
    setIsSaving(true)
    let succeeded = false
    let errorCode: string | undefined

    try {
      const url = editingExpenseId ? `/api/expenses/${editingExpenseId}` : "/api/expenses"
      const method = editingExpenseId ? "PUT" : "POST"

      const response = await fetch(url, {
        method,
        headers: editingExpenseId ? { "Content-Type": "application/json" } : createRequestHeaders(idempotencyKey),
        body: JSON.stringify({
          amount: parsedAmount,
          description,
          category: expenseCategory,
          groupId,
          paidById: paidByUserId || undefined,
          transactionDate: expenseDate,
          splits: splitsToSave,
        }),
      })

      if (response.ok) {
        succeeded = true
        const savedExpense = await response.json();
        const currentUserId = (session?.user as any)?.id as string;
        const payerId = paidByUserId || currentUserId;
        const payerMember = (group as any).members.find((m: any) => m.userId === payerId);

        // Cancel any in-flight refetches before the optimistic update
        await queryClient.cancelQueries({ queryKey: ["group", groupId] });

        // Build the full expense shape the component expects so the list
        // updates the instant the modal closes, without waiting for the refetch.
        const fullExpense = {
          ...savedExpense,
          payer: { name: payerMember?.user?.name || "You" },
          splits: splitsToSave.map((s: any) => {
            const member = (group as any).members.find((m: any) => m.userId === s.userId);
            return {
              id: `opt-${s.userId}`,
              amount: s.amount,
              expenseId: savedExpense.id,
              userId: s.userId,
              user: { name: member?.user?.name || "Unknown" },
            };
          }),
        };

        queryClient.setQueryData(["group", groupId], (old: any) => {
          if (!old) return old;
          if (editingExpenseId) {
            return {
              ...old,
              expenses: old.expenses.map((e: any) =>
                e.id === editingExpenseId ? fullExpense : e
              ),
            };
          }
          return { ...old, expenses: [fullExpense, ...old.expenses] };
        });

        setAmount("")
        setDescription("")
        setExpenseCategory("OTHER")
        setPaidByUserId("")
        setEditingExpenseId(null)
        setExpenseDate(() => {
          const d = new Date()
          return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
        })
        setShowExpenseModal(false)
        // Background refetch so debts are recalculated from the real server data
        invalidateGroup()
      } else {
        const { message, code } = await readApiError(response)
        errorCode = code
        setNotice({ title: t("groupDetail.errors.saveExpenseTitle"), message: code === IDEMPOTENCY_KEY_REUSED ? t("common.alreadySubmitted") : message || t("groupDetail.errors.saveExpense") })
        // A 409 (someone in it left) or 404 (deleted meanwhile) means the cached list is stale; a 422 means an earlier attempt was saved.
        if (response.status === 404 || response.status === 409 || code === IDEMPOTENCY_KEY_REUSED) invalidateGroup()
      }
    } catch {
      setNotice({ title: t("groupDetail.errors.networkTitle"), message: t("common.connectionError") })
    } finally {
      expenseGuard.finish(succeeded, errorCode)
      setIsSaving(false)
    }
  }

  const handleDeleteExpense = (expenseId: string) => {
    setDeleteExpenseId(expenseId);
  }

  const confirmDeleteExpense = async () => {
    if (!deleteExpenseId) return;
    const expenseIdToDelete = deleteExpenseId;

    // Cancel any in-flight refetches — they would overwrite the optimistic remove
    await queryClient.cancelQueries({ queryKey: ["group", groupId] });

    // Close the confirm modal and remove from the list immediately.
    setDeleteExpenseId(null);
    queryClient.setQueryData(["group", groupId], (old: any) => {
      if (!old) return old;
      return { ...old, expenses: old.expenses.filter((e: any) => e.id !== expenseIdToDelete) };
    });

    try {
      const response = await fetch(`/api/expenses/${expenseIdToDelete}`, { method: "DELETE" });
      // Refresh debts on success; restore list on failure — cache is cleared before this response arrives
      invalidateGroup();
      // 404 means a concurrent delete already removed it, which is what the user wanted.
      if (!response.ok && response.status !== 404) {
        const { message } = await readApiError(response)
        setNotice({ title: t("groupDetail.errors.deleteExpenseTitle"), message: message || t("groupDetail.errors.deleteExpense") })
      }
    } catch {
      invalidateGroup();
      setNotice({ title: t("groupDetail.errors.networkTitle"), message: t("common.connectionError") })
    }
  }

  const handleAddMember = async () => {
    const emails = Array.from(
      new Set(
        [
          ...selectedMemberEmails,
          ...(targetEmail.trim() ? [targetEmail.trim()] : []),
        ].map((email) => email.toLowerCase())
      )
    )

    if (emails.length === 0) return
    const idempotencyKey = memberGuard.start()
    if (!idempotencyKey) return
    setIsAddingMember(true)
    setMemberError("")
    let succeeded = false
    let errorCode: string | undefined

    try {
      const response = await fetch(`/api/groups/${groupId}/members`, {
        method: "POST",
        headers: createRequestHeaders(idempotencyKey),
        body: JSON.stringify({ emails }),
      })

      const data = await response.json().catch(() => ({}))

      if (response.ok) {
        succeeded = true
        setTargetEmail("")
        setSelectedMemberEmails([])
        setShowMemberModal(false)
        invalidateGroup()
      } else {
        // The server only words the error in the plural when several addresses were sent, so name the failing ones then.
        const failedEmails = emails.length > 1 && Array.isArray(data.emails) && data.emails.length > 0 ?`: ${data.emails.join(", ")}` : ""
        errorCode = typeof data.code === "string" ? data.code : undefined
        setMemberError(
          errorCode === IDEMPOTENCY_KEY_REUSED
            ? t("common.alreadySubmitted")
            : (typeof data.message === "string" && data.message ? data.message : t("groupDetail.errors.addMember")) + failedEmails
        )
        if (errorCode === IDEMPOTENCY_KEY_REUSED) invalidateGroup()
      }
    } catch {
      setMemberError(t("common.connectionError"))
    } finally {
      memberGuard.finish(succeeded, errorCode)
      setIsAddingMember(false)
    }
  }

  const queueGuestName = () => {
    const name = guestName.trim()
    if (!name) return
    setGuestNames((current) => [...current, name])
    setGuestName("")
    setGuestError("")
  }

  const resetGuestForm = () => {
    setGuestName("")
    setGuestNames([])
    setGuestError("")
  }

  const handleAddGuest = async () => {
    // Include a name still sitting in the input so the user needn't press "Add"
    // before submitting.
    const names = [...guestNames, ...(guestName.trim() ? [guestName.trim()] : [])]
    if (names.length === 0) return
    const idempotencyKey = guestGuard.start()
    if (!idempotencyKey) return
    setIsAddingGuest(true)
    setGuestError("")
    let succeeded = false
    let errorCode: string | undefined

    try {
      const response = await fetch(`/api/groups/${groupId}/members/placeholder`, {
        method: "POST",
        headers: createRequestHeaders(idempotencyKey),
        body: JSON.stringify({ names }),
      })

      if (response.ok) {
        succeeded = true
        resetGuestForm()
        setShowMemberModal(false)
        invalidateGroup()
      } else {
        const { message, code } = await readApiError(response)
        errorCode = code
        setGuestError(code === IDEMPOTENCY_KEY_REUSED ? t("common.alreadySubmitted") : message || t("groupDetail.errors.addGuests"))
        if (code === IDEMPOTENCY_KEY_REUSED) invalidateGroup()
      }
    } catch {
      setGuestError(t("common.connectionError"))
    } finally {
      guestGuard.finish(succeeded, errorCode)
      setIsAddingGuest(false)
    }
  }

  const loadGuestBalances = async (memberId: string) => {
    setLoadingGuestBalances(true)
    try {
      const response = await fetch(`/api/groups/${groupId}/members/${memberId}/balances`)
      if (response.ok) {
        const data = await response.json()
        setGuestBalances(data.balances || [])
      } else {
        setGuestBalances([])
        const { message } = await readApiError(response)
        setNotice({ title: t("groupDetail.errors.loadBalancesTitle"), message: message || t("groupDetail.errors.loadBalances") })
      }
    } catch {
      setGuestBalances([])
      setNotice({ title: t("groupDetail.errors.networkTitle"), message: t("common.connectionError") })
    } finally {
      setLoadingGuestBalances(false)
    }
  }

  const openManageGuest = (memberId: string, name: string) => {
    guestSettleGuard.reset()
    setManageGuest({ memberId, name })
    setGuestBalances(null)
    loadGuestBalances(memberId)
  }

  const handleSettleGuestBalance = async (balance: { userId: string; amount: number }) => {
    if (!manageGuest) return
    const amount = Math.abs(balance.amount)
    if (amount <= 0) return

    // amount > 0 => counterparty owes the guest (counterparty pays guest);
    // amount < 0 => guest owes the counterparty (guest pays counterparty).
    const payerId = balance.amount > 0 ? balance.userId : manageGuest.memberId
    const receiverId = balance.amount > 0 ? manageGuest.memberId : balance.userId

    // Each row is its own submission; a retry of the same row keeps its key.
    const idempotencyKey = guestSettleGuard.start(balance.userId)
    if (!idempotencyKey) return
    setSettlingGuestBalanceId(balance.userId)
    let succeeded = false
    let errorCode: string | undefined
    try {
      const response = await fetch(`/api/groups/${groupId}/settlements`, {
        method: "POST",
        headers: createRequestHeaders(idempotencyKey),
        body: JSON.stringify({ amount, payerId, receiverId }),
      })
      if (response.ok) {
        succeeded = true
        await loadGuestBalances(manageGuest.memberId)
        invalidateGroup()
      } else {
        const { message, code } = await readApiError(response)
        errorCode = code
        setNotice({ title: t("groupDetail.errors.settleTitle"), message: settleErrorMessage(code, message) })
        if (code === IDEMPOTENCY_KEY_REUSED) await loadGuestBalances(manageGuest.memberId)
      }
    } catch {
      setNotice({ title: t("groupDetail.errors.networkTitle"), message: t("common.connectionError") })
    } finally {
      guestSettleGuard.finish(succeeded, errorCode)
      setSettlingGuestBalanceId(null)
    }
  }

  const handleRemoveGuest = async () => {
    if (!manageGuest) return
    const memberId = manageGuest.memberId
    setManageGuest(null)
    setGuestBalances(null)
    await handleRemoveMember(memberId)
  }

  const openExpenseModal = (expense?: any) => {
    // canManage (Q33: only the person who added it) comes from the server, which then also sends every split; cached
    // entries from before it existed fall back to the old rule (a solo non-payer's view holds only their own split).
    if (expense && !(expense.canManage ?? (!isSoloGroup || (expense.youActAsPayer ?? expense.paidById === (session?.user as { id?: string } | undefined)?.id)))) return
    if (expense) {
      setAmount(expense.amount.toString())
      setDescription(expense.description)
      setExpenseCategory(expense.category || "OTHER")
      setPaidByUserId(expense.paidById)
      setEditingExpenseId(expense.id)
      const d = new Date(expense.transactionDate || expense.createdAt)
      setExpenseDate(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`)
      
      if (expense.splits && expense.splits.length > 0) {
          const uIds = expense.splits.map((s: any) => s.userId);
          setActiveSplitMembers(uIds);
          
          const isEqual = expense.splits.every((s: any) => Math.abs(s.amount - (expense.amount / expense.splits.length)) < 0.1);
          if (isEqual) {
              setSplitMode("equal");
              setCustomSplits({});
          } else {
              setSplitMode("custom");
              const cs: Record<string, string> = {};
              expense.splits.forEach((s: any) => { cs[s.userId] = s.amount.toString() });
              setCustomSplits(cs);
          }
      } else {
          setActiveSplitMembers(group?.members.map((m: any) => m.userId) || []);
          setSplitMode("equal");
      }
    } else {
      setAmount("")
      setDescription("")
      setExpenseCategory("OTHER")
      setPaidByUserId("")
      setEditingExpenseId(null)
      setActiveSplitMembers(group?.members.map((m: any) => m.userId) || [])
      setSplitMode("equal")
      setCustomSplits({})
      const d = new Date()
      setExpenseDate(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`)
    }
    setShowExpenseModal(true)
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col overflow-x-hidden">
        {/* Header skeleton */}
        <div className="bg-primary text-white px-6 py-4 shadow-lg shrink-0 sticky top-0 z-10">
          <div className="flex items-center gap-4 max-w-4xl mx-auto w-full">
            <div className="w-10 h-10 rounded-full bg-white/20 animate-pulse shrink-0" />
            <div className="flex flex-col gap-2 flex-1">
              <div className="h-5 w-36 bg-white/25 rounded-lg animate-pulse" />
              <div className="h-3 w-24 bg-white/15 rounded-md animate-pulse" />
            </div>
          </div>
        </div>
        {/* Balance strip skeleton */}
        <div className="bg-white border-b border-slate-100 px-4 py-2 flex gap-2">
          <div className="h-7 w-14 bg-slate-100 rounded-xl animate-pulse" />
          <div className="h-7 w-24 bg-slate-100 rounded-xl animate-pulse" />
          <div className="h-7 w-20 bg-slate-100 rounded-xl animate-pulse" />
        </div>
        {/* Transaction feed skeleton */}
        <div className="flex-1 px-4 py-4 space-y-3 max-w-4xl mx-auto w-full">
          {[72, 56, 64, 48, 72, 56].map((w, i) => (
            <div key={i} className="bg-white rounded-2xl p-4 flex items-center gap-3 border border-slate-100">
              <div className="w-10 h-10 rounded-xl bg-slate-100 animate-pulse shrink-0" />
              <div className="flex-1 space-y-2">
                <div className={`h-4 bg-slate-100 rounded-md animate-pulse`} style={{ width: `${w}%` }} />
                <div className="h-3 w-20 bg-slate-100 rounded-md animate-pulse" />
              </div>
              <div className="h-5 w-16 bg-slate-100 rounded-lg animate-pulse shrink-0" />
            </div>
          ))}
        </div>
      </div>
    )
  }

  if (!group) return null

  const currentUserId = (session?.user as { id?: string } | undefined)?.id
  const currentMembership = group.members.find((member: { userId: string; role: string }) => member.userId === currentUserId)
  const isGroupAdmin = currentMembership?.role === "ADMIN"
  const otherMemberDebts = ((groupData?.groupDebts ?? []) as any[]).filter(
    (debt) => debt.fromUserId !== currentUserId && debt.toUserId !== currentUserId
  )
  const currentMemberIds = new Set<string>(group.members.map((member: { userId: string }) => member.userId))
  // Rows involving someone who left carry isFormerMember; only the side that is no longer a member gets the marker.
  const formerMarker = (userId: string, isFormerMember: unknown) =>
    isFormerMember === true && !currentMemberIds.has(userId) ? ` ${t("groupDetail.formerMember")}` : ""
  const currentMemberEmails = new Set(
    group.members.map((member: any) => String(member.user.email).toLowerCase())
  )
  const normalizedInputEmail = targetEmail.trim().toLowerCase()
  const eligibleFriends = friends
    .filter((friend) => !currentMemberEmails.has(friend.email.toLowerCase()))
    .filter((friend) => {
      if (!targetEmail.trim()) {
        return true
      }

      const query = normalizedInputEmail
      return (
        (friend.name || "").toLowerCase().includes(query) ||
        friend.email.toLowerCase().includes(query)
      )
    })
  const friendLookup = new Map(
    friends.map((friend) => [friend.email.toLowerCase(), friend] as const)
  )
  const selectedPeople = selectedMemberEmails.map((email) => ({
    email,
    friend: friendLookup.get(email),
  }))
  const pendingMemberCount = Array.from(
    new Set([
      ...selectedMemberEmails,
      ...(targetEmail.trim() ? [normalizedInputEmail] : []),
    ])
  ).length

  const allTransactions = [
    ...(group.expenses || []).map((expense: any) => ({
      ...expense,
      isSettlement: false,
    })),
    ...(group.settlements || []).map((settlement: any) => ({
      ...settlement,
      isSettlement: true,
    })),
  ].sort(
    (a: any, b: any) =>
      new Date(b.transactionDate || b.createdAt).getTime() - new Date(a.transactionDate || a.createdAt).getTime()
  )

  const categoryEntries = Object.entries(
    (group.expenses || []).reduce((acc: Record<string, { total: number; count: number }>, expense: any) => {
      const category = expense.category || "OTHER"
      if (!acc[category]) {
        acc[category] = { total: 0, count: 0 }
      }
      acc[category].total += expense.amount
      acc[category].count += 1
      return acc
    }, {})
  ) as Array<[string, { total: number; count: number }]>

  const categorySummary = categoryEntries
    .map(([category, summary]) => ({
      category,
      label: getExpenseCategoryLabel(category),
      total: summary.total,
      count: summary.count,
    }))
    .sort((left, right) => right.total - left.total)

  const categoryTotal = categorySummary.reduce((sum, item) => sum + item.total, 0)

  // User summary stats — computed from existing group data, no extra API call
  const groupTotal = (group.expenses || []).reduce((sum: number, e: any) => sum + e.amount, 0)
  const myShare = (group.expenses || []).reduce((sum: number, e: any) => {
    const split = e.splits.find((s: any) => s.userId === currentUserId)
    return sum + (split?.amount ?? 0)
  }, 0)
  const iPaid = (group.expenses || [])
    .filter((e: any) => e.paidById === currentUserId)
    .reduce((sum: number, e: any) => sum + e.amount, 0)
  const settledOut = (group.settlements || [])
    .filter((s: any) => s.payerId === currentUserId)
    .reduce((sum: number, s: any) => sum + s.amount, 0)
  const settledIn = (group.settlements || [])
    .filter((s: any) => s.receiverId === currentUserId)
    .reduce((sum: number, s: any) => sum + s.amount, 0)
  const visibleDebts = ((group.debts || []) as any[]).filter((debt) => Math.abs(debt.amount) >= BALANCE_EPSILON)
  const netBalance = visibleDebts.reduce((sum: number, d: any) => sum + d.amount, 0)
  const owedToYou = netBalance >= BALANCE_EPSILON
  const youOwe = netBalance <= -BALANCE_EPSILON
  // Pairwise debts can cancel to a zero net while rows remain open, and those rows still block leaving.
  const isSettled = visibleDebts.length === 0

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col overflow-x-hidden">
      {/* Header */}
      <div className="bg-primary text-white border-b border-primary-600 px-6 py-4 shadow-lg shrink-0 z-10 sticky top-0">
        <div className="flex items-center justify-between max-w-4xl mx-auto w-full">
          <div className="flex items-center gap-4">
            <button
              onClick={() => router.push("/dashboard/groups")}
              className="w-10 h-10 rounded-full hover:bg-white/10 flex items-center justify-center transition-colors"
              aria-label="Back to groups"
            >
              <ArrowLeft className="w-6 h-6" />
            </button>
            <div>
              <h1 className="text-xl font-bold">{group.name}</h1>
              <div className="flex items-center gap-2 mt-0.5 opacity-90">
                <div className="flex -space-x-1">
                  {group.members.slice(0, 3).map((m: any, i: number) => (
                    <div key={i} className="w-6 h-6 rounded-full bg-white/20 border border-white/40 flex items-center justify-center text-[10px] font-bold">
                      {m.user.name?.substring(0, 2).toUpperCase() || "U"}
                    </div>
                  ))}
                </div>
                <span className="text-xs font-medium">{group.members.length} members</span>
              </div>
            </div>
          </div>
          {!isSoloGroup && (
            <div className="flex items-center gap-1">
              <button
                onClick={() => setShowMemberModal(true)}
                className="w-10 h-10 rounded-full hover:bg-white/10 flex items-center justify-center transition-colors"
                aria-label="Add member"
                title="Add Member"
              >
                <Plus className="w-6 h-6" />
              </button>
              <button
                onClick={() => setShowSettingsModal(true)}
                className="w-10 h-10 rounded-full hover:bg-white/10 flex items-center justify-center transition-colors"
                aria-label="Group settings"
              >
                <Settings className="w-6 h-6" />
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Local Group Balance Summary */}
      {visibleDebts.length > 0 && (
        <div className="bg-white border-b border-slate-100 shrink-0 z-0">
          <div className="px-4 py-2 flex gap-2 items-center overflow-x-auto flex-nowrap hide-scrollbar max-w-4xl mx-auto w-full">
            <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest shrink-0">
              Balances
            </span>
            {visibleDebts
              .map((debt: any) => (
                <div
                  key={debt.userId}
                  className={`inline-flex items-center gap-1.5 pl-2.5 pr-1 py-1 rounded-xl border text-[10px] font-bold shrink-0 ${
                    debt.amount > 0
                      ? "bg-emerald-50 border-emerald-100 text-emerald-600"
                      : "bg-rose-50 border-rose-100 text-rose-600"
                  }`}
                >
                  <span className="font-black">{debt.name || t("groupDetail.someone")}{formerMarker(debt.userId, debt.isFormerMember)}</span>
                  <span className="opacity-50">
                    {debt.amount > 0
                      ? `+${formatCurrency(debt.amount)}`
                      : `-${formatCurrency(Math.abs(debt.amount))}`}
                  </span>
                  <button
                    onClick={() => openSettleModal(debt)}
                    className={`px-2 py-0.5 rounded-lg text-[9px] font-black uppercase tracking-tighter transition-all hover:scale-105 active:scale-95 ${
                      debt.amount > 0
                        ? "bg-emerald-600 text-white"
                        : "bg-rose-600 text-white"
                    }`}
                  >
                    Settle
                  </button>
                </div>
              ))}
          </div>
        </div>
      )}

      {/* Who owes whom — balances between other members (transfers the current
          user isn't part of, e.g. between guests or a guest and another member).
          Collapsed by default, tap to expand — mirrors the Insights section. */}
      {otherMemberDebts.length > 0 && (
        <div className="bg-white border-b border-slate-100 shrink-0 z-0">
          <button
            onClick={() => setShowWhoOwes((v) => !v)}
            className="w-full flex items-center justify-between px-4 py-2.5 max-w-4xl mx-auto"
          >
            <div className="flex items-center gap-2">
              <span className="text-[10px] font-black uppercase tracking-widest text-slate-400">Who Owes Whom</span>
              <span className="text-[9px] font-black px-2 py-0.5 rounded-lg bg-slate-100 text-slate-500">
                {otherMemberDebts.length}
              </span>
            </div>
            <ChevronDown className={`w-3.5 h-3.5 text-slate-400 transition-transform duration-200 ${showWhoOwes ? "rotate-180" : ""}`} />
          </button>

          {showWhoOwes && (
            <div className="px-4 pb-3 max-w-4xl mx-auto w-full space-y-2">
              {otherMemberDebts.map((debt: any) => (
                <div
                  key={`${debt.fromUserId}-${debt.toUserId}`}
                  className="flex items-center gap-2 rounded-xl border border-slate-100 bg-slate-50 px-3 py-2.5"
                >
                  <span className="flex-1 min-w-0 truncate text-sm font-black text-rose-600 text-left">
                    {debt.fromName || t("groupDetail.someone")}{formerMarker(debt.fromUserId, debt.isFormerMember)}
                  </span>
                  <span className="flex items-center gap-1 shrink-0 text-[9px] font-black uppercase tracking-widest text-slate-400">
                    owes
                    <ChevronRight className="w-3.5 h-3.5 text-slate-300" />
                  </span>
                  <span className="flex-1 min-w-0 truncate text-sm font-black text-emerald-600 text-left">
                    {debt.toName || t("groupDetail.someone")}{formerMarker(debt.toUserId, debt.isFormerMember)}
                  </span>
                  <span className="shrink-0 text-sm font-black text-slate-900">
                    {formatCurrency(debt.amount)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Insights — collapsed by default, tap to expand */}
      {groupTotal > 0 && (
        <div className="bg-white border-b border-slate-100 shrink-0">
          {/* Toggle row */}
          <button
            onClick={() => setShowInsights((v) => !v)}
            className="w-full flex items-center justify-between px-4 py-2.5 max-w-4xl mx-auto"
          >
            <div className="flex items-center gap-2">
              <span className="text-[10px] font-black uppercase tracking-widest text-slate-400">Insights</span>
              {/* Always-visible net badge */}
              <span className={`text-[9px] font-black px-2 py-0.5 rounded-lg ${
                owedToYou ? "bg-emerald-50 text-emerald-600" :
                youOwe ? "bg-rose-50 text-rose-600" :
                "bg-slate-100 text-slate-400"
              }`}>
                {owedToYou ? `+${formatCurrency(netBalance)}` :
                 youOwe ? `-${formatCurrency(Math.abs(netBalance))}` :
                 isSettled ? "Settled" : formatCurrency(0)}
              </span>
              <span className="text-[9px] text-slate-300 font-medium">{formatCurrency(groupTotal)} total</span>
            </div>
            <ChevronDown className={`w-3.5 h-3.5 text-slate-400 transition-transform duration-200 ${showInsights ? "rotate-180" : ""}`} />
          </button>

          {/* Collapsible body */}
          {showInsights && (
            <div className="px-4 pb-3 max-w-4xl mx-auto w-full space-y-3">

              {/* My Summary — 4 stat cards */}
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <div className="bg-slate-50 rounded-xl px-3 py-2">
                  <p className="text-[9px] font-black uppercase tracking-widest text-slate-400">Group Total</p>
                  <p className="text-sm font-black text-slate-900 mt-0.5">{formatCurrency(groupTotal)}</p>
                  <p className="text-[9px] text-slate-400 mt-0.5">{(group.expenses || []).length} expenses</p>
                </div>
                <div className="bg-slate-50 rounded-xl px-3 py-2">
                  <p className="text-[9px] font-black uppercase tracking-widest text-slate-400">My Share</p>
                  <p className="text-sm font-black text-slate-900 mt-0.5">{formatCurrency(myShare)}</p>
                  <p className="text-[9px] text-slate-400 mt-0.5">
                    {Math.round((myShare / groupTotal) * 100)}% of total
                  </p>
                </div>
                <div className="bg-slate-50 rounded-xl px-3 py-2">
                  <p className="text-[9px] font-black uppercase tracking-widest text-slate-400">I Paid</p>
                  <p className="text-sm font-black text-slate-900 mt-0.5">{formatCurrency(iPaid)}</p>
                  <p className="text-[9px] text-slate-400 mt-0.5">
                    {settledOut > 0 ? `${formatCurrency(settledOut)} settled` : "as payer"}
                  </p>
                </div>
                <div className={`rounded-xl px-3 py-2 ${
                  owedToYou ? "bg-emerald-50" :
                  youOwe ? "bg-rose-50" : "bg-slate-50"
                }`}>
                  <p className="text-[9px] font-black uppercase tracking-widest text-slate-400">Net Balance</p>
                  <p className={`text-sm font-black mt-0.5 ${
                    owedToYou ? "text-emerald-600" :
                    youOwe ? "text-rose-600" : "text-slate-400"
                  }`}>
                    {owedToYou ? `+${formatCurrency(netBalance)}` :
                     youOwe ? `-${formatCurrency(Math.abs(netBalance))}` :
                     isSettled ? "Settled" : formatCurrency(0)}
                  </p>
                  <p className="text-[9px] text-slate-400 mt-0.5">
                    {owedToYou ? "others owe you" :
                     youOwe ? "you owe others" :
                     isSettled ? "all clear" : t("groupDetail.insights.balancesOpen")}
                  </p>
                </div>
              </div>

              {/* Category bars */}
              {categorySummary.length > 0 && (
                <div className="bg-slate-50 rounded-xl px-3 py-2.5">
                  <div className="flex items-center justify-between mb-2">
                    <p className="text-[9px] font-black uppercase tracking-widest text-slate-400">By Category</p>
                    {categorySummary[0] && (
                      <div className="flex items-center gap-1 bg-primary/10 px-2 py-0.5 rounded-lg">
                        <CategoryIcon category={categorySummary[0].category} className="h-3 w-3 text-primary" />
                        <span className="text-[9px] font-black text-primary">{categorySummary[0].label}</span>
                      </div>
                    )}
                  </div>
                  <div className="space-y-1.5">
                    {categorySummary.slice(0, 5).map((item) => {
                      const pct = categoryTotal > 0 ? (item.total / categoryTotal) * 100 : 0
                      return (
                        <div key={item.category} className="flex items-center gap-1.5">
                          <div className="flex items-center gap-1 w-24 shrink-0">
                            <CategoryIcon category={item.category} className="h-3 w-3 text-primary shrink-0" />
                            <span className="text-[10px] font-bold text-slate-500 truncate">{item.label}</span>
                          </div>
                          <div className="flex-1 h-1 rounded-full bg-slate-200 overflow-hidden">
                            <div
                              className="h-full rounded-full bg-primary transition-all"
                              style={{ width: `${Math.max(pct, 3)}%` }}
                            />
                          </div>
                          <span className="text-[10px] font-black text-slate-600 w-14 text-right shrink-0">
                            {formatCurrency(item.total)}
                          </span>
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Expense/Chat Feed */}
      <div className={`flex-1 overflow-y-auto px-4 py-3 space-y-2 max-w-4xl mx-auto w-full ${isSoloGroup ? "pb-8" : "pb-24"}`}>
        {allTransactions.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 text-center opacity-40">
            <div className="w-20 h-20 bg-slate-100 rounded-3xl flex items-center justify-center mb-6">
              <UtensilsCrossed className="w-8 h-8 text-slate-400" />
            </div>
            <p className="text-sm font-bold uppercase tracking-widest">No activity yet</p>
            <p className="text-xs font-medium mt-1">Add friends, then add an expense!</p>
          </div>
        ) : (
          allTransactions.map((item: any) => {
            if (item.isSettlement) {
              return (
                <div key={item.id} className="flex justify-center">
                  <div className="bg-white border border-slate-100 rounded-xl px-4 py-1.5 shadow-sm text-[11px] font-bold text-slate-600 flex items-center gap-2 hover:border-emerald-200 transition-colors">
                    <div className="w-4 h-4 rounded-full bg-emerald-500 flex items-center justify-center shadow-sm shadow-emerald-500/30">
                      <Check className="w-2.5 h-2.5 text-white stroke-[4]" />
                    </div>
                    <span>
                      <span className="text-slate-900 font-black">{item.payer.name}</span>
                      <span className="mx-1 opacity-50">paid</span>
                      <span className="text-slate-900 font-black">{item.receiver.name}</span>
                    </span>
                    <span className="text-emerald-600 font-black bg-emerald-50 px-1.5 py-0.5 rounded-lg border border-emerald-100/50">
                      {formatCurrency(item.amount)}
                    </span>
                    <span className="text-[9px] text-slate-300 font-medium">
                      {new Date(item.createdAt).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}
                    </span>
                    {item.canUndo === true && (
                      <button
                        aria-label={t("groupDetail.undoPayment.button")}
                        title={t("groupDetail.undoPayment.button")}
                        disabled={isSaving}
                        onClick={() =>
                          setPendingAction({
                            kind: "undo-settlement",
                            settlementId: item.id,
                            title: t("groupDetail.undoPayment.title"),
                            message: t("groupDetail.undoPayment.message", { amount: formatCurrency(item.amount) }),
                            confirmLabel: t("groupDetail.undoPayment.confirm"),
                          })
                        }
                        className="w-6 h-6 rounded-lg text-slate-400 hover:text-rose-500 hover:bg-rose-50 flex items-center justify-center transition-colors disabled:opacity-60 dark:hover:text-rose-400 dark:hover:bg-rose-900/20"
                      >
                        <Undo2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              )
            }

            {
              const userSplit = item.splits.find((s: any) => s.userId === currentUserId)
              const userShare = userSplit?.amount ?? 0
              const userPaid = currentUserId === item.paidById
              const userInvolved = userPaid || userShare > 0
              const netLent = item.amount - userShare
              const isExpanded = expandedExpenseId === item.id

              return (
                <Card
                  key={item.id}
                  className="rounded-2xl bg-white shadow-sm border border-slate-100/80 hover:shadow-md transition-all group overflow-hidden"
                >
                  {/* Main row */}
                  <div
                    className="flex items-center gap-3 px-3 py-3 cursor-pointer"
                    onClick={() => setExpandedExpenseId(isExpanded ? null : item.id)}
                  >
                    {/* Category icon — tinted by user's relationship to this expense */}
                    <div className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                      !userInvolved ? "bg-slate-100" : userPaid ? "bg-emerald-50" : "bg-orange-50"
                    }`}>
                      <CategoryIcon category={item.category || "OTHER"} className={`w-4 h-4 ${
                        !userInvolved ? "text-slate-400" : userPaid ? "text-emerald-500" : "text-orange-400"
                      }`} />
                    </div>

                    {/* Description + secondary meta */}
                    <div className="flex-1 min-w-0">
                      <p className="font-bold text-slate-900 text-base leading-tight truncate">
                        {item.description}
                      </p>
                      <div className="flex items-center gap-1 mt-0.5">
                        <span className="text-xs text-slate-400">
                          {userPaid ? "You paid" : `Paid by ${item.payer.name}`}
                        </span>
                        <span className="text-xs text-slate-200">•</span>
                        <span className="text-xs text-slate-400">
                          Total {formatCurrency(item.amount)}
                        </span>
                      </div>
                    </div>

                    {/* User-specific amount — primary right-side figure */}
                    <div className="flex flex-col items-end shrink-0 mr-1">
                      {userInvolved ? (
                        <>
                          <p className={`text-sm font-black leading-tight ${userPaid ? "text-emerald-600" : "text-orange-500"}`}>
                            {userPaid
                              ? netLent > 0.01 ? `+${formatCurrency(netLent)}` : "Settled"
                              : `-${formatCurrency(userShare)}`}
                          </p>
                          <span className={`text-[9px] font-black uppercase tracking-wide leading-tight ${
                            userPaid ? "text-emerald-400" : "text-orange-400"
                          }`}>
                            {userPaid ? (netLent > 0.01 ? "you lent" : "settled") : "you owe"}
                          </span>
                        </>
                      ) : (
                        <p className="text-sm font-black text-slate-300">{formatCurrency(item.amount)}</p>
                      )}
                    </div>

                    {/* Actions + date */}
                    <div className="flex flex-col items-end gap-1 shrink-0">
                      <div className="flex items-center gap-0.5">
                        {(item.canManage ?? (!isSoloGroup || (item.youActAsPayer ?? userPaid))) && (
                          <>
                            <button
                              aria-label="Edit expense"
                              onClick={(e) => { e.stopPropagation(); openExpenseModal(item) }}
                              className="w-7 h-7 rounded-lg text-slate-400 hover:text-primary hover:bg-primary/10 flex items-center justify-center transition-colors"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            <button
                              aria-label="Delete expense"
                              onClick={(e) => { e.stopPropagation(); handleDeleteExpense(item.id) }}
                              className="w-7 h-7 rounded-lg text-slate-400 hover:text-rose-500 hover:bg-rose-50 flex items-center justify-center transition-colors dark:hover:text-rose-400 dark:hover:bg-rose-900/20"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </>
                        )}
                      </div>
                      <span className="text-[9px] text-slate-300 font-medium">
                        {new Date(item.transactionDate || item.createdAt).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}
                      </span>
                    </div>
                  </div>

                  {/* Expanded splits — toggle on card click */}
                  {isExpanded && (
                    <div className="px-3 pb-3 border-t border-slate-50">
                      <p className="text-[9px] font-black uppercase tracking-widest text-slate-400 mt-2 mb-1.5">Split Details</p>
                      <div className="flex flex-wrap gap-1.5">
                        {item.splits.map((split: any) => (
                          <div
                            key={split.id}
                            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-xl border text-[10px] ${
                              split.userId === currentUserId
                                ? userPaid
                                  ? "bg-emerald-50 border-emerald-100 text-emerald-700"
                                  : "bg-orange-50 border-orange-100 text-orange-600"
                                : "bg-slate-50 border-slate-100 text-slate-600"
                            }`}
                          >
                            <span className="font-bold">
                              {split.userId === currentUserId ? "You" : split.user?.name}
                            </span>
                            <span className="font-black">{formatCurrency(split.amount)}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </Card>
              )
            }
          })
        )}
      </div>

      {/* Bottom Input Bar */}
      {!isSoloGroup && <div className="fixed bottom-0 left-0 right-0 border-t border-slate-100/60 bg-white/70 backdrop-blur-xl px-4 py-2 md:px-12 shrink-0 shadow-[0_-6px_16px_rgba(0,0,0,0.03)] z-20 pb-safe">
        <div className="flex gap-2 items-center max-w-4xl mx-auto w-full">
          <button
            onClick={() => openExpenseModal()}
            className="w-10 h-10 rounded-xl bg-primary text-white flex items-center justify-center hover:bg-primary-600 transition-all shadow-md active:scale-95 shrink-0"
            aria-label="Add expense"
          >
            <Plus className="w-5 h-5 stroke-[3]" />
          </button>
          <button
            onClick={handleVoiceInput}
            className={`w-10 h-10 rounded-xl flex items-center justify-center transition-all shadow-md active:scale-95 shrink-0 ${
              isListening ? "bg-rose-500 text-white shadow-rose-500/20" : "bg-white text-primary border border-primary/15"
            }`}
            aria-label={isListening ? "Stop voice input" : "Start voice input"}
          >
            {isListening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
          </button>
          <div className="relative flex-1">
            <Input
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              maxLength={MAX_PARSE_MESSAGE_LENGTH}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleSendMessage();
              }}
              placeholder={isListening ? "Tap the mic to stop..." : "Type or speak an expense..."}
              className="h-10 rounded-2xl bg-slate-50 border-0 focus-visible:ring-1 focus-visible:ring-primary/20 pl-4 pr-11 text-slate-700 font-semibold text-sm"
              disabled={isParsing || isListening}
            />
            <button
              onClick={() => {
                void handleSendMessage()
              }}
              className={`absolute right-1.5 top-1/2 -translate-y-1/2 w-7 h-7 rounded-xl flex items-center justify-center transition-all ${message.trim() && !isParsing ? 'bg-primary text-white scale-100' : 'text-slate-300 scale-90'}`}
              disabled={!message.trim() || isParsing}
              aria-label="Send message"
            >
              {isParsing ? <RupeeSpinner className="w-3.5 h-3.5" /> : <Send className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>
      </div>}
      {/* Add Member Modal */}
      <Modal isOpen={showMemberModal} onClose={() => { setShowMemberModal(false); resetGuestForm() }} title="Add Friend">
         <div className="space-y-6">
            <div className="text-center">
               <div className="w-20 h-20 bg-primary/10 rounded-3xl flex items-center justify-center mx-auto mb-4">
                  <Plus className="w-10 h-10 text-primary" />
               </div>
               <h3 className="text-lg font-bold text-slate-900">Add to Group</h3>
               <p className="text-sm text-slate-500 mt-1">
                 Select multiple people you already know, or type a fresh email below.
               </p>
            </div>

            <div className="space-y-5">
               {selectedPeople.length > 0 && (
                 <div className="rounded-[1.6rem] border border-primary/10 bg-primary/5 p-4">
                   <div className="mb-3 flex items-center justify-between">
                     <label className="text-[10px] font-black uppercase tracking-widest text-primary/60">
                       Selected People
                     </label>
                     <span className="rounded-full bg-white px-2.5 py-1 text-[10px] font-black uppercase tracking-widest text-primary shadow-sm">
                       {selectedPeople.length}
                     </span>
                   </div>
                   <div className="space-y-2">
                     {selectedPeople.map(({ email, friend }) => {
                       const displayName = friend?.name || email.split("@")[0]
                       const initials = displayName.substring(0, 2).toUpperCase()

                       return (
                         <button
                           key={email}
                           type="button"
                           onClick={() =>
                             setSelectedMemberEmails((current) =>
                               current.filter((selectedEmail) => selectedEmail !== email)
                             )
                           }
                           className="flex w-full items-center justify-between rounded-2xl border border-primary/10 bg-white px-4 py-3 text-left text-primary shadow-sm transition-all hover:border-primary/25"
                         >
                           <div className="flex min-w-0 items-center gap-3">
                             <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-primary text-[11px] font-black text-white">
                               {initials}
                             </div>
                             <div className="min-w-0">
                               <p className="truncate text-sm font-black text-slate-900">{displayName}</p>
                               <p className="truncate text-[11px] font-medium text-slate-500">{email}</p>
                             </div>
                           </div>
                           <span className="text-[10px] font-black uppercase tracking-[0.18em] text-slate-400">
                             Remove
                           </span>
                         </button>
                       )
                     })}
                   </div>
                 </div>
               )}

               {!isSoloGroup && (
                 <div className="rounded-[1.6rem] border border-slate-100 bg-slate-50/80 p-4">
                   <div className="mb-3 flex items-center justify-between">
                     <label className="text-[10px] font-black uppercase tracking-widest text-slate-400">
                       Suggested People
                     </label>
                     <span className="text-[10px] font-bold text-slate-400">
                       Only people not already in this group
                     </span>
                   </div>

                   {loadingFriends ? (
                     <div className="rounded-2xl border border-slate-100 bg-white px-4 py-4 text-sm font-medium text-slate-400">
                       Loading your people...
                     </div>
                   ) : eligibleFriends.length > 0 ? (
                     <div className="grid max-h-64 grid-cols-1 gap-3 overflow-y-auto pr-1 sm:grid-cols-2">
                       {eligibleFriends.map((friend) => {
                         const normalizedEmail = friend.email.toLowerCase()
                         const isSelected = selectedMemberEmails.includes(normalizedEmail)
                         const displayName = friend.name || friend.email.split("@")[0]
                         const initials = displayName.substring(0, 2).toUpperCase()

                         return (
                           <button
                             key={friend.id}
                             type="button"
                             onClick={() => {
                               setSelectedMemberEmails((current) =>
                                 isSelected
                                   ? current.filter((email) => email !== normalizedEmail)
                                   : [...current, normalizedEmail]
                               )
                               setTargetEmail("")
                               setMemberError("")
                             }}
                             className={`rounded-[1.4rem] border px-4 py-3 text-left transition-all ${
                               isSelected
                                 ? "border-primary/20 bg-primary text-white shadow-lg shadow-primary/20"
                                 : "border-slate-100 bg-white text-slate-700 hover:border-primary/20 hover:bg-primary/5"
                             }`}
                           >
                             <div className="flex items-start justify-between gap-3">
                               <div className="flex min-w-0 items-center gap-3">
                                 <div
                                   className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl text-[11px] font-black ${
                                     isSelected ? "bg-white/20 text-white" : "bg-primary/10 text-primary"
                                   }`}
                                 >
                                   {initials}
                                 </div>
                                 <div className="min-w-0">
                                   <p className={`truncate text-sm font-black ${isSelected ? "text-white" : "text-slate-900"}`}>
                                     {displayName}
                                   </p>
                                   <p className={`truncate text-[11px] font-medium ${isSelected ? "text-white/75" : "text-slate-500"}`}>
                                     {friend.email}
                                   </p>
                                 </div>
                               </div>
                               <div
                                 className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full border ${
                                   isSelected
                                     ? "border-white/30 bg-white/15 text-white"
                                     : "border-slate-200 bg-slate-50 text-slate-300"
                                 }`}
                               >
                                 <Check className="h-4 w-4" />
                               </div>
                             </div>
                           </button>
                         )
                       })}
                     </div>
                   ) : (
                     <div className="rounded-2xl border border-dashed border-slate-200 bg-white px-4 py-4 text-sm font-medium text-slate-400">
                       Everyone you already know is already in this group, or you haven&apos;t split with anyone yet.
                     </div>
                   )}
                 </div>
               )}

               <div className="rounded-[1.6rem] border border-slate-100 bg-white p-4 shadow-sm">
                  <label htmlFor="member-email" className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1 mb-2 block">
                    Add By Email
                  </label>
                  <Input
                    id="member-email"
                    placeholder="friend@example.com"
                    className="h-14 rounded-2xl bg-slate-50 border-transparent focus:border-primary/20 text-base font-medium"
                    value={targetEmail}
                    onChange={(e) => setTargetEmail(e.target.value)}
                    type="email"
                    autoFocus
                  />
                  <p className="mt-2 ml-1 text-[11px] font-medium text-slate-400">
                    Type one extra email here if someone isn&apos;t in your suggested list yet.
                  </p>
                  {memberError && (
                    <p className="text-xs text-rose-500 mt-2 ml-1 font-bold">{memberError}</p>
                  )}
               </div>

               {isGroupAdmin && !isSoloGroup && (
                 <div className="rounded-[1.6rem] border border-slate-100 bg-white p-4 shadow-sm">
                    <label htmlFor="guest-name" className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1 mb-2 block">
                      Add Guests (no account)
                    </label>

                    {guestNames.length > 0 && (
                      <div className="mb-3 flex flex-wrap gap-2">
                        {guestNames.map((name, index) => (
                          <span
                            key={`${name}-${index}`}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-amber-100 bg-amber-50 pl-3 pr-1.5 py-1.5 text-xs font-bold text-amber-700"
                          >
                            {name}
                            <button
                              type="button"
                              onClick={() => setGuestNames((current) => current.filter((_, i) => i !== index))}
                              className="flex h-5 w-5 items-center justify-center rounded-lg text-amber-500 transition-colors hover:bg-amber-100 hover:text-amber-700"
                              aria-label={`Remove ${name}`}
                            >
                              ×
                            </button>
                          </span>
                        ))}
                      </div>
                    )}

                    <div className="flex items-stretch gap-2">
                      <Input
                        id="guest-name"
                        placeholder="e.g. Rahul"
                        className="h-14 flex-1 rounded-2xl bg-slate-50 border-transparent focus:border-primary/20 text-base font-medium"
                        value={guestName}
                        maxLength={NAME_MAX_LENGTH}
                        onChange={(e) => { setGuestName(e.target.value); setGuestError("") }}
                        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); queueGuestName() } }}
                      />
                      <Button
                        type="button"
                        variant="outline"
                        className="h-14 shrink-0 rounded-2xl px-5 text-sm font-black border-slate-200"
                        disabled={!guestName.trim()}
                        onClick={queueGuestName}
                      >
                        Add
                      </Button>
                    </div>
                    <p className="mt-2 ml-1 text-[11px] font-medium text-slate-400">
                      Add several at once — type a name and press Enter or tap Add. They can’t log in or pay via UPI, so settle manually.
                    </p>
                    {guestError && (
                      <p className="text-xs text-rose-500 mt-2 ml-1 font-bold">{guestError}</p>
                    )}

                    {(guestNames.length > 0 || guestName.trim()) && (
                      <Button
                        type="button"
                        className="mt-3 w-full h-14 rounded-2xl text-base font-black"
                        disabled={isAddingGuest}
                        onClick={handleAddGuest}
                      >
                        {isAddingGuest
                          ? "Adding..."
                          : `Add ${guestNames.length + (guestName.trim() ? 1 : 0)} ${guestNames.length + (guestName.trim() ? 1 : 0) === 1 ? "Guest" : "Guests"}`}
                      </Button>
                    )}
                 </div>
               )}
            </div>

            <Button
               className="w-full h-16 rounded-3xl text-lg font-black shadow-xl shadow-primary/20 transition-all active:scale-95"
               disabled={isAddingMember || pendingMemberCount === 0}
               onClick={handleAddMember}
            >
               {isAddingMember
                 ? "Adding..."
                 : `Add ${pendingMemberCount} ${pendingMemberCount === 1 ? "Member" : "Members"}`}
            </Button>
         </div>
      </Modal>

      {/* Add Expense Modal */}
      <Modal isOpen={showExpenseModal} onClose={() => { setShowExpenseModal(false); setEditingExpenseId(null) }} title="Add Expense">
         <div className="space-y-8">
            <div className="text-center py-4 bg-slate-50 rounded-3xl border border-slate-100">
               <p className="text-slate-400 text-[10px] font-black uppercase tracking-widest mb-1.5 opacity-60">Total Amount</p>
               <div className="flex items-center justify-center">
                  <span className="text-2xl sm:text-3xl font-black text-slate-400 mr-2">₹</span>
                  <input
                    type="number"
                    placeholder="0.00"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    className="text-4xl sm:text-5xl font-black text-slate-900 bg-transparent border-0 outline-none w-32 sm:w-52 text-center placeholder:text-slate-200"
                    autoFocus
                  />
               </div>
            </div>

            <div className="space-y-4">
               <div className="flex gap-3 items-end">
                  <div className="flex-1 min-w-0">
                    <label htmlFor="expense-description" className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1 mb-2 block">What was this for?</label>
                    <Input
                      id="expense-description"
                      placeholder="Ex. Grocery, Dinner, Taxi"
                      className="h-14 rounded-2xl bg-slate-50 border-transparent focus:border-primary/20 text-base font-bold"
                      value={description}
                      maxLength={DESCRIPTION_MAX_LENGTH}
                      onChange={(e) => setDescription(e.target.value)}
                    />
                  </div>
                  <div className="w-44 shrink-0">
                    <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1 mb-2 block">Date</label>
                    <div className="h-14 rounded-2xl overflow-hidden bg-slate-50 border border-transparent focus-within:border-primary/20 transition-colors">
                      <input
                        type="date"
                        value={expenseDate}
                        min={TRANSACTION_DATE_MIN}
                        max={transactionDateMax()}
                        onChange={(e) => setExpenseDate(e.target.value)}
                        className="h-full w-full bg-transparent px-3 text-sm font-bold text-slate-700 outline-none"
                      />
                    </div>
                  </div>
               </div>

               <div>
                  <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1 mb-2 block">Category</label>
                  <div className="flex flex-wrap gap-2">
                     {EXPENSE_CATEGORIES.map((category) => {
                        const isSelected = expenseCategory === category.value
                        return (
                           <button
                              key={category.value}
                              type="button"
                              onClick={() => setExpenseCategory(category.value)}
                              className={`rounded-2xl border px-3 py-2 text-[10px] font-black uppercase tracking-[0.16em] transition-all ${
                                isSelected
                                  ? "border-primary/20 bg-primary/10 text-primary"
                                  : "border-slate-100 bg-white text-slate-400 hover:border-slate-200 hover:text-slate-600"
                              }`}
                           >
                              {category.label}
                           </button>
                        )
                     })}
                  </div>
               </div>

               <div>
                  <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1 mb-2 block">Who paid for this?</label>
                  <div className="flex flex-wrap gap-2">
                     {group.members.map((m: any) => {
                        const isPayer = paidByUserId === m.userId || (!paidByUserId && m.userId === (session?.user as any)?.id);
                        return (
                           <button 
                              key={m.userId} 
                              onClick={() => setPaidByUserId(m.userId)}
                              className={`px-4 py-2 rounded-2xl text-[11px] font-bold border flex items-center gap-2 shadow-sm transition-all active:scale-95 ${isPayer ? "bg-slate-900 border-slate-900 text-white" : "bg-white border-slate-100 text-slate-400 opacity-60 hover:opacity-100"}`}
                           >
                              <div className={`w-1.5 h-1.5 rounded-full ${isPayer ? "bg-emerald-400 animate-pulse outline outline-2 outline-emerald-400/20" : "bg-slate-200"}`} />
                              {(session?.user as any)?.id === m.userId ? "You" : m.user.name}
                           </button>
                        );
                     })}
                  </div>
               </div>

               <div>
                  <div className="flex items-center justify-between mb-3">
                     <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1 block">Split Options</label>
                     <div className="flex bg-slate-100 p-1 rounded-xl">
                        <button 
                           onClick={() => setSplitMode("equal")}
                           className={`px-3 py-1 text-[10px] font-bold rounded-lg transition-colors ${splitMode === "equal" ? "bg-white text-primary shadow-sm" : "text-slate-500"}`}
                        >
                           EQUAL
                        </button>
                        <button 
                           onClick={() => setSplitMode("custom")}
                           className={`px-3 py-1 text-[10px] font-bold rounded-lg transition-colors ${splitMode === "custom" ? "bg-white text-primary shadow-sm" : "text-slate-500"}`}
                        >
                           CUSTOM
                        </button>
                     </div>
                  </div>

                  {splitMode === "equal" ? (
                     <>
                        <div className="flex flex-wrap gap-2">
                           {group.members.map((m: any) => {
                              const isActive = activeSplitMembers.includes(m.userId);
                              return (
                                 <button 
                                    key={m.userId} 
                                    onClick={() => {
                                       if (isActive) {
                                          setActiveSplitMembers(prev => prev.filter(id => id !== m.userId));
                                       } else {
                                          setActiveSplitMembers(prev => [...prev, m.userId]);
                                       }
                                    }}
                                    className={`px-4 py-2.5 rounded-2xl text-xs font-bold border flex items-center gap-2 shadow-sm transition-all active:scale-95 ${isActive ? "bg-primary/5 border-primary/20 text-primary" : "bg-white border-slate-100 text-slate-400 opacity-60"}`}
                                 >
                                    <Check className={`w-3.5 h-3.5 stroke-[4] ${isActive ? "opacity-100" : "opacity-0"}`} />
                                    {(session?.user as any)?.id === m.userId ? "You" : m.user.name}
                                 </button>
                              );
                           })}
                        </div>
                        <p className="text-[10px] text-slate-400 mt-3 font-medium px-1">
                           Split will be approximately <span className="text-slate-900 font-bold">₹{activeSplitMembers.length > 0 ? (parseFloat(amount || "0") / activeSplitMembers.length).toFixed(1) : "0.0"}</span> per selected person.
                        </p>
                     </>
                  ) : (
                     <div className="space-y-3">
                        <div className="space-y-2 border border-slate-100 rounded-2xl p-2 bg-slate-50/50">
                           {group.members.map((m: any) => {
                              const isActive = activeSplitMembers.includes(m.userId);
                              return (
                                 <div key={m.userId} className={`flex items-center justify-between p-2 rounded-xl transition-colors ${isActive ? "bg-white shadow-sm border border-slate-100" : "opacity-50"}`}>
                                    <div className="flex items-center gap-3">
                                       <input 
                                          type="checkbox" 
                                          checked={isActive}
                                          aria-label={`Include ${m.user.name}`}
                                          onChange={(e) => {
                                             if (e.target.checked) {
                                                setActiveSplitMembers(prev => [...prev, m.userId]);
                                             } else {
                                                setActiveSplitMembers(prev => prev.filter(id => id !== m.userId));
                                                // Also clear custom split amount
                                                const newSplits = { ...customSplits };
                                                delete newSplits[m.userId];
                                                setCustomSplits(newSplits);
                                             }
                                          }}
                                          className="w-4 h-4 rounded border-slate-300 text-primary focus:ring-primary"
                                       />
                                       <span className="text-sm font-bold text-slate-700">{(session?.user as any)?.id === m.userId ? "You" : m.user.name}</span>
                                    </div>
                                    {isActive && (
                                       <div className="flex items-center w-28 relative">
                                          <span className="absolute left-3 text-slate-400 font-bold text-xs">₹</span>
                                          <Input
                                             type="number"
                                             className="h-10 pl-6 pr-2 rounded-lg bg-slate-50 text-right font-bold text-sm border-slate-200 focus:border-primary/50"
                                             placeholder="0.00"
                                             value={customSplits[m.userId] || ""}
                                             onChange={(e) => setCustomSplits(prev => ({ ...prev, [m.userId]: e.target.value }))}
                                          />
                                       </div>
                                    )}
                                 </div>
                              );
                           })}
                        </div>
                        {(() => {
                           const target = parseFloat(amount || "0");
                           const current = Object.values(customSplits).reduce((sum, val) => sum + parseFloat(val || "0"), 0);
                           const remaining = target - current;
                           const isOk = Math.abs(remaining) <= 0.1;
                           return (
                              <div className={`text-xs font-bold px-2 flex justify-between tracking-tight ${isOk ? "text-emerald-500" : "text-rose-500"}`}>
                                 <span>{isOk ? "Perfectly split!" : "Amounts must equal total"}</span>
                                 <span>Remaining: ₹{remaining.toFixed(2)}</span>
                              </div>
                           );
                        })()}
                     </div>
                  )}
               </div>
            </div>

            <Button
               className="w-full h-16 rounded-3xl text-lg font-black shadow-xl shadow-primary/20 transition-all active:scale-95"
               disabled={isSaving || !amount || !description}
               onClick={handleAddExpense}
            >
               {isSaving ? (
                 <span className="flex items-center justify-center gap-2">
                   <RupeeSpinner className="w-5 h-5" />
                   Saving...
                 </span>
               ) : "Save Expense"}
            </Button>
         </div>
      </Modal>

      {/* Settings Modal */}
      <Modal isOpen={showSettingsModal} onClose={() => setShowSettingsModal(false)} title="Group Settings">
         <div className="space-y-6">
            <div className="text-center">
               <div className="w-20 h-20 bg-slate-100 rounded-3xl flex items-center justify-center mx-auto mb-4">
                  <Settings className="w-10 h-10 text-slate-400" />
               </div>
               <h3 className="text-lg font-bold text-slate-900">Manage Group</h3>
            </div>

            <div className="space-y-4">
               <div>
                  <label htmlFor="edit-group-name" className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1 mb-2 block">Group Name</label>
                  <Input
                    id="edit-group-name"
                    placeholder="Enter group name"
                    className="h-14 rounded-2xl bg-slate-50 border-transparent focus:border-primary/20 text-base font-medium"
                    value={editGroupName}
                    maxLength={NAME_MAX_LENGTH}
                    onChange={(e) => setEditGroupName(e.target.value)}
                  />
               </div>

               <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                  <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0">
                      <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Simplify Payments</p>
                      <p className="mt-2 text-sm font-medium leading-relaxed text-slate-600">
                        Combine circular debts into the minimum transfers. Example: if A owes B and B owes C, the group can show A paying C directly.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setEditSimplifyDebts((current) => !current)}
                      className={`relative inline-flex h-8 w-14 shrink-0 rounded-full border transition-colors ${
                        editSimplifyDebts ? "border-primary bg-primary" : "border-slate-200 bg-white"
                      }`}
                      aria-pressed={editSimplifyDebts}
                      aria-label="Toggle simplified debt view"
                    >
                      <span
                        className={`absolute top-1 h-6 w-6 rounded-full bg-white shadow-sm transition-transform ${
                          editSimplifyDebts ? "translate-x-7" : "translate-x-1"
                        }`}
                      />
                    </button>
                  </div>
               </div>

               <div>
                  <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1 mb-2 block">Group Members ({group.members.length})</label>
                  <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                     {group.members.map((m: any) => (
                       <div key={m.userId} className="flex flex-col gap-3 rounded-2xl border border-slate-100/50 bg-slate-50 p-3 transition-colors hover:bg-slate-100/50 sm:flex-row sm:items-center sm:justify-between">
                          <div className="flex min-w-0 items-center gap-3">
                             <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center text-[10px] font-bold text-primary shrink-0">
                                {m.user.name?.substring(0, 2).toUpperCase() || "U"}
                             </div>
                             <div className="flex flex-col min-w-0">
                                <span className="flex flex-wrap items-center gap-1.5 text-sm font-bold text-slate-900">
                                   {m.user.name}
                                    {currentUserId === m.userId && <span className="text-[9px] text-primary bg-primary/10 px-1.5 py-0.5 rounded-md uppercase font-black">You</span>}
                                    {m.user.isPlaceholder && <span className="text-[9px] text-amber-600 bg-amber-100 px-1.5 py-0.5 rounded-md uppercase font-black">Guest</span>}
                                </span>
                                <span className="break-all text-[10px] font-medium text-slate-400">{m.user.isPlaceholder ? "No account" : m.user.email}</span>
                             </div>
                          </div>
                           <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                              <span
                                className={`flex items-center gap-1 rounded-lg border bg-white px-2.5 py-1.5 text-[10px] font-bold uppercase tracking-widest ${
                                  m.role === "ADMIN" ? "border-primary/15 text-primary" : "border-slate-100 text-slate-400"
                                }`}
                                title={m.role === "ADMIN" ? "Admin" : "Member"}
                              >
                                {m.role === "ADMIN" ? <ShieldCheck className="h-3.5 w-3.5" /> : <User className="h-3.5 w-3.5" />}
                                <span className="hidden sm:inline">{m.role}</span>
                              </span>
                              {isGroupAdmin && currentUserId !== m.userId && m.role !== "ADMIN" && !m.user.isPlaceholder && (
                                <button
                                  onClick={() => handlePromoteMember(m.userId)}
                                  className="flex h-9 w-9 items-center justify-center rounded-lg border border-primary/20 bg-primary/10 text-primary transition-colors hover:bg-primary/15 disabled:cursor-not-allowed disabled:opacity-60"
                                  disabled={isSaving}
                                  aria-label={`Make ${m.user.name} an admin`}
                                  title="Make admin"
                                >
                                  <ShieldCheck className="h-4 w-4" />
                                </button>
                              )}
                              {isGroupAdmin && currentUserId !== m.userId && (
                                <button
                                  onClick={() =>
                                    m.user.isPlaceholder
                                      ? openManageGuest(m.userId, m.user.name || "Guest")
                                      : setPendingAction({
                                          kind: "remove-member",
                                          memberId: m.userId,
                                          title: "Remove Member",
                                          message: "This member can only be removed after all of their balances in this group are settled.",
                                          confirmLabel: "Remove Member",
                                        })
                                  }
                                  className="flex h-9 w-9 items-center justify-center rounded-lg border border-rose-100 bg-rose-50 text-rose-600 transition-colors hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-60"
                                  disabled={isSaving}
                                  aria-label={`Remove ${m.user.name} from the group`}
                                  title={m.user.isPlaceholder ? "Manage guest" : "Remove member"}
                                >
                                  <UserMinus className="h-4 w-4" />
                                </button>
                              )}
                           </div>
                        </div>
                      ))}
                  </div>
               </div>
            </div>

            <div className="flex flex-col gap-3 pt-2">
              <Button
                className="w-full h-14 rounded-2xl text-base font-black shadow-lg shadow-primary/20 transition-all active:scale-95 bg-primary text-white"
                disabled={isSaving || !editGroupName.trim()}
                onClick={handleUpdateGroup}
              >
                {isSaving ? (
                  <span className="flex items-center justify-center gap-2">
                    <RupeeSpinner className="w-5 h-5" />
                    Saving...
                  </span>
                ) : "Save Changes"}
              </Button>
              <button
                className="w-full h-14 rounded-2xl text-base font-black transition-all active:scale-95 bg-slate-100 text-slate-600 hover:bg-slate-200"
                onClick={handleArchiveGroup}
                disabled={isSaving}
              >
                Archive Group
              </button>
              <button
                className="w-full h-14 rounded-2xl text-base font-black transition-all active:scale-95 bg-rose-50 text-rose-600 hover:bg-rose-100"
                onClick={handleDeleteGroup}
              >
                Delete Entire Group
              </button>
              <button
                className="w-full h-14 rounded-2xl text-base font-black transition-all active:scale-95 bg-white text-slate-600 hover:bg-slate-50 border border-slate-200"
                onClick={() =>
                  setPendingAction({
                    kind: "leave-group",
                    title: "Leave Group",
                    message: "You can only leave this group after all your balances are settled.",
                    confirmLabel: "Leave Group",
                  })
                }
                disabled={isSaving}
              >
                Leave Group
              </button>
            </div>
          </div>
      </Modal>

      <Modal
        isOpen={!!pendingAction}
        onClose={() => setPendingAction(null)}
        title={pendingAction?.title || "Confirm Action"}
      >
        <div className="space-y-6">
          <p className="text-sm font-medium text-slate-600 text-center">
            {pendingAction?.message}
          </p>
          <div className="flex flex-col gap-3 pt-2">
            <button
              className="w-full h-14 rounded-2xl text-base font-black transition-all active:scale-95 bg-rose-600 text-white hover:bg-rose-700 shadow-lg shadow-rose-600/20"
              onClick={confirmPendingAction}
              disabled={isSaving}
            >
              {isSaving ? (
                <span className="flex items-center justify-center gap-2">
                  <RupeeSpinner className="w-5 h-5" />
                  Working...
                </span>
              ) : pendingAction?.confirmLabel}
            </button>
            <Button
              variant="outline"
              className="w-full h-14 rounded-2xl text-base font-black border-slate-200"
              onClick={() => setPendingAction(null)}
              disabled={isSaving}
            >
              Cancel
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        isOpen={!!notice}
        onClose={() => setNotice(null)}
        title={notice?.title || "Notice"}
      >
        <div className="space-y-6">
          <p className="text-sm font-medium text-slate-600 text-center">
            {notice?.message}
          </p>
          <Button
            className="w-full h-14 rounded-2xl text-base font-black"
            onClick={() => setNotice(null)}
          >
            OK
          </Button>
        </div>
      </Modal>

      {/* Manage Guest Modal */}
      <Modal
        isOpen={!!manageGuest}
        onClose={() => { setManageGuest(null); setGuestBalances(null) }}
        title="Manage Guest"
      >
        <div className="space-y-6">
          <div className="text-center">
            <div className="w-16 h-16 bg-amber-100 rounded-3xl flex items-center justify-center mx-auto mb-3">
              <User className="w-8 h-8 text-amber-600" />
            </div>
            <h3 className="text-lg font-bold text-slate-900">{manageGuest?.name}</h3>
            <p className="text-sm text-slate-500 mt-1">
              A guest has no account. Settle all their balances before removing them.
            </p>
          </div>

          {loadingGuestBalances ? (
            <div className="flex items-center justify-center py-6">
              <RupeeSpinner className="w-6 h-6" />
            </div>
          ) : guestBalances && guestBalances.length > 0 ? (
            <div className="space-y-3">
              <label className="text-[10px] font-black uppercase tracking-widest text-slate-400 ml-1">
                Outstanding Balances
              </label>
              {guestBalances.map((balance) => (
                <div
                  key={balance.userId}
                  className="flex items-center justify-between gap-3 rounded-2xl border border-slate-100 bg-slate-50 p-3"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-bold text-slate-900">{balance.name || t("groupDetail.someone")}{formerMarker(balance.userId, balance.isFormerMember)}</p>
                    <p className="text-[11px] font-medium text-slate-500">
                      {balance.amount > 0
                        ? `Owes ${manageGuest?.name} ${formatCurrency(Math.abs(balance.amount))}`
                        : `${manageGuest?.name} owes ${formatCurrency(Math.abs(balance.amount))}`}
                    </p>
                  </div>
                  <Button
                    type="button"
                    className="h-10 shrink-0 rounded-xl px-4 text-xs font-black"
                    disabled={settlingGuestBalanceId === balance.userId}
                    onClick={() => handleSettleGuestBalance(balance)}
                  >
                    {settlingGuestBalanceId === balance.userId ? "..." : "Mark settled"}
                  </Button>
                </div>
              ))}
              {guestBalances.some((balance) => balance.isFormerMember === true && !currentMemberIds.has(balance.userId)) && (
                <p className="rounded-2xl border border-amber-100 bg-amber-50 px-4 py-3 text-xs font-medium text-amber-700 dark:border-amber-900/40 dark:text-amber-300">
                  {t("groupDetail.guestFormerMemberBalance")}
                </p>
              )}
            </div>
          ) : (
            <p className="rounded-2xl border border-dashed border-slate-200 bg-white px-4 py-4 text-center text-sm font-medium text-slate-500">
              All settled. This guest can now be removed.
            </p>
          )}

          <div className="flex flex-col gap-3 pt-2">
            <button
              className="w-full h-14 rounded-2xl text-base font-black transition-all active:scale-95 bg-rose-600 text-white hover:bg-rose-700 shadow-lg shadow-rose-600/20 disabled:cursor-not-allowed disabled:opacity-60"
              onClick={handleRemoveGuest}
              disabled={isSaving || loadingGuestBalances || !guestBalances || guestBalances.length > 0}
            >
              {isSaving ? (
                <span className="flex items-center justify-center gap-2">
                  <RupeeSpinner className="w-5 h-5" />
                  Removing...
                </span>
              ) : "Remove Guest"}
            </button>
            <Button
              variant="outline"
              className="w-full h-14 rounded-2xl text-base font-black border-slate-200"
              onClick={() => { setManageGuest(null); setGuestBalances(null) }}
              disabled={isSaving}
            >
              Close
            </Button>
          </div>
        </div>
      </Modal>

      {/* Delete Group Confirm Modal */}
      <Modal isOpen={showDeleteGroupConfirm} onClose={() => setShowDeleteGroupConfirm(false)} title="Are you sure?">
         <div className="space-y-6">
            <p className="text-sm font-medium text-slate-600 text-center">
               This will permanently delete <span className="font-bold text-slate-900">{group.name}</span>, all its members, and all its expenses. This action cannot be undone.
            </p>
            <div className="flex flex-col gap-3 pt-2">
              <button
                className="w-full h-14 rounded-2xl text-base font-black transition-all active:scale-95 bg-rose-600 text-white hover:bg-rose-700 shadow-lg shadow-rose-600/20"
                onClick={confirmDeleteGroup}
                disabled={isSaving}
              >
                {isSaving ? (
                  <span className="flex items-center justify-center gap-2">
                    <RupeeSpinner className="w-5 h-5" />
                    Deleting...
                  </span>
                ) : "Yes, Delete Group"}
              </button>
              <Button
                variant="outline"
                className="w-full h-14 rounded-2xl text-base font-black border-slate-200"
                onClick={() => setShowDeleteGroupConfirm(false)}
                disabled={isSaving}
              >
                Cancel
              </Button>
            </div>
         </div>
      </Modal>

      {/* Delete Expense Confirm Modal */}
      <Modal isOpen={!!deleteExpenseId} onClose={() => setDeleteExpenseId(null)} title="Delete Expense">
         <div className="space-y-6">
            <p className="text-sm font-medium text-slate-600 text-center">
               Are you sure you want to delete this expense? Math and total balances will be recalculated instantly.
            </p>
            <div className="flex flex-col gap-3 pt-2">
              <button
                className="w-full h-14 rounded-2xl text-base font-black transition-all active:scale-95 bg-rose-600 text-white hover:bg-rose-700 shadow-lg shadow-rose-600/20"
                onClick={confirmDeleteExpense}
                disabled={isSaving}
              >
                Delete Expense
              </button>
              <Button
                variant="outline"
                className="w-full h-14 rounded-2xl text-base font-black border-slate-200"
                onClick={() => setDeleteExpenseId(null)}
                disabled={isSaving}
              >
                Cancel
              </Button>
            </div>
         </div>
      </Modal>

      {/* Settle Up Modal */}
      <Modal isOpen={showSettleModal} onClose={() => setShowSettleModal(false)} title="Record Payment">
         <div className="space-y-6">
            <div className="text-center">
               <div className="w-20 h-20 bg-emerald-50 rounded-3xl flex items-center justify-center mx-auto mb-4">
                  <Check className="w-10 h-10 text-emerald-500" />
               </div>
               <h3 className="text-lg font-bold text-slate-900">Settling Up</h3>
               <p className="text-sm text-slate-500 mt-1">
                  {settlePayerId === (session?.user as any)?.id
                    ? t("groupDetail.settleModal.youPaid", { name: group.members.find((m: any) => m.userId === settleReceiverId)?.user?.name || settleCounterpartyName })
                    : t("groupDetail.settleModal.theyPaid", { name: group.members.find((m: any) => m.userId === settlePayerId)?.user?.name || settleCounterpartyName })}
               </p>
               {settleFormerCap !== null && (
                 <p className="mt-3 rounded-2xl border border-amber-100 bg-amber-50 px-4 py-2 text-xs font-medium text-amber-700 dark:border-amber-900/40 dark:text-amber-300">
                   {t("groupDetail.settleModal.formerMemberHint", { name: settleCounterpartyName, amount: formatCurrency(settleFormerCap) })}
                 </p>
               )}
            </div>

            <div className="space-y-4">
               <div className="relative">
                  <span className="absolute left-6 top-1/2 -translate-y-1/2 text-3xl font-black text-slate-300">₹</span>
                  <Input
                    type="number"
                    placeholder="0.00"
                    className="h-20 pl-14 text-3xl font-black rounded-3xl bg-slate-50 border-transparent focus:border-primary/40"
                    value={settleAmount}
                    onChange={(e) => setSettleAmount(e.target.value)}
                    autoFocus
                  />
               </div>
            </div>

            <Button
               className="w-full h-16 rounded-3xl text-lg font-black shadow-xl shadow-primary/30 transition-all active:scale-95 bg-primary hover:bg-primary/90 text-white"
               disabled={isSaving || !settleAmount || parseFloat(settleAmount) <= 0}
               onClick={handleSettleUp}
            >
               {isSaving ? (
                 <span className="flex items-center justify-center gap-2.5">
                   <RupeeSpinner className="w-5 h-5" />
                   Recording...
                 </span>
               ) : "Confirm Settlement"}
            </Button>
         </div>
      </Modal>

      {/* UPI pay sheet */}
      {upiTarget && (
        <UpiPickerSheet
          open={upiPickerOpen}
          amount={upiTarget.amount}
          receiverName={upiTarget.receiverName}
          receiverUpiId={upiTarget.upiId}
          groupName={upiTarget.groupName}
          onPay={handleUpiPay}
          onAlreadyPaid={handleAlreadyPaid}
          onClose={() => setUpiPickerOpen(false)}
        />
      )}

      {/* UPI payment-return confirmation */}
      <PaymentConfirmModal
        payment={pendingPayment}
        onConfirmed={invalidateGroup}
        onDismiss={() => setPendingPayment(null)}
        showToast={showToast}
      />

      {/* Toast notifications */}
      {toast && <Toast toast={toast} onDismiss={dismissToast} />}

    </div>
  )
}
