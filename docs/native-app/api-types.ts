// SplitKaro API types for the native app.
// Source: expense-ai/ working tree, 2026-10-16. Companion to docs/native-app/API_CONTRACT.md.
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

export interface ApiErrorBody {
  message: string;
}

// Only the regex-fallback 400 of POST /api/groups/:groupId/parse uses this key.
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

export interface GoogleSignInRequest extends DeviceInfo {
  idToken: string;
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

// At least one field. upiId "" clears it; null or non-strings cause a 500.
export interface UpdateMeRequest {
  name?: string;
  upiId?: string;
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

// Can be the caller.
export type FindUserResponse = UserRef;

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
  // Raw floats; name falls back to email, or "Unknown" for settlement-only counterparties.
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
  // PII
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
  // "Unknown User" fallback.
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

export interface SoloParticipant {
  id: UUID;
  name: string | null;
  email: string;
  isPlaceholder: boolean;
}

export interface SoloSettlementParticipant {
  id: UUID;
  name: string | null;
  isPlaceholder: boolean;
}

// Shape depends on where the member was last seen; your own fallback entry has only name ("You" if none) and email.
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
  // Omitted from the JSON when the counterparty has no name and was last seen in a settlement.
  name?: string;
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

// All optional; a whitespace-only name is saved as "".
export interface UpdateGroupRequest {
  name?: string;
  isArchived?: boolean;
  simplifyDebts?: boolean;
}

export type UpdateGroupResponse = GroupRow;
export type DeleteGroupResponse = MessageResponse;

// Merged, trimmed, lower-cased and de-duplicated server-side. All or nothing.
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
  user: UserRef;
}

// The unchanged-role path returns the membership with `user`; a real change returns it without.
export type UpdateMemberRoleResponse = GroupMemberRow | GroupMemberWithUserRef;

export type RemoveMemberResponse = MessageResponse;
export type LeaveGroupResponse = MessageResponse;

export interface MemberBalance {
  userId: UUID;
  // name, else email, else "".
  name: string;
  // From the member's point of view; raw float; pairwise; |amount| > 0.01.
  amount: number;
}

export interface MemberBalancesResponse {
  balances: MemberBalance[];
}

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
  user: UserRef;
}

// GET /api/groups/:groupId/expenses (createdAt desc). No isPlaceholder field.
export interface GroupExpenseListItem extends ExpenseRow {
  groupId: UUID;
  payer: UserRef;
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
  payer: UserRef;
  receiver: UserRef;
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

// Not atomic: a 400 can leave earlier items saved.
export interface BatchCreatePersonalTransactionsRequest {
  expenses: PersonalTransactionInput[];
}

export interface BatchCreatePersonalTransactionsResponse {
  // Same order as the request.
  transactions: PersonalTransaction[];
}

// Never send month=0. Serialise includeGroup only when false.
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
  payer: UserNameRef;
}

export interface ExpenseActivityItem {
  id: UUID;
  type: "EXPENSE";
  description: string;
  amount: number;
  category: string;
  createdAt: ISODateString;
  group: GroupRef | null;
  payer: UserNameRef;
}

export interface SettlementActivityItem {
  id: UUID;
  type: "SETTLEMENT";
  amount: number;
  createdAt: ISODateString;
  group: GroupRef | null;
  payer: UserRef;
  receiver: UserRef;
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

// Current: addedUserEmails (registered users) or placeholderNames (guests). Legacy: addedUserEmail, placeholderName + placeholderId.
export interface MemberAddedMetadata {
  addedUserEmails?: string[];
  placeholderNames?: string[];
  addedUserEmail?: string;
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
  // Pre-built English text with names (or emails); localise from type + metadata where possible.
  message: string;
  createdAt: ISODateString;
  // The actor.
  userId: UUID;
  // null for individual payments.
  groupId: UUID | null;
  user: {
    name: string | null;
    email: string;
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
  | "MEMBER_LEFT";

// Channel group:<groupId>.
export interface GroupChannelEvent {
  type: RealtimeEventType;
  groupId: UUID;
  timestamp: ISODateString;
  userId?: undefined;
}

// Channel user:<userId>. userId is the recipient, not the actor.
// EXPENSE_* and SETTLEMENT_ADDED here are individual-payment events; MEMBER_ADDED carries no groupId (reconnect SSE).
export interface UserChannelEvent {
  type: "EXPENSE_ADDED" | "EXPENSE_UPDATED" | "EXPENSE_DELETED" | "SETTLEMENT_ADDED" | "MEMBER_ADDED";
  userId: UUID;
  timestamp: ISODateString;
  groupId?: undefined;
}

// Channel user:<userId>, membership changes that name the group.
export interface UserChannelMembershipEvent {
  type: "MEMBER_ROLE_UPDATED" | "MEMBER_REMOVED" | "MEMBER_LEFT";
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

// ---------- Endpoint map ----------

export interface ApiEndpoints {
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
}

export type ApiRoute = keyof ApiEndpoints;
export type ApiResponse<R extends ApiRoute> = ApiEndpoints[R] extends { response: infer T } ? T : never;
export type ApiBody<R extends ApiRoute> = ApiEndpoints[R] extends { body: infer T } ? T : undefined;
export type ApiQuery<R extends ApiRoute> = ApiEndpoints[R] extends { query: infer T } ? T : undefined;
export type ApiParams<R extends ApiRoute> = ApiEndpoints[R] extends { params: infer T } ? T : undefined;
