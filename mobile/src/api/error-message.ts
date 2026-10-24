import { ApiError, NetworkError, SessionEndedError } from '@/api/client';
import { GoogleSignInError } from '@/auth/google-sign-in';
import { API_URL } from '@/constants/config';
import type { Translate, TranslationKey } from '@/i18n/translations';

// Server messages are English (API_CONTRACT §1.4, §7 #16): branch on `code`, then on known
// messages, and show generic text for anything else so raw server text never reaches the user.
const CODE_KEYS: Record<string, TranslationKey> = {
  rate_limited: 'apiErrors.rateLimited',
  daily_limit: 'apiErrors.dailyLimit',
  IDEMPOTENCY_IN_PROGRESS: 'apiErrors.inProgress',
  IDEMPOTENCY_KEY_REUSED: 'apiErrors.keyReused',
  GROUP_UNSETTLED: 'groupDetail.errors.groupUnsettled',
  FORMER_MEMBER_BALANCES: 'apiErrors.formerMemberBalances',
  EXPENSE_HAS_FORMER_MEMBER: 'apiErrors.expenseHasFormerMember',
  FORMER_MEMBER_SETTLEMENT_TOO_LARGE: 'groupDetail.errors.formerMemberTooLarge',
  FORMER_MEMBER_SETTLEMENT_DIRECTION: 'groupDetail.errors.formerMemberDirection',
  EXPENSE_NOT_YOURS: 'apiErrors.expenseNotYours',
  SETTLEMENT_NOT_PARTY: 'apiErrors.settlementNotParty',
  SETTLEMENT_UNDO_FORBIDDEN: 'apiErrors.settlementUndoForbidden',
};

// MEMBER_UNSETTLED keeps two different messages (leave vs remove), so it is matched by text here.
const MESSAGE_KEYS: Record<string, TranslationKey> = {
  'Invalid request body': 'apiErrors.invalidRequest',
  'Invalid Idempotency-Key': 'apiErrors.invalidRequest',
  'Not found': 'apiErrors.notFound',
  Forbidden: 'apiErrors.forbidden',
  'Group not found': 'apiErrors.groupNotFound',
  'You are not a member of this group': 'apiErrors.notAMember',
  'The server is busy, please try again': 'apiErrors.busy',
  'You can only leave after all your balances in this group are settled.': 'apiErrors.leaveUnsettled',
  'A member can only be removed after all of their balances in this group are settled.': 'apiErrors.removeUnsettled',
  "Guests can't be made admins": 'apiErrors.guestsCantBeAdmins',
  'Too many add requests. Please try again later.': 'apiErrors.tooManyAddRequests',
  "This person hasn't signed up yet": 'apiErrors.personNotSignedUp',
  "Some of these people haven't signed up yet": 'apiErrors.peopleNotSignedUp',
  'This person is already in this group': 'apiErrors.personAlreadyInGroup',
  'Some of these people are already in this group': 'apiErrors.peopleAlreadyInGroup',
  'Enter a valid email address': 'apiErrors.invalidEmail',
  "You can't add yourself": 'apiErrors.cantAddYourself',
  // Everywhere except the email lookup this means the caller's own account is gone.
  'User not found': 'apiErrors.sessionEnded',
  Unauthorized: 'apiErrors.sessionEnded',
  'Too many lookups, try again shortly': 'apiErrors.tooManyLookups',
  'You are the last member. Delete the group instead of leaving it.': 'apiErrors.lastMember',
  'Promote another member to admin before leaving the group.': 'apiErrors.promoteBeforeLeaving',
  'Promote another member to admin before removing this admin.': 'apiErrors.promoteBeforeRemoving',
  'The group must have at least one admin.': 'apiErrors.needOneAdmin',
  'Use the leave action to remove yourself from the group.': 'apiErrors.useLeave',
  'Only admins can add guest members': 'apiErrors.adminsOnly',
  'Only admins can change member roles': 'apiErrors.adminsOnly',
  'Only admins can remove members': 'apiErrors.adminsOnly',
  'Only group admins can edit this group': 'apiErrors.adminsOnly',
  'Only group admins can delete this group': 'apiErrors.adminsOnly',
  'You are not authorized to add members to this group': 'apiErrors.forbidden',
  'Cannot add members to an archived group': 'apiErrors.archivedGroup',
  'Payer must be a member of this group': 'apiErrors.payerNotMember',
  'Payer and receiver must both be members of this group': 'apiErrors.payerReceiverNotMembers',
  'Payer and receiver must be different users': 'apiErrors.payerReceiverSame',
  'Payer is required': 'apiErrors.payerRequired',
  'Payer and receiver are required': 'apiErrors.payerReceiverRequired',
  'You must be part of an individual payment you create or edit': 'apiErrors.mustBeParticipant',
  'You can only include guests you created': 'apiErrors.ownGuestsOnly',
  'One or more participants no longer exist': 'apiErrors.participantsGone',
  'An expense needs at least one participant': 'apiErrors.splitsRequired',
  'Name cannot be empty': 'apiErrors.nameRequired',
  'Email is required': 'apiErrors.emailRequired',
  'At least one email is required': 'apiErrors.emailRequired',
  'At least one name is required': 'apiErrors.namesRequired',
  'Names must be a list': 'apiErrors.namesRequired',
  'Expense not found': 'apiErrors.expenseNotFound',
  'Payment not found': 'apiErrors.paymentNotFound',
  'Transaction not found': 'apiErrors.transactionNotFound',
  'Member not found': 'apiErrors.memberNotFound',
  'Member not found in this group': 'apiErrors.memberNotFound',
  'Nothing to update': 'apiErrors.nothingToUpdate',
  'Invalid role': 'apiErrors.invalidRequest',
  'Group name must be text': 'apiErrors.invalidRequest',
  'Text is required': 'apiErrors.textRequired',
  'Message is required': 'apiErrors.textRequired',
  'Nothing detected. Try speaking more clearly.': 'apiErrors.nothingDetected',
  'Add at least one transaction': 'apiErrors.batchEmpty',
  'Name is too long': 'apiErrors.nameTooLong',
  'Transaction date is invalid': 'apiErrors.invalidDate',
  'Transaction date must be between 2000-01-01 and one year from today': 'apiErrors.dateOutOfRange',
  'Invalid month or year': 'apiErrors.invalidMonth',
  'Transaction type is invalid': 'apiErrors.invalidType',
  'Category is invalid': 'apiErrors.invalidCategory',
  'One person in this payment must be a current member of this group': 'apiErrors.settlementNeedsMember',
  'An individual payment needs someone other than the payer': 'apiErrors.soloNeedsSomeoneElse',
  'Splits are required for individual payments': 'apiErrors.splitsRequired',
  'Splits must be a list': 'apiErrors.splitsInvalid',
  'Every split must name a participant': 'apiErrors.splitsInvalid',
  'A participant can only appear once': 'apiErrors.splitDuplicate',
  'All split users must be members of this group': 'apiErrors.splitNotMembers',
  'Split amounts must equal the total expense amount': 'apiErrors.splitMismatch',
  'At least one split must be greater than 0': 'apiErrors.splitAllZero',
  'Transactions must not be empty': 'apiErrors.batchEmpty',
  'Transactions must be a list': 'apiErrors.invalidRequest',
};

// `<Field>` in the §1.9 validation messages.
const FIELD_KEYS: Record<string, TranslationKey> = {
  Amount: 'apiErrors.fields.amount',
  'Split amount': 'apiErrors.fields.splitAmount',
  Description: 'apiErrors.fields.description',
  'Group name': 'apiErrors.fields.groupName',
  Name: 'apiErrors.fields.name',
  Transactions: 'apiErrors.fields.transactions',
};

const FIELD_PATTERNS: { pattern: RegExp; key: TranslationKey }[] = [
  { pattern: /^(.+) is required$/, key: 'apiErrors.fieldRequired' },
  { pattern: /^(.+) must be a valid number$/, key: 'apiErrors.fieldInvalidNumber' },
  { pattern: /^(.+) must be greater than 0$/, key: 'apiErrors.fieldNotPositive' },
  { pattern: /^(.+) is too large$/, key: 'apiErrors.fieldTooLarge' },
  { pattern: /^(.+) cannot be negative$/, key: 'apiErrors.fieldNegative' },
  { pattern: /^(.+) must be text$/, key: 'apiErrors.fieldNotText' },
  { pattern: /^(.+) must be (\d+) characters or fewer$/, key: 'apiErrors.fieldTooLong' },
];

const LIMIT_PATTERNS: { pattern: RegExp; key: TranslationKey }[] = [
  { pattern: /^You can add at most (\d+) people at once$/, key: 'apiErrors.tooManyPeople' },
  { pattern: /^You can add at most (\d+) guests at once$/, key: 'apiErrors.tooManyGuests' },
  { pattern: /^(?:Text|Message) is too long \(max (\d+) characters\)$/, key: 'apiErrors.textTooLong' },
  { pattern: /^A payment can have at most (\d+) participants$/, key: 'apiErrors.splitsTooMany' },
  { pattern: /^You can add at most (\d+) transactions at once$/, key: 'apiErrors.batchTooMany' },
  { pattern: /^Transactions can have at most (\d+) items$/, key: 'apiErrors.batchTooMany' },
];

export type ErrorMessageOptions = {
  // The email lookup (`/api/users/find`) answers 404 "User not found" for an address nobody
  // has signed up with; everywhere else that text means the caller's own account is gone.
  userLookup?: boolean;
};

function apiErrorMessage(error: ApiError, t: Translate, { userLookup = false }: ErrorMessageOptions) {
  const byCode = error.code ? CODE_KEYS[error.code] : undefined;
  if (byCode) return t(byCode);

  if (userLookup && error.status === 404 && error.message === 'User not found') return t('apiErrors.userNotFound');
  const byMessage = MESSAGE_KEYS[error.message];
  if (byMessage) return t(byMessage);
  if (error.message.startsWith('Could not detect an amount')) return t('apiErrors.amountNotDetected');

  for (const { pattern, key } of LIMIT_PATTERNS) {
    const match = pattern.exec(error.message);
    if (match) return t(key, { max: match[1] });
  }
  for (const { pattern, key } of FIELD_PATTERNS) {
    const match = pattern.exec(error.message);
    const fieldKey = match ? FIELD_KEYS[match[1]] : undefined;
    if (match && fieldKey) return t(key, { field: t(fieldKey), max: match[2] ?? '' });
  }

  if (error.status === 429) return t('apiErrors.tooManyRequests');
  if (error.status === 503) return t('apiErrors.busy');
  if (error.status >= 500) return t('apiErrors.server');
  if (error.status === 403) return t('apiErrors.forbidden');
  return t('apiErrors.generic');
}

export function errorMessage(error: unknown, t: Translate, options: ErrorMessageOptions = {}) {
  if (error instanceof NetworkError) {
    if (error.reason === 'timeout') return t('apiErrors.timeout');
    // Dev builds name the server, which is usually the thing to fix (wrong LAN IP, server stopped).
    return __DEV__ ? t('mobile.dev.unreachable', { url: API_URL }) : t('apiErrors.unreachable');
  }
  if (error instanceof SessionEndedError) return t('apiErrors.sessionEnded');
  if (error instanceof ApiError) return apiErrorMessage(error, t, options);
  return t('apiErrors.generic');
}

export function signInErrorMessage(error: unknown, t: Translate) {
  if (error instanceof ApiError) {
    if (error.status === 401) return t('mobile.errors.invalidCredentials');
    // The dev route answers 404 whenever dev login is off on the server.
    if (error.status === 404) return t('mobile.dev.devLoginDisabled');
  }
  if (error instanceof ApiError || error instanceof NetworkError || error instanceof SessionEndedError) {
    return errorMessage(error, t);
  }
  // Anything else came from SecureStore while saving the new session.
  return t('mobile.errors.storage');
}

export function googleSignInErrorMessage(error: unknown, t: Translate) {
  if (error instanceof GoogleSignInError) {
    const message = googleFailureMessage(error, t);
    // Dev builds show the native code (ERR_*), which pins down setup problems without logcat.
    return __DEV__ && error.code ? `${message} [${error.code}]` : message;
  }
  if (error instanceof ApiError) {
    // The one 401 the user can fix by trying again: the single-use nonce expired (10 minutes
    // in the chooser) or was already used. Only the message tells it apart from a rejection.
    if (error.status === 401 && error.message === 'Sign-in expired, please try again') {
      return t('mobile.errors.googleExpired');
    }
    // 401: the server rejected the Google token (bad signature, audience, or unverified email).
    if (error.status === 401) return t('mobile.errors.googleRejected');
    // 503: the server couldn't fetch Google's signing keys or check the nonce.
    if (error.status === 503) return t('mobile.errors.googleUnavailable');
  }
  if (error instanceof ApiError || error instanceof NetworkError || error instanceof SessionEndedError) {
    return errorMessage(error, t);
  }
  return t('mobile.errors.storage');
}

function googleFailureMessage(error: GoogleSignInError, t: Translate) {
  switch (error.reason) {
    case 'playServices':
      return t('mobile.errors.googlePlayServices');
    case 'network':
      return t('mobile.errors.googleNetwork');
    case 'noAccount':
      return t('mobile.errors.googleNoAccount');
    // A release build can't be fixed by the user; the setup hint only helps a developer.
    case 'misconfigured':
      return __DEV__ ? t('mobile.dev.googleMisconfigured') : t('mobile.errors.googleUnavailable');
    // Play services gives the same error offline and for an unregistered signing SHA-1.
    case 'reauthFailed':
      return __DEV__ ? t('mobile.dev.googleReauthFailed') : t('mobile.errors.googleReauthFailed');
    default:
      return t('mobile.errors.googleFailed');
  }
}
