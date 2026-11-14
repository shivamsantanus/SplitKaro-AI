// Generated from docs/native-app/api-types.ts by `npm run sync-shared`. Edit that file, not this one.
// SplitKaro API types for the native app.
// Source: expense-ai/ working tree, 2026-10-22 (Phase 6). Companion to docs/native-app/API_CONTRACT.md.
// Self-contained (no imports). The route code is the source of truth: if a response disagrees, fix this file.
// Dates are ISO-8601 UTC strings. Amounts are JSON numbers (Prisma Float, INR). Since Phase 4 every amount is rounded
// to paise on write (at most 100,000,000 = Rs 10 crore); rows written earlier may be unrounded.
// Debt sign everywhere: amount > 0 = that person owes you (or the subject member); amount < 0 = you owe them.
// A balance is settled only when it rounds to 0 paise (|x| < 0.005); every row the server sends is >= 0.01.

// ---------- Primitives ----------

export type UUID = string;
export type ISODateString = string;
// "YYYY-MM-DD" from the device's local calendar; stored server-side as UTC midnight.
export type LocalDateString = string;
// "YYYY-MM"
export type MonthKey = string;

export type SoloGroupId = "solo-transactions";
export type GroupRole = "ADMIN" | "MEMBER";
export type TransactionType = "EXPENSE" | "INCOME";

export type ExpenseCategory =
  | "FOOD"
  | "TRANSPORT"
  | "GROCERIES"
  | "ENTERTAINMENT"
  | "TRAVEL"
  | "RENT"
  | "SHOPPING"
  | "BILLS"
  | "HEALTH"
  | "OTHER";

export type IncomeCategory =
  | "SALARY"
  | "FREELANCE"
  | "BUSINESS"
  | "CASHBACK"
  | "REWARDS"
  | "INTEREST"
  | "REFUND"
  | "GIFT"
  | "OTHER_INCOME";

export type TransactionCategory = ExpenseCategory | IncomeCategory;

// ---------- Errors and generic bodies ----------

// Machine-readable error codes (API_CONTRACT.md §1.4). Branch on these, not on the message.
export type ApiErrorCode =
  // 429, AI parse (both parse routes; the bots share the budget).
  | "rate_limited"
  | "daily_limit"
  // 409 + Retry-After: 1, create POSTs: the same Idempotency-Key and body is still being processed.
  | "IDEMPOTENCY_IN_PROGRESS"
  // 422, create POSTs: the Idempotency-Key was used with a different body.
  | "IDEMPOTENCY_KEY_REUSED"
  // 409, DELETE /api/groups/:id: some balance (former members included) is not settled.
  | "GROUP_UNSETTLED"
  // 409, PUT /api/groups/:id turning simplifyDebts off while a former member has a balance.
  | "FORMER_MEMBER_BALANCES"
  // 409, PUT/DELETE /api/expenses/:id: the group expense's stored or new payer/splits name a former member.
  | "EXPENSE_HAS_FORMER_MEMBER"
  // 400, leave / remove member: the member still has a balance (message unchanged from Phase 3).
  | "MEMBER_UNSETTLED"
  // 400, group settlement with a former member: larger than the shown balance (or the balance is 0).
  | "FORMER_MEMBER_SETTLEMENT_TOO_LARGE"
  // 400, group settlement with a former member: moves the balance away from zero.
  | "FORMER_MEMBER_SETTLEMENT_DIRECTION"
  // 403, PUT/DELETE /api/expenses/:id (Phase 7, Q33): only the person who added it may change it.
  | "EXPENSE_NOT_YOURS"
  // 403, group settlement (Phase 7, Q29): you are neither the payer nor the receiver (guest rules: see GroupSettlementInput).
  | "SETTLEMENT_NOT_PARTY"
  // 403, DELETE /api/settlements/:id (Phase 7, Q31): you didn't record it and couldn't record it now.
  | "SETTLEMENT_UNDO_FORBIDDEN"
  // 409, DELETE /api/me (Phase 11): a balance is not settled; the body is DeleteAccountUnsettledBody.
  | "ACCOUNT_UNSETTLED"
  // 409 (Phase 11): DELETE or PUT of an individual expense, or DELETE /api/settlements/:id (group or individual),
  // whose payer, receiver or splits name a deleted account. Its balances must stay at zero.
  | "PARTICIPANT_DELETED";

// Every app route's error body since Phase 3. Malformed, empty, non-object or over-256,000-byte JSON is
// 400 "Invalid request body"; internal failures are 500 "Something went wrong"; a busy DB (lock wait over 5 s,
// transaction timeout, pool exhausted, deadlock) is 503 "The server is busy, please try again" with Retry-After: 1;
// a concurrent-delete race with no route-specific answer is 404 "Not found".
export interface ApiErrorBody {
  message: string;
  // Add-by-email 404/400 only: the caller's own normalised inputs that failed.
  emails?: string[];
  // Present only on the errors listed in ApiErrorCode.
  code?: ApiErrorCode;
}

// No app route returns this since Phase 3 (only the bot webhooks use `error`).
export interface ParseErrorBody {
  error: string;
}

export type AnyErrorBody = ApiErrorBody | ParseErrorBody;

export interface MessageResponse {
  message: string;
}

// ---------- Idempotency (create POSTs, API_CONTRACT.md §1.10) ----------

// Request header. Optional; 8-128 chars of A-Z a-z 0-9 _ . : - (a UUID fits); anything else is 400
// "Invalid Idempotency-Key". One key per logical submission, reused with the identical body on every retry.
export const IDEMPOTENCY_KEY_HEADER = "Idempotency-Key";
export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_.:-]{8,128}$/;
// Response header on a replayed 2xx (value "true"). Nothing was written, cleared or published again.
export const IDEMPOTENT_REPLAYED_HEADER = "Idempotent-Replayed";
// Stored 2xx answers are kept this long; non-2xx answers release the key. Redis down = no dedup (fail open).
export const IDEMPOTENCY_RETENTION_SECONDS = 86400;

// The routes that honour the header; every other route ignores it.
export type IdempotentRoute =
  | "POST /api/groups"
  | "POST /api/groups/:groupId/members"
  | "POST /api/groups/:groupId/members/placeholder"
  | "POST /api/expenses"
  | "POST /api/groups/:groupId/expenses"
  | "POST /api/settlements"
  | "POST /api/groups/:groupId/settlements"
  | "POST /api/solo/guests"
  | "POST /api/personal/transactions"
  | "POST /api/personal/transactions/batch";

export interface IdempotencyRequestHeaders {
  "Idempotency-Key"?: string;
}

// ---------- Shared references ----------

export interface UserRef {
  id: UUID;
  name: string | null;
  // Guests have placeholder+<uuid>@splitkaro.local; never display it.
  email: string;
}

export interface UserNameRef {
  id: UUID;
  name: string | null;
}

export interface NameOnlyRef {
  name: string | null;
}

// Name is never null: a missing or blank name is "Someone".
export interface DisplayNameRef {
  id: UUID;
  name: string;
}

// No email. Used by group expense lists, group settlements and the solo detail.
export interface ParticipantRef {
  id: UUID;
  name: string | null;
  isPlaceholder: boolean;
}

export interface GroupRef {
  id: UUID;
  name: string;
}

export interface DebtSummary {
  userId: UUID;
  name: string;
  amount: number;
}

// Real-group debt rows (list, detail): full ledger, whole paise, >= 0.01.
export interface GroupDebtSummary extends DebtSummary {
  // True when this person has left the group (removed guests included). Show their name with a "left" marker;
  // a payment with them is capped at this amount.
  isFormerMember: boolean;
}

export interface SplitInput {
  userId: UUID;
  amount: number;
}

export interface CategoryTotal<C extends string = string> {
  category: C;
  // English label from the server; localise from `category`.
  label: string;
  amount: number;
  count: number;
}

// ---------- Auth (/api/mobile/auth/*) ----------

export type MobilePlatform = "ios" | "android";

export interface DeviceInfo {
  platform?: MobilePlatform;
  // Trimmed and cut to 100 characters server-side.
  deviceName?: string;
}

// The ID token must carry a nonce from POST /api/mobile/auth/google/nonce in its `nonce` claim;
// the nonce is not sent in this body.
export interface GoogleSignInRequest extends DeviceInfo {
  idToken: string;
}

// POST /api/mobile/auth/google/nonce. Fetch a fresh one for every sign-in attempt; single use.
export interface GoogleSignInNonce {
  // 48 base64url characters; opaque to the client.
  nonce: string;
  // 10 minutes after issue.
  expiresAt: ISODateString;
}

// Non-production servers only (404 in production).
export interface DevSignInRequest extends DeviceInfo {
  email: string;
  password: string;
}

export interface RefreshRequest {
  refreshToken: string;
}

export interface LogoutRequest {
  refreshToken: string;
}

export interface AuthUser {
  id: UUID;
  email: string;
  name: string | null;
}

// Returned by google, dev and refresh (status 200). The access token is an opaque encrypted JWE.
export interface AuthTokens {
  accessToken: string;
  accessTokenExpiresAt: ISODateString;
  refreshToken: string;
  refreshTokenExpiresAt: ISODateString;
  user: AuthUser;
}

export interface RevokeAllSessionsResponse {
  revoked: number;
}

// ---------- Profile and people ----------

export interface MeProfile {
  id: UUID;
  name: string | null;
  email: string;
  // PII: never log.
  upiId: string | null;
  createdAt: ISODateString;
}

// At least one field. name: trimmed, 1-100 characters. upiId: null, "" or whitespace clears it; at most 100 characters.
export interface UpdateMeRequest {
  name?: string;
  upiId?: string | null;
}

export type UpdateMeResponse = MeProfile;

// DELETE /api/me (Phase 11). Bearer or cookie. Exactly { confirm: true }: any other body (missing, false,
// "true", 1, non-JSON, not an object) is 400. Errors: 401, 400, 404 (no user, e.g. already deleted),
// 409 ACCOUNT_UNSETTLED (DeleteAccountUnsettledBody), 429 (10 attempts per 10 minutes), 503, 500.
// On 200 the account is anonymised and every session ends: bearer tokens get 401 on the next call, refresh
// tokens 401, and a web cookie resolves to no user (404 "User not found"). Sign out locally; don't call logout.
export interface DeleteAccountRequest {
  confirm: true;
}

export type DeleteAccountResponse = MessageResponse;

// GET /api/me/deletion (Phase 11). Bearer or cookie; read only. Errors: 401, 404 (no user), 429 (its own 30
// per 10 minutes), 500. The same first pass as DELETE /api/me: when allowed is false, groups and
// hasIndividualBalances are what the DELETE's 409 would carry. allowed true can still turn into a 409 (a race).
// An older server without the route answers 404 (not "User not found") or 405: fall back to the DELETE.
export interface AccountDeletionCheck {
  allowed: boolean;
  groups: UnsettledAccountGroup[];
  hasIndividualBalances: boolean;
}

export interface UnsettledAccountGroup {
  id: UUID;
  name: string;
  // false: a group the user left whose ledger still shows them with a balance (legacy data). They can't
  // open it (detail is 403); its current members have to record the payment.
  isMember: boolean;
}

export interface DeleteAccountUnsettledBody extends ApiErrorBody {
  code: "ACCOUNT_UNSETTLED";
  message: "Settle all your balances before deleting your account";
  // Sorted by name. Every group where the user's balance is not zero (same rule as leaving), plus a group only
  // they can still open (the other members are guests) where someone who left still has a balance.
  groups: UnsettledAccountGroup[];
  // An open individual-payment balance between the user (or their own guests) and anyone else.
  hasIndividualBalances: boolean;
}

export interface Friend {
  id: UUID;
  name: string | null;
  email: string;
  // Present only on entries found through individual payments; ignore it.
  isPlaceholder?: false;
}

export type FriendsResponse = Friend[];

export interface FindUserQuery {
  email: string;
}

// No email. Looking yourself up is a 400; 20 lookups per minute per user.
export type FindUserResponse = UserNameRef;

// ---------- Groups: list ----------

export interface GroupRow {
  id: UUID;
  name: string;
  isArchived: boolean;
  simplifyDebts: boolean;
  createdAt: ISODateString;
  updatedAt: ISODateString;
  createdById: UUID;
}

export interface GroupListQuery {
  // true returns only archived groups; serialise as ?archived=true.
  archived?: boolean;
}

export interface RealGroupSummary {
  id: UUID;
  name: string;
  // Raw sum of every expense in the group (ex-members included).
  totalSpent: number;
  // Your net over the full ledger (former members included), whole paise; > 0 means you are owed overall.
  yourBalance: number;
  // Simplified transfers (simplifyDebts true) or pairwise, as your slice; same rules as GroupDetail.debts.
  debts: GroupDebtSummary[];
  // First two characters of each name, upper-cased ("RA" for "Rahul Sharma"; "??" when no name), guests included.
  members: string[];
  simplifyDebts: boolean;
  isSolo?: undefined;
}

export interface SoloGroupSummary {
  id: SoloGroupId;
  // "Individual Payments"
  name: string;
  // Every individual expense you paid, settled ones included.
  totalSpent: number;
  // Summed in whole paise.
  yourBalance: number;
  // Whole paise; name falls back to "Someone". No isFormerMember.
  debts: DebtSummary[];
  // ["👤"]
  members: string[];
  isSolo: true;
}

export type GroupSummary = RealGroupSummary | SoloGroupSummary;

// Real groups in undefined order, then the solo entry last (only while some individual balance is >= 0.01).
export type GroupListResponse = GroupSummary[];

// Cleaned (NFC, invisible characters stripped, whitespace collapsed, trimmed); 1-100 code points.
export interface CreateGroupRequest {
  name: string;
}

export type CreateGroupResponse = GroupRow;

// ---------- Groups: detail ----------

export interface GroupMemberRow {
  // GroupMember.id; never used in URLs.
  id: UUID;
  role: GroupRole;
  createdAt: ISODateString;
  groupId: UUID;
  // Use this as :memberId.
  userId: UUID;
}

export interface GroupMemberUser {
  id: UUID;
  name: string | null;
  email: string;
  // PII. Your own on your entry. For another member, non-null only while you owe them and they have acted
  // in the group; always null for guests (former members never appear here). Treat null as "pay manually".
  upiId: string | null;
  isPlaceholder: boolean;
}

export interface GroupMember extends GroupMemberRow {
  user: GroupMemberUser;
}

export interface ExpenseRow {
  id: UUID;
  description: string;
  // ExpenseCategory when written by current code; normalise unknown values to "OTHER".
  category: string;
  amount: number;
  transactionDate: ISODateString;
  createdAt: ISODateString;
  updatedAt: ISODateString;
  // null = individual payment.
  groupId: UUID | null;
  paidById: UUID;
  // Who added it (Phase 7). Present only on the individual-payment create and on PUT responses; null on rows
  // saved before it was tracked. Lists and the feed never carry it: use canManage there.
  createdById?: UUID | null;
}

export interface GroupDetailExpenseSplit {
  id: UUID;
  amount: number;
  expenseId: UUID;
  userId: UUID;
  user: NameOnlyRef;
}

export interface GroupDetailExpense extends ExpenseRow {
  groupId: UUID;
  // The payer may be an ex-member. isPlaceholder since Phase 7.
  payer: NameOnlyRef & { isPlaceholder: boolean };
  splits: GroupDetailExpenseSplit[];
  // Phase 7 (Q33): true when you may edit or delete it. That is the person who added it; for rows from before
  // that was tracked, or whose adder has left the group, the payer; for a guest payer, any group admin.
  // A true value can still be refused with 409 EXPENSE_HAS_FORMER_MEMBER.
  canManage: boolean;
}

export interface GroupDetailSettlement {
  id: UUID;
  amount: number;
  createdAt: ISODateString;
  groupId: UUID;
  payerId: UUID;
  receiverId: UUID;
  // isPlaceholder since Phase 7.
  payer: ParticipantRef;
  receiver: ParticipantRef;
  // Phase 7 (Q31): true when you may undo it (DELETE /api/settlements/:id): you recorded it, you are its payer or
  // receiver, or a guest is on one side and you are an admin.
  canUndo: boolean;
}

export interface GroupDebt {
  fromUserId: UUID;
  // "Someone" when the name is missing or blank.
  fromName: string;
  toUserId: UUID;
  toName: string;
  // Whole paise, always >= 0.01.
  amount: number;
  // True when either side has left the group.
  isFormerMember: boolean;
}

export interface GroupDetail extends GroupRow {
  // Unordered; current members only; guests included.
  members: GroupMember[];
  // All expenses, transactionDate desc, no pagination.
  expenses: GroupDetailExpense[];
  // createdAt desc.
  settlements: GroupDetailSettlement[];
  // Your view over the full ledger (former members included), whole paise, >= 0.01.
  debts: GroupDebtSummary[];
  // Everyone's view: simplified transfers, or every pair netted.
  groupDebts: GroupDebt[];
  isSolo?: undefined;
}

export type SoloParticipant = ParticipantRef;

export type SoloSettlementParticipant = ParticipantRef;

// Usually a ParticipantRef. Your own fallback entry ({ name: tokenName || "You", email }) survives only while
// you appear in no individual expense or settlement.
export interface SoloMemberUser {
  id?: UUID;
  name: string | null;
  email?: string;
  isPlaceholder?: boolean;
}

export interface SoloMember {
  userId: UUID;
  user: SoloMemberUser;
}

export interface SoloDetailExpenseSplit {
  id: UUID;
  amount: number;
  expenseId: UUID;
  userId: UUID;
  user: SoloParticipant;
}

export interface SoloDetailExpense extends ExpenseRow {
  groupId: null;
  payer: SoloParticipant;
  // True when you paid, or the payer is a guest you created.
  youActAsPayer: boolean;
  // Phase 7 (Q33): true when you may edit or delete it: you added it, or, for rows from before that was
  // tracked, youActAsPayer. When true, splits holds every share.
  canManage: boolean;
  // Only your own split when both youActAsPayer and canManage are false; amount is still the full total.
  splits: SoloDetailExpenseSplit[];
}

export interface SoloDetailSettlement {
  id: UUID;
  amount: number;
  createdAt: ISODateString;
  groupId: null;
  payerId: UUID;
  receiverId: UUID;
  payer: SoloSettlementParticipant;
  receiver: SoloSettlementParticipant;
  // Always true: you are one side, and either side may undo it (Phase 7, Q31).
  canUndo: true;
}

export interface SoloDebtSummary {
  userId: UUID;
  // "Someone" when the counterparty has no name.
  name: string;
  // Summed in whole paise, >= 0.01 in magnitude; rows netting to 0 paise are omitted.
  amount: number;
}

export interface SoloGroupDetail {
  id: SoloGroupId;
  name: string;
  isSolo: true;
  simplifyDebts: false;
  members: SoloMember[];
  // createdAt desc.
  expenses: SoloDetailExpense[];
  // Unordered.
  settlements: SoloDetailSettlement[];
  debts: SoloDebtSummary[];
}

export type GroupDetailResponse = GroupDetail | SoloGroupDetail;

// ---------- Groups: summary and feed (Phase 6, Q20) ----------

// Both read the same cached detail as GET /api/groups/:groupId (same checks: 401, 404 user, 403 non-member
// or missing group; the feed checks limit and cursor right after 401, so a bad one is 400 first), so they
// are always consistent with it and with each other.

export interface GroupCategoryTotal {
  // Raw stored value; "OTHER" when empty.
  category: string;
  // Raw float sum, as the web's Insights.
  total: number;
  count: number;
}

// The web's group Insights over every expense, so a paged client shows the same numbers.
// Raw float sums (not paise): format with roundCurrencyAmount before display.
export interface GroupStats {
  expenseCount: number;
  settlementCount: number;
  // Sum of every expense amount.
  total: number;
  // Sum of your splits.
  myShare: number;
  // Sum of expenses where paidById is you (a guest you own paying doesn't count).
  iPaid: number;
  // Sum of settlements you paid.
  settledOut: number;
  // Sorted by total desc.
  categories: GroupCategoryTotal[];
}

// GET /api/groups/:groupId/summary: the detail without expenses and settlements, plus stats.
export type GroupSummaryView = Omit<GroupDetail, "expenses" | "settlements"> & { stats: GroupStats };
export type SoloGroupSummaryView = Omit<SoloGroupDetail, "expenses" | "settlements"> & { stats: GroupStats };
export type GroupSummaryResponse = GroupSummaryView | SoloGroupSummaryView;

export interface GroupFeedQuery {
  // 1-100, default 30. Anything else is 400 "Invalid limit".
  limit?: number;
  // nextCursor from the previous page; opaque. A malformed one is 400 "Invalid cursor".
  cursor?: string;
}

export type GroupFeedItem =
  | ({ kind: "expense" } & GroupDetailExpense)
  | ({ kind: "settlement" } & GroupDetailSettlement);
export type SoloFeedItem =
  | ({ kind: "expense" } & SoloDetailExpense)
  | ({ kind: "settlement" } & SoloDetailSettlement);

// GET /api/groups/:groupId/feed: expenses and settlements merged, newest first by transactionDate
// (settlements: createdAt), ties broken by id desc. Keyset paging: a row added or removed between pages
// never makes the next page repeat or skip older rows. nextCursor is null on the last page.
export interface GroupFeedPage<Item = GroupFeedItem | SoloFeedItem> {
  items: Item[];
  nextCursor: string | null;
}

// ---------- Groups: mutations ----------

// All optional. name: cleaned, at most 100 code points; blank = no rename; equal to the stored name after trimming =
// unchanged. Non-boolean flags are 400. A no-op body returns 200 and publishes nothing.
// Non-members get 404 "Group not found"; simplifyDebts: false can be 409 FORMER_MEMBER_BALANCES.
export interface UpdateGroupRequest {
  name?: string | null;
  isArchived?: boolean;
  simplifyDebts?: boolean;
}

export type UpdateGroupResponse = GroupRow;
// 409 GROUP_UNSETTLED until every balance is settled; publishes GROUP_DELETED. Non-members get 404.
export type DeleteGroupResponse = MessageResponse;

// Merged, trimmed, lower-cased and de-duplicated server-side; at most 25. All or nothing. Not on archived groups.
export interface AddMembersRequest {
  emails?: string[];
  email?: string;
}

export interface AddMembersResponse {
  addedCount: number;
  // No nested user.
  members: GroupMemberRow[];
}

// 1-25 names, each cleaned and 1-100 code points; one blank or non-text entry rejects the whole request.
export type AddGuestsRequest = { names: string[] } | { name: string };

export interface GuestMemberUser {
  id: UUID;
  name: string;
  email: string;
  upiId: null;
  isPlaceholder: true;
}

export interface GuestMember extends GroupMemberRow {
  user: GuestMemberUser;
}

export interface AddGuestsResponse {
  // In submitted order.
  members: GuestMember[];
  addedCount: number;
}

export interface UpdateMemberRoleRequest {
  role: GroupRole;
}

export interface GroupMemberWithUserRef extends GroupMemberRow {
  user: ParticipantRef;
}

// The unchanged-role path returns the membership with `user`; a real change returns it without.
export type UpdateMemberRoleResponse = GroupMemberRow | GroupMemberWithUserRef;

export type RemoveMemberResponse = MessageResponse;
export type LeaveGroupResponse = MessageResponse;

export interface MemberBalance {
  userId: UUID;
  // name, else "Someone"; never the email.
  name: string;
  // From the member's point of view; full ledger, in the group's mode (simplified or pairwise); whole paise, >= 0.01.
  amount: number;
  // True when the counterparty has left the group.
  isFormerMember: boolean;
}

export interface MemberBalancesResponse {
  balances: MemberBalance[];
}

// Non-blank, at most 1000 characters after trimming. Shares 20/min and 300/day per user with personal parse.
export interface GroupParseRequest {
  message: string;
}

export type SplitMode = "equal" | "custom";

// A draft only: validate and let the user edit it before POST /api/expenses.
export interface ExpenseSuggestion {
  amount: number;
  description: string;
  paidByUserId: UUID;
  splitMode: SplitMode;
  activeSplitMembers: UUID[];
  // {} for equal splits; not checked to sum to amount.
  customSplits: Record<UUID, number>;
}

export interface GroupParseResponse {
  suggestion: ExpenseSuggestion;
}

// ---------- Expenses ----------

// Field rules: API_CONTRACT.md §1.9. Non-members (and a missing group) get 404 "Group not found".
export interface GroupExpenseInput {
  groupId: UUID;
  // > 0 after rounding to paise, <= 100,000,000. A plain decimal string is also accepted.
  amount: number;
  // Cleaned, 1-200 code points.
  description: string;
  // Defaults to the caller; must be a current member.
  paidById?: UUID;
  // Omit for an equal split in whole paise across ALL current members (guests included), leftover paise on the payer.
  // Otherwise: <= 500 rows, unique current-member userIds, amounts >= 0, raw sum within 0.10 of amount; the server
  // reconciles to an exact sum (leftover on the largest share, the payer winning ties). Prefer exact 2-dp splits.
  splits?: SplitInput[];
  // Unknown values become OTHER; a non-string is 400.
  category?: ExpenseCategory;
  // 2000-01-01 .. today + 366 days.
  transactionDate?: LocalDateString;
}

export interface IndividualExpenseInput {
  groupId?: null;
  amount: number;
  description: string;
  // Defaults to the caller; the caller must be the payer or a split user.
  paidById?: UUID;
  // Required; unique userIds; only your own solo guests; someone other than the payer must be in it.
  splits: SplitInput[];
  category?: ExpenseCategory;
  transactionDate?: LocalDateString;
}

export type ExpenseInput = GroupExpenseInput | IndividualExpenseInput;
export type CreateExpenseResponse = ExpenseRow;

// groupId is ignored by the server. No idempotency key. Only the person who added it may edit it (canManage;
// else 403 EXPENSE_NOT_YOURS). A group expense involving a former member is 409 EXPENSE_HAS_FORMER_MEMBER.
export interface ExpenseUpdateInput {
  amount: number;
  // An unchanged legacy description (equal after trimming) is kept as stored, even over 200 characters.
  description: string;
  // Kept when omitted (Phase 4; it used to be re-inferred).
  category?: ExpenseCategory;
  paidById?: UUID;
  // Required for individual payments; for groups, omit for an equal split.
  splits?: SplitInput[];
  // Unchanged when omitted; an unchanged legacy date passes even if out of range.
  transactionDate?: LocalDateString;
}

export type UpdateExpenseResponse = ExpenseRow;
// Same rule as edit (canManage; else 403 EXPENSE_NOT_YOURS). A 404 after a retry means it is already gone.
export type DeleteExpenseResponse = MessageResponse;

export interface GroupExpenseSplit {
  id: UUID;
  amount: number;
  expenseId: UUID;
  userId: UUID;
  user: ParticipantRef;
}

// GET /api/groups/:groupId/expenses (createdAt desc). No emails.
export interface GroupExpenseListItem extends ExpenseRow {
  groupId: UUID;
  payer: ParticipantRef;
  splits: GroupExpenseSplit[];
}

export type GroupExpensesResponse = GroupExpenseListItem[];

// POST /api/groups/:groupId/expenses: same behaviour as GroupExpenseInput on POST /api/expenses since Phase 4.
export interface LegacyGroupExpenseInput {
  amount: number;
  description: string;
  paidById?: UUID;
  splits?: SplitInput[];
  category?: ExpenseCategory;
  transactionDate?: LocalDateString;
}

// ---------- Settlements ----------

// Phase 7 (Q29): only the payer or the receiver may record it. With a guest on one side, the other side or a group
// admin; between two guests, an admin. Anyone else gets 403 SETTLEMENT_NOT_PARTY. At most one side may be a former
// member, and then the amount is capped at the balance shown for them (400 FORMER_MEMBER_SETTLEMENT_TOO_LARGE /
// _DIRECTION). Non-members get 404 "Group not found".
export interface GroupSettlementInput {
  groupId: UUID;
  amount: number;
  payerId: UUID;
  receiverId: UUID;
}

// The caller must be the payer or the receiver.
export interface IndividualSettlementInput {
  groupId?: null;
  amount: number;
  payerId: UUID;
  receiverId: UUID;
}

export type SettlementInput = GroupSettlementInput | IndividualSettlementInput;

export interface GroupSettlement {
  id: UUID;
  amount: number;
  createdAt: ISODateString;
  groupId: UUID;
  payerId: UUID;
  receiverId: UUID;
  // No email.
  payer: ParticipantRef;
  receiver: ParticipantRef;
}

// No email on payer/receiver.
export interface SoloSettlement {
  id: UUID;
  amount: number;
  createdAt: ISODateString;
  groupId: null;
  payerId: UUID;
  receiverId: UUID;
  payer: UserNameRef;
  receiver: UserNameRef;
}

export type CreateSettlementResponse = GroupSettlement | SoloSettlement;

// DELETE /api/settlements/:settlementId (Phase 7, Q31): undo a payment; balances recompute from the ledger.
// Allowed when canUndo is true; otherwise 403 SETTLEMENT_UNDO_FORBIDDEN. A missing payment, or one you can't
// see, is 404 "Payment not found" (after a retry, that means it is already gone). Allowed when one side has
// left the group: their balance reopens on the "(left)" row.
export type DeleteSettlementResponse = MessageResponse;

// createdAt desc.
export type GroupSettlementsResponse = GroupSettlement[];

// POST /api/groups/:groupId/settlements: same behaviour as GroupSettlementInput since Phase 4.
export interface LegacyGroupSettlementInput {
  amount: number;
  payerId: UUID;
  receiverId: UUID;
}

// ---------- Solo guests ----------

// Always a guest (no isPlaceholder field in these responses).
export interface SoloGuest {
  id: UUID;
  name: string | null;
}

export interface SoloGuestsResponse {
  // Oldest first.
  guests: SoloGuest[];
}

export interface CreateSoloGuestRequest {
  // Cleaned, 1-100 code points.
  name: string;
}

export interface CreateSoloGuestResponse {
  guest: SoloGuest;
}

// ---------- Personal finance ----------

export interface PersonalTransaction {
  id: UUID;
  description: string;
  // Normalised for its type when written by current code.
  category: string;
  type: TransactionType;
  amount: number;
  transactionDate: ISODateString;
  createdAt: ISODateString;
  updatedAt: ISODateString;
  ownerId: UUID;
  source?: undefined;
}

// Read-only: your share of a group expense. PUT/DELETE on this id returns 404.
export interface DerivedGroupTransaction {
  id: `group-split:${string}`;
  description: string;
  category: ExpenseCategory;
  type: "EXPENSE";
  // Your split share, not the expense total.
  amount: number;
  transactionDate: ISODateString;
  source: "group";
  groupId: UUID;
  groupName: string;
  editable: false;
}

export type PersonalTransactionListItem = PersonalTransaction | DerivedGroupTransaction;

// Serialise includeGroup only when false (?includeGroup=false). Always send month and year.
// month 1-12, year 2000..current UTC year + 1; anything else is 400 "Invalid month or year".
export interface PersonalTransactionsQuery {
  month: number;
  year: number;
  type?: TransactionType;
  includeGroup?: boolean;
}

export type PersonalTransactionsResponse = PersonalTransactionListItem[];

export interface PersonalTransactionInput {
  // > 0 after rounding to paise, <= 100,000,000.
  amount: number;
  // Cleaned, 1-200 code points.
  description: string;
  // Any case; omitted = EXPENSE; anything else is 400 "Transaction type is invalid" (Phase 4).
  type?: TransactionType;
  // Normalised to the type's list; inferred from the description when omitted; a non-string is 400.
  category?: TransactionCategory;
  // 2000-01-01 .. today + 366 days.
  transactionDate?: LocalDateString;
}

export type CreatePersonalTransactionResponse = PersonalTransaction;

// amount and description are always required. Omitted type, category and date keep the stored values (Phase 4);
// a type change without a category re-infers it. Unchanged legacy description/date values pass.
export interface PersonalTransactionUpdateInput {
  amount: number;
  description: string;
  type?: TransactionType;
  category?: TransactionCategory;
  transactionDate?: LocalDateString;
}

export type UpdatePersonalTransactionResponse = PersonalTransaction;

// Ignored since Phase 4 (DELETE always clears the caches); listed only because the web still sends it.
export interface DeletePersonalTransactionQuery {
  transactionDate?: ISODateString | LocalDateString;
}

export type DeletePersonalTransactionResponse = MessageResponse;

// 1-100 items. Every item is validated before any write and the writes are one transaction: all or nothing.
export interface BatchCreatePersonalTransactionsRequest {
  expenses: PersonalTransactionInput[];
}

export interface BatchCreatePersonalTransactionsResponse {
  // Same order as the request.
  transactions: PersonalTransaction[];
}

// month 1-12 (0 is a 400). Serialise includeGroup only when false.
export interface PersonalSummaryQuery {
  month: number;
  year: number;
  includeGroup?: boolean;
}

export interface AmountAndCount {
  lifetimeAmount: number;
  lifetimeCount: number;
  monthlyAmount: number;
  monthlyCount: number;
}

export interface PersonalSummaryTotals {
  // Personal rows only.
  income: AmountAndCount;
  // Plus group split shares when includeGroup is on.
  expense: AmountAndCount;
  net: {
    lifetimeAmount: number;
    monthlyAmount: number;
  };
  // Fraction (0.25 = 25%); may be negative; 0 when there is no monthly income.
  savingsRate: number;
  month: number;
  year: number;
}

export interface MonthlySummaryEntry {
  month: MonthKey;
  income: number;
  expense: number;
  net: number;
}

export interface PersonalSummary {
  totals: PersonalSummaryTotals;
  // Target month only, sorted by amount desc.
  expenseByCategory: CategoryTotal<ExpenseCategory>[];
  // Target month only, sorted desc; not merged, so a category can repeat.
  incomeByCategory: CategoryTotal<IncomeCategory>[];
  // Always 6 entries, oldest first, ending at the target month.
  monthlySummary: MonthlySummaryEntry[];
  // 8 most recent of all time (not month-filtered).
  recentTransactions: PersonalTransactionListItem[];
}

export interface PersonalInsightsQuery {
  month: number;
  year: number;
}

export type InsightTone = "positive" | "neutral" | "watch";

export interface PersonalInsight {
  // English, from the model.
  text: string;
  tone: InsightTone;
}

// empty=true: no entries that month. empty=false with insights=[]: the AI failed; retry later.
export interface PersonalInsights {
  summary: string;
  insights: PersonalInsight[];
  empty: boolean;
}

// Non-blank, at most 3000 characters after trimming. Shares the AI parse rate limits with group parse.
export interface PersonalParseRequest {
  text: string;
}

export interface ParsedTransaction {
  // Trimmed and cut to 200 code points; may be "".
  description: string;
  // > 0, rounded to paise.
  amount: number;
  category: TransactionCategory;
  type: TransactionType;
  // Valid and in range; "today"/"yesterday" are IST (Asia/Kolkata) dates.
  transactionDate: LocalDateString;
  // The parsed date was invalid or out of range and was replaced by today; show a note on the row.
  dateReplaced?: true;
}

export interface PersonalParseResponse {
  expenses: ParsedTransaction[];
}

// ---------- Analytics ----------

export interface TopGroup {
  groupId: UUID;
  // "Unknown" fallback.
  groupName: string;
  totalPaid: number;
  expenseCount: number;
}

export interface RecentGroupExpense {
  id: UUID;
  description: string;
  // Full expense amount, not your share.
  amount: number;
  // Raw stored value.
  category: string;
  createdAt: ISODateString;
  paidById: UUID;
  group: GroupRef | null;
  payer: DisplayNameRef;
}

export interface ExpenseActivityItem {
  id: UUID;
  type: "EXPENSE";
  description: string;
  amount: number;
  category: string;
  createdAt: ISODateString;
  group: GroupRef | null;
  payer: DisplayNameRef;
}

// No email since Phase 3.
export interface SettlementActivityItem {
  id: UUID;
  type: "SETTLEMENT";
  amount: number;
  createdAt: ISODateString;
  group: GroupRef | null;
  payer: DisplayNameRef;
  receiver: DisplayNameRef;
}

// Sorted by createdAt desc.
export type GroupActivityItem = ExpenseActivityItem | SettlementActivityItem;

export interface GroupAnalyticsTotals {
  // Group expenses you paid (archived and left groups included).
  totalPaid: number;
  // Your group split shares.
  totalOwed: number;
  // totalPaid - totalOwed; ignores settlements, so it is NOT an outstanding balance.
  netBalance: number;
  // Group expenses you paid.
  expenseCount: number;
}

export interface GroupAnalytics {
  totals: GroupAnalyticsTotals;
  // Expenses you paid; not merged, so a category can repeat.
  categoryBreakdown: CategoryTotal<ExpenseCategory>[];
  // At most 5.
  topGroups: TopGroup[];
  // At most 8.
  recentExpenses: RecentGroupExpense[];
  // At most 16.
  recentActivity: GroupActivityItem[];
}

export interface OverviewPersonal {
  // Current server-UTC month, own rows only (group shares excluded).
  thisMonthAmount: number;
  thisMonthCount: number;
  lifetimeAmount: number;
  lifetimeCount: number;
  incomeMonthly: number;
  netMonthly: number;
  savingsRate: number;
  // At most 3.
  topCategories: CategoryTotal<ExpenseCategory>[];
  // At most 5, own rows only.
  recentTransactions: PersonalTransaction[];
}

export interface OverviewGroups extends GroupAnalyticsTotals {
  // At most 3.
  topGroups: TopGroup[];
  // At most 5.
  recentExpenses: RecentGroupExpense[];
  // At most 5.
  recentActivity: GroupActivityItem[];
}

export interface AnalyticsOverview {
  personal: OverviewPersonal;
  groups: OverviewGroups;
}

// ---------- Activities ----------

export type ActivityType =
  | "EXPENSE_ADDED"
  | "EXPENSE_EDITED"
  | "EXPENSE_DELETED"
  | "SETTLEMENT_ADDED"
  | "MEMBER_ADDED"
  | "MEMBER_REMOVED"
  | "MEMBER_ROLE_UPDATED"
  | "MEMBER_LEFT"
  | "GROUP_RENAMED"
  | "GROUP_ARCHIVED"
  | "GROUP_UNARCHIVED"
  | "GROUP_SIMPLIFICATION_UPDATED";

// Optional fields are missing on rows written by older code (present in live data).
export interface ExpenseAddedMetadata {
  amount: number;
  description: string;
  category?: string;
  // Individual payments you didn't pay: cut to [you] ([] on a legacy row without you).
  splitUserIds?: UUID[];
  paidById?: UUID;
}

// participantIds is written on individual-payment rows but never returned.
export interface ExpenseEditedMetadata {
  description: string;
  amount: number;
  category?: string;
  // Individual payments, Phase 4 rows: the new payer and split users; split users trimmed like EXPENSE_ADDED.
  paidById?: UUID;
  splitUserIds?: UUID[];
}

export interface ExpenseDeletedMetadata {
  description: string;
  amount: number;
  // Individual payments, Phase 4 rows; split users trimmed like EXPENSE_ADDED.
  paidById?: UUID;
  splitUserIds?: UUID[];
}

export interface SettlementAddedMetadata {
  amount: number;
  payerId: UUID;
  receiverId: UUID;
}

// Current: addedUserIds + addedUserNames (registered users) or placeholderNames (guests). Legacy: placeholderName + placeholderId.
// Legacy email rows (addedUserEmails / addedUserEmail) are served as { addedCount } only: the server strips the emails.
export interface MemberAddedMetadata {
  // Added on read to every row.
  addedCount: number;
  addedUserIds?: UUID[];
  addedUserNames?: (string | null)[];
  placeholderNames?: string[];
  placeholderName?: string;
  placeholderId?: UUID;
}

export interface MemberRemovedMetadata {
  // A userId.
  memberId: UUID;
}

export interface MemberRoleUpdatedMetadata {
  memberId: UUID;
  role: GroupRole;
}

export interface GroupRenamedMetadata {
  oldName: string;
  newName: string;
}

export interface GroupSimplificationMetadata {
  simplifyDebts: boolean;
}

export interface ActivityBase {
  id: UUID;
  // Pre-built English text with names ("Someone" when missing; legacy emails redacted outside quotes);
  // localise from type + metadata where possible.
  message: string;
  createdAt: ISODateString;
  // The actor. null when anonymised: an individual-payment row you didn't pay, written by someone who is neither
  // you nor the payer (then user.name is null and message starts "Someone added" / "updated" / "deleted").
  userId: UUID | null;
  // null for individual payments.
  groupId: UUID | null;
  // No email since Phase 3.
  user: {
    name: string | null;
  };
  group: {
    name: string;
  } | null;
}

export type Activity =
  | (ActivityBase & { type: "EXPENSE_ADDED"; metadata: ExpenseAddedMetadata | null })
  | (ActivityBase & { type: "EXPENSE_EDITED"; metadata: ExpenseEditedMetadata | null })
  | (ActivityBase & { type: "EXPENSE_DELETED"; metadata: ExpenseDeletedMetadata | null })
  | (ActivityBase & { type: "SETTLEMENT_ADDED"; metadata: SettlementAddedMetadata | null })
  // Phase 7 (undo); same metadata as SETTLEMENT_ADDED.
  | (ActivityBase & { type: "SETTLEMENT_DELETED"; metadata: SettlementAddedMetadata | null })
  | (ActivityBase & { type: "MEMBER_ADDED"; metadata: MemberAddedMetadata | null })
  | (ActivityBase & { type: "MEMBER_REMOVED"; metadata: MemberRemovedMetadata | null })
  | (ActivityBase & { type: "MEMBER_ROLE_UPDATED"; metadata: MemberRoleUpdatedMetadata | null })
  | (ActivityBase & { type: "MEMBER_LEFT"; metadata: null })
  | (ActivityBase & { type: "GROUP_RENAMED"; metadata: GroupRenamedMetadata | null })
  | (ActivityBase & { type: "GROUP_ARCHIVED"; metadata: null })
  | (ActivityBase & { type: "GROUP_UNARCHIVED"; metadata: null })
  | (ActivityBase & { type: "GROUP_SIMPLIFICATION_UPDATED"; metadata: GroupSimplificationMetadata | null });

// Up to 30, newest first.
export type ActivitiesResponse = Activity[];

// ---------- Push notifications (Phase 9) ----------

// PUT /api/mobile/push-token: needs a mobile bearer token carrying its session id (403 for a web cookie).
// One row per session and per token; the row is deleted with its MobileSession (logout, revoke-all).
export interface PushTokenRegistration {
  token: string; // ExponentPushToken[...] or ExpoPushToken[...]
  platform: "android" | "ios";
  locale: "en" | "hi" | "or"; // the language the server writes this device's notifications in
}
export interface PushTokenRegistered {
  ok: true;
}
// DELETE /api/mobile/push-token with { token?: string } -> 204. Without a token it removes this session's row.

// The data of every push. path is an app route: "/group/<id>", "/group/solo-transactions" or "/groups".
export interface PushData {
  path: string;
}

// ---------- Realtime (GET /api/events, SSE) ----------

export type RealtimeEventType =
  | "EXPENSE_ADDED"
  | "EXPENSE_UPDATED"
  | "EXPENSE_DELETED"
  | "SETTLEMENT_ADDED"
  | "SETTLEMENT_DELETED"
  | "GROUP_CREATED"
  | "GROUP_UPDATED"
  | "MEMBER_ADDED"
  | "MEMBER_ROLE_UPDATED"
  | "MEMBER_REMOVED"
  | "MEMBER_LEFT"
  | "MEMBER_UPDATED"
  | "PROFILE_UPDATED"
  | "GROUP_DELETED";

// Channel group:<groupId>.
export interface GroupChannelEvent {
  type: RealtimeEventType;
  groupId: UUID;
  timestamp: ISODateString;
  userId?: undefined;
}

// Channel user:<userId>. userId is the recipient, not the actor.
// EXPENSE_* and SETTLEMENT_ADDED/DELETED here are individual-payment events. PROFILE_UPDATED goes to yourself after
// PUT /api/me; MEMBER_UPDATED to individual-payment counterparts after a name change.
export interface UserChannelEvent {
  type:
    | "EXPENSE_ADDED"
    | "EXPENSE_UPDATED"
    | "EXPENSE_DELETED"
    | "SETTLEMENT_ADDED"
    | "SETTLEMENT_DELETED"
    | "PROFILE_UPDATED"
    | "MEMBER_UPDATED";
  userId: UUID;
  timestamp: ISODateString;
  groupId?: undefined;
}

// Channel user:<userId>, membership changes that name the group. The stream subscribes on MEMBER_ADDED and
// GROUP_CREATED (Phase 9: sent to the creator only) and unsubscribes on MEMBER_REMOVED / MEMBER_LEFT / GROUP_DELETED by itself. GROUP_DELETED (Phase 4) is also sent
// on group:<groupId>; remove the group's detail query instead of refetching it.
export interface UserChannelMembershipEvent {
  type: "MEMBER_ADDED" | "GROUP_CREATED" | "MEMBER_ROLE_UPDATED" | "MEMBER_REMOVED" | "MEMBER_LEFT" | "GROUP_DELETED";
  userId: UUID;
  groupId: UUID;
  timestamp: ISODateString;
}

export type RealtimeUpdatePayload = GroupChannelEvent | UserChannelEvent | UserChannelMembershipEvent;

export interface SseConnectedPayload {
  ok: true;
}

export interface SsePingPayload {
  timestamp: ISODateString;
}

// Phase 4: sent before the server closes the stream after a failed re-validation (about every 60 s).
// expired / revoked: refresh the token and reconnect (sign out if the refresh is 401). gone: sign out.
export interface SseReauthPayload {
  reason: "expired" | "revoked" | "gone";
}

// Wire format: "event: <name>\ndata: <one-line JSON>\n\n". Nothing is sent on the default "message" event.
// Also (Phase 4): "retry: 3000" before the connected frame, and a "reconnect later" frame
// "retry: 15000\n: realtime unavailable\n\n" followed by a close when Redis or the DB is unavailable
// (HTTP status still 200). Ignore lines starting with ":"; wait the retry value before reconnecting.
export type SseMessage =
  | { event: "connected"; data: SseConnectedPayload }
  | { event: "update"; data: RealtimeUpdatePayload }
  | { event: "ping"; data: SsePingPayload }
  | { event: "reauth"; data: SseReauthPayload };

// ---------- Bot linking (POST /api/telegram/link, POST /api/whatsapp/link) ----------

// Bearer or cookie. Errors: 401, 400, 503, 410 (expired or used), 409 (linked to another account), 500.
export interface LinkChatRequest {
  // The ?token= value from the bot's link; matches ^[A-Za-z0-9_-]{1,128}$. Single use.
  token: string;
}

export interface LinkChatResponse {
  linked: true;
}

// ---------- Endpoint map ----------

// Routes in IdempotentRoute also accept IdempotencyRequestHeaders.
export interface ApiEndpoints {
  "POST /api/mobile/auth/google/nonce": { body: never; response: GoogleSignInNonce };
  "POST /api/mobile/auth/google": { body: GoogleSignInRequest; response: AuthTokens };
  "POST /api/mobile/auth/dev": { body: DevSignInRequest; response: AuthTokens };
  "POST /api/mobile/auth/refresh": { body: RefreshRequest; response: AuthTokens };
  // 204, no body.
  "POST /api/mobile/auth/logout": { body: LogoutRequest; response: null };
  "DELETE /api/mobile/auth/sessions": { response: RevokeAllSessionsResponse };

  "GET /api/me": { response: MeProfile };
  "PUT /api/me": { body: UpdateMeRequest; response: UpdateMeResponse };
  "GET /api/me/deletion": { response: AccountDeletionCheck };
  "DELETE /api/me": { body: DeleteAccountRequest; response: DeleteAccountResponse };
  "GET /api/friends": { response: FriendsResponse };
  "GET /api/users/find": { query: FindUserQuery; response: FindUserResponse };

  "GET /api/groups": { query: GroupListQuery; response: GroupListResponse };
  "POST /api/groups": { body: CreateGroupRequest; response: CreateGroupResponse };
  "GET /api/groups/:groupId": { params: { groupId: UUID | SoloGroupId }; response: GroupDetailResponse };
  "PUT /api/groups/:groupId": { params: { groupId: UUID }; body: UpdateGroupRequest; response: UpdateGroupResponse };
  "DELETE /api/groups/:groupId": { params: { groupId: UUID }; response: DeleteGroupResponse };
  "POST /api/groups/:groupId/members": { params: { groupId: UUID }; body: AddMembersRequest; response: AddMembersResponse };
  "POST /api/groups/:groupId/members/placeholder": { params: { groupId: UUID }; body: AddGuestsRequest; response: AddGuestsResponse };
  "PATCH /api/groups/:groupId/members/:memberId": { params: { groupId: UUID; memberId: UUID }; body: UpdateMemberRoleRequest; response: UpdateMemberRoleResponse };
  "DELETE /api/groups/:groupId/members/:memberId": { params: { groupId: UUID; memberId: UUID }; response: RemoveMemberResponse };
  "GET /api/groups/:groupId/members/:memberId/balances": { params: { groupId: UUID; memberId: UUID }; response: MemberBalancesResponse };
  "POST /api/groups/:groupId/leave": { params: { groupId: UUID }; response: LeaveGroupResponse };
  "POST /api/groups/:groupId/parse": { params: { groupId: UUID }; body: GroupParseRequest; response: GroupParseResponse };

  "POST /api/expenses": { body: ExpenseInput; response: CreateExpenseResponse };
  "PUT /api/expenses/:expenseId": { params: { expenseId: UUID }; body: ExpenseUpdateInput; response: UpdateExpenseResponse };
  "DELETE /api/expenses/:expenseId": { params: { expenseId: UUID }; response: DeleteExpenseResponse };
  "GET /api/groups/:groupId/expenses": { params: { groupId: UUID }; response: GroupExpensesResponse };
  // Legacy twin of POST /api/expenses with a group; prefer that one.
  "POST /api/groups/:groupId/expenses": { params: { groupId: UUID }; body: LegacyGroupExpenseInput; response: CreateExpenseResponse };

  "POST /api/settlements": { body: SettlementInput; response: CreateSettlementResponse };
  "DELETE /api/settlements/:settlementId": { params: { settlementId: UUID }; response: DeleteSettlementResponse };
  "GET /api/groups/:groupId/settlements": { params: { groupId: UUID }; response: GroupSettlementsResponse };
  // Legacy twin of POST /api/settlements with groupId; prefer that one.
  "POST /api/groups/:groupId/settlements": { params: { groupId: UUID }; body: LegacyGroupSettlementInput; response: GroupSettlement };
  "GET /api/solo/guests": { response: SoloGuestsResponse };
  "POST /api/solo/guests": { body: CreateSoloGuestRequest; response: CreateSoloGuestResponse };

  "GET /api/personal/transactions": { query: PersonalTransactionsQuery; response: PersonalTransactionsResponse };
  "POST /api/personal/transactions": { body: PersonalTransactionInput; response: CreatePersonalTransactionResponse };
  "PUT /api/personal/transactions/:transactionId": { params: { transactionId: UUID }; body: PersonalTransactionUpdateInput; response: UpdatePersonalTransactionResponse };
  "DELETE /api/personal/transactions/:transactionId": { params: { transactionId: UUID }; query: DeletePersonalTransactionQuery; response: DeletePersonalTransactionResponse };
  "POST /api/personal/transactions/batch": { body: BatchCreatePersonalTransactionsRequest; response: BatchCreatePersonalTransactionsResponse };
  "GET /api/personal/summary": { query: PersonalSummaryQuery; response: PersonalSummary };
  "GET /api/personal/insights": { query: PersonalInsightsQuery; response: PersonalInsights };
  // 422 ApiErrorBody when nothing is detected.
  "POST /api/personal/parse": { body: PersonalParseRequest; response: PersonalParseResponse };

  // Q15 (Phase 8): optional month (1-12) and year, each defaulting to the server's; same 400 rules as the summary.
  // Only the server's current month is cached.
  "GET /api/analytics/overview": { query: { month?: number; year?: number }; response: AnalyticsOverview };
  "GET /api/analytics/groups": { response: GroupAnalytics };
  "GET /api/activities": { response: ActivitiesResponse };

  // text/event-stream; parse into SseMessage.
  "GET /api/events": { stream: SseMessage };

  "POST /api/telegram/link": { body: LinkChatRequest; response: LinkChatResponse };
  "POST /api/whatsapp/link": { body: LinkChatRequest; response: LinkChatResponse };
}

export type ApiRoute = keyof ApiEndpoints;
export type ApiResponse<R extends ApiRoute> = ApiEndpoints[R] extends { response: infer T } ? T : never;
export type ApiBody<R extends ApiRoute> = ApiEndpoints[R] extends { body: infer T } ? T : undefined;
export type ApiQuery<R extends ApiRoute> = ApiEndpoints[R] extends { query: infer T } ? T : undefined;
export type ApiParams<R extends ApiRoute> = ApiEndpoints[R] extends { params: infer T } ? T : undefined;
