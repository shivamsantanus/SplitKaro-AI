// SplitKaro API types for the native app.
// Source: expense-ai/ working tree, 2026-10-18 (Phase 3). Companion to docs/native-app/API_CONTRACT.md.
// Self-contained (no imports). The route code is the source of truth: if a response disagrees, fix this file.
// Dates are ISO-8601 UTC strings. Amounts are JSON numbers (Prisma Float, INR, unrounded unless noted).
// Debt sign everywhere: amount > 0 = that person owes you (or the subject member); amount < 0 = you owe them.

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

// Every app route's error body since Phase 3. Malformed, empty or non-object JSON is 400 "Invalid request body";
// internal failures are 500 "Something went wrong".
export interface ApiErrorBody {
  message: string;
  // Add-by-email 404/400 only: the caller's own normalised inputs that failed.
  emails?: string[];
  // AI parse 429 only. Branch on this, not on the message.
  code?: "rate_limited" | "daily_limit";
}

// No app route returns this since Phase 3 (only the bot webhooks use `error`).
export interface ParseErrorBody {
  error: string;
}

export type AnyErrorBody = ApiErrorBody | ParseErrorBody;

export interface MessageResponse {
  message: string;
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
  // Raw float; > 0 means you are owed overall.
  yourBalance: number;
  // Rounded when simplifyDebts is true, raw otherwise; only |amount| > 0.01.
  debts: DebtSummary[];
  // Two-letter upper-case initials ("??" when no name), guests included.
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
  yourBalance: number;
  // Raw floats; name falls back to "Someone".
  debts: DebtSummary[];
  // ["👤"]
  members: string[];
  isSolo: true;
}

export type GroupSummary = RealGroupSummary | SoloGroupSummary;

// Real groups in undefined order, then the solo entry last (only while non-zero individual balances exist).
export type GroupListResponse = GroupSummary[];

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
  // in the group; always null for guests. Treat null as "pay manually".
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
  // The payer may be an ex-member.
  payer: NameOnlyRef;
  splits: GroupDetailExpenseSplit[];
}

export interface GroupDetailSettlement {
  id: UUID;
  amount: number;
  createdAt: ISODateString;
  groupId: UUID;
  payerId: UUID;
  receiverId: UUID;
  payer: UserNameRef;
  receiver: UserNameRef;
}

export interface GroupDebt {
  fromUserId: UUID;
  // "Someone" when the name is missing or blank.
  fromName: string;
  toUserId: UUID;
  toName: string;
  // Rounded to cents, always > 0.01.
  amount: number;
}

export interface GroupDetail extends GroupRow {
  // Unordered; current members only; guests included.
  members: GroupMember[];
  // All expenses, transactionDate desc, no pagination.
  expenses: GroupDetailExpense[];
  // createdAt desc.
  settlements: GroupDetailSettlement[];
  // Your view; raw floats when simplifyDebts is false.
  debts: DebtSummary[];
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
  // True when you paid, or the payer is a guest you created. Only then may you edit it.
  youActAsPayer: boolean;
  // Only your own split when youActAsPayer is false; amount is still the full total.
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
}

export interface SoloDebtSummary {
  userId: UUID;
  // "Someone" when the counterparty has no name.
  name: string;
  // Raw float.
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

// ---------- Groups: mutations ----------

// All optional; a blank or whitespace-only name is ignored (no rename).
export interface UpdateGroupRequest {
  name?: string | null;
  isArchived?: boolean;
  simplifyDebts?: boolean;
}

export type UpdateGroupResponse = GroupRow;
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

// 1-25 names, each <= 60 characters after trimming.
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
  // From the member's point of view; raw float; pairwise; |amount| > 0.01.
  amount: number;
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

export interface GroupExpenseInput {
  groupId: UUID;
  // Finite, > 0, rounded to 2 dp.
  amount: number;
  description: string;
  // Defaults to the caller.
  paidById?: UUID;
  // Omit for an equal split across ALL current members (guests included); prefer sending explicit 2-dp splits.
  splits?: SplitInput[];
  category?: ExpenseCategory;
  transactionDate?: LocalDateString;
}

export interface IndividualExpenseInput {
  groupId?: null;
  amount: number;
  description: string;
  // Defaults to the caller; the caller must be the payer or a split user.
  paidById?: UUID;
  // Required; unique userIds; only your own solo guests.
  splits: SplitInput[];
  category?: ExpenseCategory;
  transactionDate?: LocalDateString;
}

export type ExpenseInput = GroupExpenseInput | IndividualExpenseInput;
export type CreateExpenseResponse = ExpenseRow;

// groupId is ignored by the server. category is optional server-side but re-inferred when omitted, so this type requires it.
export interface ExpenseUpdateInput {
  amount: number;
  description: string;
  category: ExpenseCategory;
  paidById?: UUID;
  // Required for individual payments; for groups, omit for an equal split.
  splits?: SplitInput[];
  // Unchanged when omitted.
  transactionDate?: LocalDateString;
}

export type UpdateExpenseResponse = ExpenseRow;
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

// Avoid: POST /api/groups/:groupId/expenses drops transactionDate and skips cache invalidation.
export interface LegacyGroupExpenseInput {
  amount: number;
  description: string;
  paidById?: UUID;
  splits?: SplitInput[];
  category?: ExpenseCategory;
}

// ---------- Settlements ----------

// Any member may record a payment between any two members.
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

// createdAt desc.
export type GroupSettlementsResponse = GroupSettlement[];

// Avoid: POST /api/groups/:groupId/settlements skips cache invalidation.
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
  // Trimmed, <= 60 UTF-16 code units.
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
  // Finite, > 0.
  amount: number;
  // Non-blank.
  description: string;
  // Anything other than "INCOME"/"EXPENSE" becomes EXPENSE.
  type?: TransactionType;
  // Normalised to the type's list; inferred from the description when omitted.
  category?: TransactionCategory;
  transactionDate?: LocalDateString;
}

export type CreatePersonalTransactionResponse = PersonalTransaction;

// Full replace. category is optional server-side but re-inferred when omitted, so this type requires it.
export interface PersonalTransactionUpdateInput {
  amount: number;
  description: string;
  type: TransactionType;
  category: TransactionCategory;
  // Unchanged when omitted.
  transactionDate?: LocalDateString;
}

export type UpdatePersonalTransactionResponse = PersonalTransaction;

// Required in practice: without it the server skips cache invalidation.
export interface DeletePersonalTransactionQuery {
  transactionDate: ISODateString | LocalDateString;
}

export type DeletePersonalTransactionResponse = MessageResponse;

// Every item is validated before any write (a 400 saves nothing), but a mid-batch DB failure can leave items saved.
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
  // Trimmed; may be "".
  description: string;
  // > 0.
  amount: number;
  category: TransactionCategory;
  type: TransactionType;
  // Meant to be "YYYY-MM-DD" but unvalidated; "today" is the server's UTC date.
  transactionDate: string;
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

export interface ExpenseEditedMetadata {
  description: string;
  amount: number;
  category?: string;
}

export interface ExpenseDeletedMetadata {
  description: string;
  amount: number;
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
  // The actor. null when anonymised: an individual EXPENSE_ADDED you didn't pay, recorded by someone
  // who is neither you nor the payer (then user.name is null and message starts "Someone added").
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
  | (ActivityBase & { type: "MEMBER_ADDED"; metadata: MemberAddedMetadata | null })
  | (ActivityBase & { type: "MEMBER_REMOVED"; metadata: MemberRemovedMetadata | null })
  | (ActivityBase & { type: "MEMBER_ROLE_UPDATED"; metadata: MemberRoleUpdatedMetadata | null })
  | (ActivityBase & { type: "MEMBER_LEFT"; metadata: null })
  | (ActivityBase & { type: "GROUP_RENAMED"; metadata: GroupRenamedMetadata | null })
  | (ActivityBase & { type: "GROUP_ARCHIVED"; metadata: null })
  | (ActivityBase & { type: "GROUP_SIMPLIFICATION_UPDATED"; metadata: GroupSimplificationMetadata | null });

// Up to 30, newest first.
export type ActivitiesResponse = Activity[];

// ---------- Realtime (GET /api/events, SSE) ----------

export type RealtimeEventType =
  | "EXPENSE_ADDED"
  | "EXPENSE_UPDATED"
  | "EXPENSE_DELETED"
  | "SETTLEMENT_ADDED"
  | "GROUP_UPDATED"
  | "MEMBER_ADDED"
  | "MEMBER_ROLE_UPDATED"
  | "MEMBER_REMOVED"
  | "MEMBER_LEFT"
  | "MEMBER_UPDATED"
  | "PROFILE_UPDATED";

// Channel group:<groupId>.
export interface GroupChannelEvent {
  type: RealtimeEventType;
  groupId: UUID;
  timestamp: ISODateString;
  userId?: undefined;
}

// Channel user:<userId>. userId is the recipient, not the actor.
// EXPENSE_* and SETTLEMENT_ADDED here are individual-payment events. PROFILE_UPDATED goes to yourself after
// PUT /api/me; MEMBER_UPDATED to individual-payment counterparts after a name change.
export interface UserChannelEvent {
  type: "EXPENSE_ADDED" | "EXPENSE_UPDATED" | "EXPENSE_DELETED" | "SETTLEMENT_ADDED" | "PROFILE_UPDATED" | "MEMBER_UPDATED";
  userId: UUID;
  timestamp: ISODateString;
  groupId?: undefined;
}

// Channel user:<userId>, membership changes that name the group. The stream subscribes on MEMBER_ADDED
// and unsubscribes on MEMBER_REMOVED / MEMBER_LEFT by itself.
export interface UserChannelMembershipEvent {
  type: "MEMBER_ADDED" | "MEMBER_ROLE_UPDATED" | "MEMBER_REMOVED" | "MEMBER_LEFT";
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

// Wire format: "event: <name>\ndata: <one-line JSON>\n\n". Nothing is sent on the default "message" event.
export type SseMessage =
  | { event: "connected"; data: SseConnectedPayload }
  | { event: "update"; data: RealtimeUpdatePayload }
  | { event: "ping"; data: SsePingPayload };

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
  // 400 body is ParseErrorBody.
  "POST /api/groups/:groupId/parse": { params: { groupId: UUID }; body: GroupParseRequest; response: GroupParseResponse };

  "POST /api/expenses": { body: ExpenseInput; response: CreateExpenseResponse };
  "PUT /api/expenses/:expenseId": { params: { expenseId: UUID }; body: ExpenseUpdateInput; response: UpdateExpenseResponse };
  "DELETE /api/expenses/:expenseId": { params: { expenseId: UUID }; response: DeleteExpenseResponse };
  "GET /api/groups/:groupId/expenses": { params: { groupId: UUID }; response: GroupExpensesResponse };
  // Avoid; use POST /api/expenses.
  "POST /api/groups/:groupId/expenses": { params: { groupId: UUID }; body: LegacyGroupExpenseInput; response: CreateExpenseResponse };

  "POST /api/settlements": { body: SettlementInput; response: CreateSettlementResponse };
  "GET /api/groups/:groupId/settlements": { params: { groupId: UUID }; response: GroupSettlementsResponse };
  // Avoid; use POST /api/settlements with groupId.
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

  "GET /api/analytics/overview": { response: AnalyticsOverview };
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
