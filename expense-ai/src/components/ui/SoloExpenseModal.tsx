import { useState, useEffect } from "react"
import { Modal } from "./Modal"
import { Button } from "./Button"
import { Input } from "./Input"
import { User, Search, Check, UserPlus } from "lucide-react"
import { RupeeSpinner } from "@/components/ui/RupeeSpinner"
import { EXPENSE_CATEGORIES, inferExpenseCategory } from "@/lib/expense-categories"
import { DESCRIPTION_MAX_LENGTH, IDEMPOTENCY_KEY_REUSED, NAME_MAX_LENGTH, TRANSACTION_DATE_MIN, createRequestHeaders, readApiError, transactionDateMax } from "@/lib/api-client"
import { useSubmitGuard } from "@/hooks/useSubmitGuard"
import { useLanguage } from "@/contexts/LanguageContext"

interface SoloExpenseModalProps {
  isOpen: boolean
  onClose: () => void
  onSuccess: () => void
}

function localDateStr() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
}

export function SoloExpenseModal({ isOpen, onClose, onSuccess }: SoloExpenseModalProps) {
  const [email, setEmail] = useState("")
  const [amount, setAmount] = useState("")
  const [description, setDescription] = useState("")
  const [category, setCategory] = useState("OTHER")
  const [transactionDate, setTransactionDate] = useState(localDateStr())
  const [isSaving, setIsSaving] = useState(false)
  const [error, setError] = useState("")
  const [friends, setFriends] = useState<any[]>([])
  const [loadingFriends, setLoadingFriends] = useState(false)
  const [selectedFriend, setSelectedFriend] = useState<any>(null)
  const [guests, setGuests] = useState<any[]>([])
  const [showGuestInput, setShowGuestInput] = useState(false)
  const [newGuestName, setNewGuestName] = useState("")
  const [isAddingGuest, setIsAddingGuest] = useState(false)
  const saveGuard = useSubmitGuard()
  const guestGuard = useSubmitGuard()
  const { t } = useLanguage()

  useEffect(() => {
    if (isOpen) {
      saveGuard.reset()
      guestGuard.reset()
      fetchFriends()
      fetchGuests()
    }
  }, [isOpen, saveGuard, guestGuard])

  const fetchFriends = async () => {
    setLoadingFriends(true)
    try {
      const res = await fetch("/api/friends")
      if (res.ok) setFriends(await res.json())
    } catch {
      // The suggestions are optional; the email field still works without them.
    } finally {
      setLoadingFriends(false)
    }
  }

  const fetchGuests = async () => {
    try {
      const res = await fetch("/api/solo/guests")
      if (res.ok) {
        const data = await res.json()
        setGuests((data.guests || []).map((g: any) => ({ ...g, isPlaceholder: true })))
      }
    } catch {
      // Same as friends: guests can still be added by name.
    }
  }

  const handleAddGuest = async () => {
    const name = newGuestName.trim()
    if (!name) return
    const idempotencyKey = guestGuard.start()
    if (!idempotencyKey) return
    setIsAddingGuest(true)
    setError("")
    let succeeded = false
    let errorCode: string | undefined
    try {
      const res = await fetch("/api/solo/guests", {
        method: "POST",
        headers: createRequestHeaders(idempotencyKey),
        body: JSON.stringify({ name }),
      })
      if (res.ok) {
        succeeded = true
        const data = await res.json()
        const guest = { ...data.guest, isPlaceholder: true }
        setGuests((current) => [...current, guest])
        setSelectedFriend(guest)
        setNewGuestName("")
        setShowGuestInput(false)
      } else {
        const { message, code } = await readApiError(res)
        errorCode = code
        if (code === IDEMPOTENCY_KEY_REUSED) void fetchGuests()
        setError(code === IDEMPOTENCY_KEY_REUSED ? t("common.alreadySubmitted") : message || "Failed to add guest")
      }
    } catch {
      setError("Something went wrong")
    } finally {
      guestGuard.finish(succeeded, errorCode)
      setIsAddingGuest(false)
    }
  }

  const handleSave = async () => {
    const hasRecipient = selectedFriend ? true : Boolean(email.trim())
    if (!hasRecipient || !amount || !description) {
      setError("Please fill all fields")
      return
    }

    const idempotencyKey = saveGuard.start()
    if (!idempotencyKey) return
    setIsSaving(true)
    setError("")
    let succeeded = false
    let errorCode: string | undefined

    try {
      let friendId = selectedFriend?.id

      // Guests carry their own id — only resolve by email for a typed address.
      if (!friendId) {
        const userRes = await fetch(`/api/users/find?email=${encodeURIComponent(email.trim())}`)
        if (!userRes.ok) {
            // 400 (own email, bad address) and 429 carry their own reason.
            const body = userRes.status === 404 ? null : await userRes.json().catch(() => null)
            setError(body?.message ?? "User not found by that email. Ask them to join SplitKaro!")
            setIsSaving(false)
            return
        }
        const friend = await userRes.json()
        friendId = friend.id
      }

      const res = await fetch("/api/expenses", {
        method: "POST",
        headers: createRequestHeaders(idempotencyKey),
        body: JSON.stringify({
          amount: parseFloat(amount),
          description,
          category,
          groupId: null,
          transactionDate,
          splits: [{ userId: friendId, amount: parseFloat(amount) }]
        })
      })

      if (res.ok) {
        succeeded = true
        setAmount("")
        setDescription("")
        setCategory("OTHER")
        setTransactionDate(localDateStr())
        setEmail("")
        setSelectedFriend(null)
        setShowGuestInput(false)
        setNewGuestName("")
        onSuccess()
        onClose()
      } else {
        const { message, code } = await readApiError(res)
        errorCode = code
        setError(code === IDEMPOTENCY_KEY_REUSED ? t("common.alreadySubmitted") : message || "Failed to save")
      }
    } catch {
      setError("Something went wrong")
    } finally {
      saveGuard.finish(succeeded, errorCode)
      setIsSaving(false)
    }
  }

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Individual Payment">
      <div className="space-y-6">
        <div className="text-center">
            <div className="w-20 h-20 bg-primary/10 rounded-3xl flex items-center justify-center mx-auto mb-2">
                <User className="w-10 h-10 text-primary" />
            </div>
            <p className="text-sm text-slate-500 font-medium">Record a payment for a friend</p>
        </div>

        <div className="space-y-5">
          {/* Friend Selection */}
          <div className="space-y-3">
            <label className="text-[10px] font-black text-slate-400 gap-1 flex items-center uppercase tracking-widest ml-1">
               Friend
            </label>
            
            {(friends.length > 0 || guests.length > 0) && !selectedFriend && (
               <div className="flex flex-wrap gap-2 max-h-32 overflow-y-auto p-1">
                 {friends.map(f => (
                   <button
                     key={f.id}
                     onClick={() => setSelectedFriend(f)}
                     className="flex items-center gap-2 px-3 py-2 bg-slate-50 border border-slate-100 rounded-xl hover:border-primary/30 transition-all active:scale-95 group text-left"
                   >
                     <div className="w-7 h-7 bg-white rounded-lg flex items-center justify-center text-[10px] font-bold text-slate-400 group-hover:bg-primary group-hover:text-white transition-colors">
                        {f.name?.substring(0, 2).toUpperCase() || "??"}
                     </div>
                     <span className="text-xs font-bold text-slate-700 truncate max-w-[100px]">{f.name || f.email}</span>
                   </button>
                 ))}
                 {guests.map(g => (
                   <button
                     key={g.id}
                     onClick={() => setSelectedFriend(g)}
                     className="flex items-center gap-2 px-3 py-2 bg-amber-50 border border-amber-100 rounded-xl hover:border-amber-300 transition-all active:scale-95 group text-left"
                   >
                     <div className="w-7 h-7 bg-white rounded-lg flex items-center justify-center text-[10px] font-bold text-amber-500">
                        {g.name?.substring(0, 2).toUpperCase() || "??"}
                     </div>
                     <span className="text-xs font-bold text-amber-700 truncate max-w-[100px]">{g.name}</span>
                     <span className="text-[8px] font-black uppercase tracking-wider text-amber-500 bg-amber-100 px-1 py-0.5 rounded">Guest</span>
                   </button>
                 ))}
               </div>
            )}

            {selectedFriend ? (
              <div className="flex items-center justify-between p-3 bg-primary/5 border border-primary/20 rounded-2xl animate-in zoom-in-95 duration-200">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 bg-primary rounded-xl flex items-center justify-center text-white font-black text-xs">
                    {selectedFriend.name?.substring(0, 2).toUpperCase() || "??"}
                  </div>
                  <div>
                    <p className="text-sm font-black text-slate-900 leading-none mb-1">{selectedFriend.name}</p>
                    <p className="text-[10px] font-bold text-primary/60">
                      {selectedFriend.isPlaceholder ? "Guest · no account" : selectedFriend.email}
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => setSelectedFriend(null)}
                  className="text-[10px] font-black uppercase tracking-tight text-slate-400 hover:text-slate-600 bg-white px-2 py-1 rounded-lg border border-slate-100"
                >
                  Change
                </button>
              </div>
            ) : showGuestInput ? (
              <div className="rounded-2xl border border-amber-100 bg-amber-50/60 p-3 space-y-2">
                <div className="flex items-stretch gap-2">
                  <Input
                    placeholder="Guest name, e.g. Rahul"
                    value={newGuestName}
                    maxLength={NAME_MAX_LENGTH}
                    autoFocus
                    onChange={(e) => { setNewGuestName(e.target.value); setError("") }}
                    onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); handleAddGuest() } }}
                    className="h-12 flex-1 rounded-xl bg-white border-amber-200 text-sm font-bold text-slate-700"
                  />
                  <Button
                    type="button"
                    onClick={handleAddGuest}
                    disabled={isAddingGuest || !newGuestName.trim()}
                    className="h-12 shrink-0 rounded-xl px-4 text-xs font-black"
                  >
                    {isAddingGuest ? "..." : "Add"}
                  </Button>
                </div>
                <button
                  type="button"
                  onClick={() => { setShowGuestInput(false); setNewGuestName("") }}
                  className="text-[10px] font-black uppercase tracking-wider text-slate-400 hover:text-slate-600"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="relative">
                    <Input
                        placeholder="Or enter friend's email..."
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        className="h-14 rounded-2xl pl-12 bg-slate-50 border-slate-100 focus:bg-white transition-all shadow-sm"
                    />
                    <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-300" />
                </div>
                <button
                  type="button"
                  onClick={() => setShowGuestInput(true)}
                  className="flex items-center gap-1.5 text-[11px] font-black text-amber-600 hover:text-amber-700 ml-1"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  Add a guest (no account)
                </button>
              </div>
            )}
          </div>

          <div className="grid grid-cols-3 gap-3">
             <div>
                <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1 mb-2 block">Amount</label>
                <div className="relative">
                    <Input
                        type="number"
                        placeholder="0.00"
                        value={amount}
                        onChange={(e) => setAmount(e.target.value)}
                        className="h-14 rounded-2xl pl-8 bg-slate-50 border-slate-100 text-base font-black text-slate-900 focus:bg-white transition-all"
                    />
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 font-bold text-slate-400 text-sm">₹</span>
                </div>
              </div>

              <div>
                <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1 mb-2 block">Description</label>
                <Input
                    placeholder="Coffee, Rent…"
                    value={description}
                    maxLength={DESCRIPTION_MAX_LENGTH}
                    onChange={(e) => setDescription(e.target.value)}
                    onBlur={() => {
                      if (description.trim() && category === "OTHER") {
                        setCategory(inferExpenseCategory(description))
                      }
                    }}
                    className="h-14 rounded-2xl bg-slate-50 border-slate-100 focus:bg-white transition-all font-bold text-slate-700"
                />
              </div>

              <div>
                <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1 mb-2 block">Date</label>
                <div className="h-14 rounded-2xl overflow-hidden bg-slate-50 border border-slate-100 focus-within:border-primary/20 transition-colors">
                  <input
                    type="date"
                    value={transactionDate}
                    min={TRANSACTION_DATE_MIN}
                    max={transactionDateMax()}
                    onChange={(e) => setTransactionDate(e.target.value)}
                    className="h-full w-full bg-transparent px-3 text-sm font-bold text-slate-700 outline-none"
                  />
                </div>
              </div>
          </div>

          <div>
            <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1 mb-2 block">Category</label>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {EXPENSE_CATEGORIES.map((item) => {
                const isSelected = category === item.value

                return (
                  <button
                    key={item.value}
                    type="button"
                    onClick={() => setCategory(item.value)}
                    className={`rounded-2xl border px-3 py-3 text-left text-xs font-black transition-all ${
                      isSelected
                        ? "border-primary bg-primary/10 text-primary shadow-sm"
                        : "border-slate-100 bg-slate-50 text-slate-500 hover:border-primary/20 hover:text-slate-700"
                    }`}
                  >
                    {item.label}
                  </button>
                )
              })}
            </div>
          </div>
        </div>

        {error && <p className="text-xs font-bold text-rose-500 text-center animate-in shake duration-300 bg-rose-50 py-2 rounded-xl border border-rose-100 dark:text-rose-400 dark:bg-rose-900/20 dark:border-rose-800/40">{error}</p>}

        <Button
          onClick={handleSave}
          disabled={isSaving}
          className="w-full h-15 rounded-2xl text-base font-black shadow-[0_10px_30px_-10px_rgba(var(--primary),0.5)] active:scale-95 py-7"
        >
          {isSaving ? <RupeeSpinner className="w-5 h-5 mr-2" /> : <Check className="w-5 h-5 mr-4 stroke-[4]" />}
          Save Individual Payment
        </Button>
      </div>
    </Modal>
  )
}

