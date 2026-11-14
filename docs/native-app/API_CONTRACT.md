# SplitKaro API contract for the native app

This describes the `expense-ai/` working tree on 2026-10-21 (Phase 4), including uncommitted changes. All paths are relative to `expense-ai/`. If this document and the code disagree, the code is right; fix the document.

Stack: Next.js 16.1.6 (App Router), NextAuth 4, Prisma 6 on PostgreSQL (Supabase), node-redis 5.11, TanStack Query 5. CLAUDE.md says Next 15; that is out of date.

Five domain reports were merged into this file. Where they disagreed, the route code was re-read and the correct behaviour is written below. Section 7 lists the corrections.

---

## 1. Auth and conventions

### 1.1 Live data: read this before testing anything

- **`.env` points at the live Supabase database.**
- **The mobile app needs one schema change, and it is not on Supabase yet.**
  - The change is migration `20261016000000_add_mobile_sessions`. It is additive: one new `MobileSession` table, with an FK that cascades on User delete.
  - Until it is deployed, sign-in and refresh against production fail with `500 Something went wrong`, because the table is missing. So the app cannot sign in against production at all.
  - Verifying a bearer token does not touch the DB.
- **Every Vercel deployment can migrate the live DB.**
  - `npm run build:vercel` runs `prisma migrate deploy`, and `vercel.json` uses it for every deployment, Preview included.
  - If Preview shares the production `DATABASE_URL`, pushing a branch that contains the migration migrates live data.
  - Keep this work on a feature branch until Preview's database is confirmed.
- **Dev login is off unless all three hold** (`isDevCredentialsEnabled` in `src/lib/auth.ts`): `NODE_ENV !== "production"`, `ALLOW_DEV_LOGIN=1`, and a `DATABASE_URL` host of `localhost`, `127.0.0.1` or `[::1]`. This covers the web provider and `POST /api/mobile/auth/dev` (Q2, fixed in Phase 1).
  - When it is on, anyone who can reach the server can sign in as **any** email with the dev password (default `"password"`), and a missing user is created. Existing users are **not** renamed.
  - Where it is off, dev sessions die too: mobile dev access tokens get 401, and dev refresh sessions are deleted. Web cookies from dev login (and from `scripts/mint-test-session.mjs`) carry `provider: "dev-credentials"` and are rejected: routes answer 401, and the browser's cookie is cleared on its next `/api/auth/session` call. Cookies minted before Phase 1 carry no tag.
  - Point `EXPO_PUBLIC_API_URL` only at a server that runs against the local test DB (`docs/native-app/PHASES.md`).
- **`npm run seed:test` refuses non-local hosts** for both `DATABASE_URL` and `REDIS_URL`.
- **Every test write against production creates a real row.** Create POSTs are idempotent only when they carry an `Idempotency-Key` (§1.10); without one, a retried POST creates a duplicate.
- **No other endpoint here needs a schema change.** Phase 4 was code-only, and so are the server fixes suggested in section 7 and in the open questions, unless a question says otherwise.

### 1.2 Tokens (`src/lib/mobile-auth-service.ts`, `src/lib/session.ts`)

**Access token**
- Lifetime: 15 minutes.
- Send it as `Authorization: Bearer <accessToken>` on every `/api/**` route, `/api/events` included.
- It is an encrypted NextAuth JWE, so it is **opaque to the client**. Schedule refreshes from `accessTokenExpiresAt`.
- It carries `sub`/`id`, `email`, `name` and `provider` as they were when the token was issued, plus `sid` (Phase 4, additive): the `MobileSession` id, the same across refreshes. Only the realtime stream reads `sid` (§3.1); tokens minted before Phase 4 have none and keep working.

**Refresh token**
- Format: `<sessionId>.<256-bit secret>`. Treat it as **opaque**: store it and send it back unchanged.
- Expiry slides to 30 days on each refresh, with a hard cap of 180 days after the first sign-in.
- It **rotates on every refresh**.
  - Sending the previous token again within **5 minutes** returns the same successor. This covers a lost response or parallel refreshes.
  - After that window, sending **any** older token from the session, however many rotations back, **deletes the whole session** and returns 401. This is the stolen-token signal.
  - A forged token that carries a real session id gets 401 and deletes nothing.
- On a network error or 5xx from `/refresh`, keep the tokens and retry with the **same** refresh token. Sign out only on 401.

**How the bearer header is handled** (`bearerToken` in `session.ts`)
- A header matching `/^bearer(\s|$)/i` is authoritative, even when the token is invalid. There is no fallback to the cookie.
- A missing, expired or tampered token, or a dev token on a server where dev login is off (production, no `ALLOW_DEV_LOGIN=1`, or a non-local DB; see §1.1), all return `401 {"message":"Unauthorized"}`. The client cannot tell these apart.
- Client rule:
  1. Refresh once, then retry the request once.
  2. If the refresh returns 401, sign out locally.
  3. Keep one refresh in flight at a time and share it between callers.

**Revocation**
- Logout and `DELETE /api/mobile/auth/sessions` do **not** invalidate access tokens already issued (they last up to 15 minutes) for REST calls.
- **Account deletion does (Phase 11).** Every REST call with a bearer token re-reads the token's user row (`getBearerSession`): when the row is gone, or no longer carries the token's email (a deleted account is kept under a tombstone address, see `DELETE /api/me` in §2.2B), the answer is `401 Unauthorized` instead of the route's `404 User not found`. Refresh then fails with 401 too, so the client signs out. Cost: one primary-key lookup per bearer request.
- Since Phase 4 they do end realtime streams: a token whose `sid` session is gone gets 401 from `/api/events`, and an open stream ends with `event: reauth` at its next re-validation (about 60 s, §3.1).

**Keys**
- Web cookies and bearer tokens derive different keys (salt `splitkaro.mobile-access-token`). Neither is accepted in place of the other.

### 1.3 How the server identifies the caller

- **Lookup by email.** Almost every route looks the caller up again by `session.user.email` (`findUserByEmailWithSelect` in `src/lib/users.ts`). It does not use the token's id. The exact lowercase row is preferred, then a case-insensitive match; a guest row is never returned (Phase 3).
  - If the token is valid but no user row matches, the route returns `404 {"message":"User not found"}`. For a **bearer** token whose own user was deleted (row gone or anonymised) it is 401 since Phase 11 (§1.2); a web cookie still gets the 404.
  - `PUT` and `DELETE /api/expenses/:id` return `401 Unauthorized` for that case instead.
  - Treat both as "account gone": sign out. Only do this where the 404 is about the caller: other routes (e.g. `/api/users/find`) reuse the text `User not found` for a looked-up user. The Phase 1 client signs out on it only for `GET /api/me` (`signOutIfUserMissing`).
- **Routes that use token claims instead:**
  - Both parse routes key their rate limits on `session.user.id`. `POST /api/personal/parse` does no user lookup; group parse also looks you up by email (404).
  - `POST /api/telegram/link` and `POST /api/whatsapp/link` use `session.user.id` only; since Phase 11 they answer 401 when that id is a deleted (anonymised) account.
  - The solo group detail uses the token's `name` for your own member entry.
- **Client ids are data, not identity.** Payer, receiver, split and member ids sent by the client are checked against membership. They never decide who the caller is.

### 1.4 Error body and status codes

**Error body**
- Every error body is `{ "message": string }`, on every app route (Phase 3), plus an optional `code: string` (Phase 4). CLAUDE.md says `{ error }`, but the code uses `message`. Only the bot webhooks use `{ error }`.
- Extra fields: the add-by-email 404/400 carry `emails: string[]` (§2.2C); the errors in the table below carry `code`.
- Exception: `POST /api/mobile/auth/logout` returns `204` with no body.
- **Conventions (Phase 3, extended in Phase 4):**
  - Malformed JSON, an empty body, a body over 256,000 bytes, or a body that isn't a JSON object (`null`, an array, a string, a number) gives 400 `Invalid request body` on every route that reads a body.
  - Known rule violations keep their own message and status.
  - A row deleted by a concurrent request between the check and the write, where no route-specific 404 applies: 404 `Not found`.
  - A busy database (group-lock wait over 5 s, transaction timeout, connection pool exhausted, deadlock): 503 `The server is busy, please try again` with `Retry-After: 1`. Nothing was saved; retry after the delay (with the same `Idempotency-Key` on a create POST).
  - Anything else (Prisma, Redis, a bug) is logged by name and code only and returns 500 `Something went wrong`. No raw error text reaches the client.
- Server messages are English text. Branch on `code` where there is one; otherwise map the known messages to i18n keys and show generic text for anything else.

**Error codes**

| `code` | Status | `message` | Returned by |
|---|---|---|---|
| `rate_limited`, `daily_limit` | 429 | see §2.2C | AI parse (both parse routes) |
| `IDEMPOTENCY_IN_PROGRESS` | 409 | `This request is already being processed` (with `Retry-After: 1`) | create POSTs with an `Idempotency-Key` (§1.10) |
| `IDEMPOTENCY_KEY_REUSED` | 422 | `Idempotency-Key was already used for a different request` | create POSTs with an `Idempotency-Key` |
| `GROUP_UNSETTLED` | 409 | `Settle all balances before deleting this group` | `DELETE /api/groups/:id` |
| `FORMER_MEMBER_BALANCES` | 409 | `Someone who left this group still has balances, so debts must stay simplified` | `PUT /api/groups/:id` turning `simplifyDebts` off |
| `EXPENSE_HAS_FORMER_MEMBER` | 409 | `This expense involves someone who left the group` | `PUT` and `DELETE /api/expenses/:id` on a group expense |
| `MEMBER_UNSETTLED` | 400 | leave: `You can only leave after all your balances in this group are settled.`; remove: `A member can only be removed after all of their balances in this group are settled.` (unchanged messages) | `POST .../leave`, `DELETE .../members/:memberId` |
| `FORMER_MEMBER_SETTLEMENT_TOO_LARGE` | 400 | `This payment is more than the balance with someone who left the group` | group settlement create (§2.2E) |
| `FORMER_MEMBER_SETTLEMENT_DIRECTION` | 400 | `This payment goes the wrong way for the balance with someone who left the group` | group settlement create |
| `EXPENSE_NOT_YOURS` | 403 | `Only the person who added this expense can change it` | expense PUT/DELETE (Phase 7) |
| `SETTLEMENT_NOT_PARTY` | 403 | `Only the payer or the receiver can record this payment` | group settlement create (Phase 7) |
| `SETTLEMENT_UNDO_FORBIDDEN` | 403 | `Only the person who recorded this payment, its payer or its receiver can undo it` | settlement DELETE (Phase 7) |
| `ACCOUNT_UNSETTLED` | 409 | `Settle all your balances before deleting your account` (with `groups` and `hasIndividualBalances`) | `DELETE /api/me` (Phase 11) |
| `PARTICIPANT_DELETED` | 409 | `This payment involves a deleted account` | `PUT`/`DELETE /api/expenses/:id` on an individual expense, settlement `DELETE` (group or individual) (Phase 11) |

| Status | Meaning |
|---|---|
| 200 | Reads, PUT, DELETE, PATCH, and the auth token responses (sign-in returns 200, not 201) |
| 201 | Created (groups, members, guests, expenses, settlements, personal transactions, solo guests) |
| 204 | `POST /api/mobile/auth/logout` |
| 400 | Validation failure, including `Invalid request body` and `Invalid Idempotency-Key`. Shared rules in §1.9; details per endpoint. Also `MEMBER_UNSETTLED` and the two former-member settlement codes. |
| 401 | No, invalid or expired token. Also: a bad Google token or nonce (`Sign-in expired, please try again`), wrong dev credentials, an expired refresh session, expense PUT/DELETE when the user row is missing, `/api/events` for a revoked mobile session, and (Phase 11) any bearer call whose account was deleted. |
| 403 | Not an admin, not a participant, or not the payer of an individual payment. Not a member, on the routes that still say so: **`GET /api/groups/:id` (detail stays 403, also for a group that doesn't exist or was deleted)**, group parse, the group expense/settlement lists and member balances, and expense PUT/DELETE (`Forbidden`). |
| 404 | `User not found` (account gone), or the entity is missing. **`Group not found` for a non-member, a former member, or a missing group** on group PUT/DELETE, expense create, settlement create (both routes of each), add member and add guest (Phase 4), so these answers don't reveal whether a group exists. `POST /leave` uses 404 for "You are not a member of this group". `Not found` for a concurrent-delete race (see above). |
| 409 | `GROUP_UNSETTLED`, `FORMER_MEMBER_BALANCES`, `EXPENSE_HAS_FORMER_MEMBER`, `IDEMPOTENCY_IN_PROGRESS`, `ACCOUNT_UNSETTLED`, `PARTICIPANT_DELETED`; bot link: the chat or number is already linked to another account |
| 410 | Bot link: the token expired or was already used |
| 422 | `POST /api/personal/parse` found nothing; `IDEMPOTENCY_KEY_REUSED` |
| 429 | Rate limits: auth sign-in (30 per 60 s per IP), the Google nonce endpoint (its own 30 per 60 s per IP), add by email (30 per hour per user), `/api/users/find` (20 per minute per user), AI parse (20 per 60 s and 300 per day per user, shared with the bots), insights (30 AI calls per hour per user), `DELETE /api/me` (10 attempts per 10 minutes per user), `GET /api/me/deletion` (its own 30 per 10 minutes per user) |
| 500 | `Something went wrong`: an internal failure. A malformed body and a Redis outage no longer reach this. |
| 503 | `The server is busy, please try again` with `Retry-After: 1` (any DB route, see above). `POST /api/mobile/auth/google`: Google's keys unreachable, or Redis unavailable while recording the nonce. Bot link: Redis unavailable. |

### 1.5 Dates

- **Format:** every `DateTime` is an ISO-8601 UTC string with milliseconds (`"2026-10-16T00:00:00.000Z"`). Cached responses have exactly the same shape.
- **Sending `transactionDate`:** send the device's local date as `"YYYY-MM-DD"`, as the web does. The server stores it as UTC midnight of that date. Do not send a full local timestamp: in IST, `2026-10-01T01:00+05:30` is stored as 30 September.
  - Since Phase 4 the date must lie between 2000-01-01 and one year from today, and only strict ISO formats are accepted (§1.9). Limit the date picker to 2000-01-01 … today + 365 days.
- **Displaying `transactionDate`:** format with `timeZone: "UTC"`. Otherwise users west of UTC see the previous day.
- **Month buckets** use the server's time zone (UTC on Vercel) (`personal-transaction-service.ts`). Always send `month` (1-12) and `year` explicitly, taken from the device's local date.
- **Settlements** have only `createdAt`, which is set by the server. They cannot be backdated.
- **Expenses** have `transactionDate`, `createdAt` and `updatedAt`.

### 1.6 Money

- **Type:** every amount is a Prisma `Float` (double precision) and arrives as a JSON number. INR is implied; there is no currency field.
- **Storage (Phase 4):** every amount is rounded to paise on the way in (§1.9) and stored rounded, at most ₹10 crore. Equal splits the server generates are whole paise and sum exactly to the amount. Rows written before Phase 4 can still hold unrounded values (`33.333333333333336`, `12.125`).
- **Rounding in balances:** every group balance (`debts`, `groupDebts`, `yourBalance`, member balances, the solo entry of the group list, the `solo-transactions` detail `debts`) is computed in whole paise and returned as a 2-dp number (§1.11).
- **Settled:** a balance is settled when it rounds to 0 paise (`|x| < 0.005`). Anything that rounds to ₹0.01 or more is real: the server shows it, it blocks leave, removal and group delete, and it can be settled. Before Phase 4 the rule was `|x| <= 0.01`.
- **Display:** round as `roundCurrencyAmount`: `Math.round((v + Number.EPSILON) * 100) / 100`, then turn `-0` into `0`. Format as `₹` with `en-IN` grouping and 0-2 decimals (`src/lib/currency.ts`).
- **Sending:**
  - Send JSON **numbers**. Plain decimal strings (`"12.50"`) are accepted since Phase 4; anything else is a 400.
  - Round to 2 decimal places before sending (the server rounds anyway).
  - Make splits add up exactly to the amount, with any leftover paise on the payer. The server accepts a raw difference of up to ±0.10 and puts the difference on the largest share (§1.9).
- **Sign convention** in every `debts` and `balances` array: `amount > 0` means that person owes you (or owes the member in question); `amount < 0` means you owe them.

### 1.7 IDs, roles, guests and the virtual group

**IDs and roles**
- Every id is a UUID string.
- **The `:memberId` path parameter is the member's userId**, not `GroupMember.id`.
- `role` is a plain string column. Only `"ADMIN"` and `"MEMBER"` are ever written.

**Guests** (`isPlaceholder: true`, `prisma/schema.prisma:26-34`) come in two kinds:
- **Group guests** (`POST /api/groups/:id/members/placeholder`) have `placeholderGroupId` set.
  - They are deleted together with their group.
  - Removing one from the group leaves the User row behind.
- **Solo guests** (`POST /api/solo/guests`) have `placeholderOwnerId` set to whoever created them.
  - They can only appear in that creator's individual payments.

What both kinds share:
- Their email is synthetic, `placeholder+<uuid>@splitkaro.local`. **Never display it.**
- They have no UPI ID, cannot sign in, and have no realtime channel.
- They can be payers, receivers and split members.
- `isPlaceholder` is returned in group-detail `members[].user`, the solo detail, the placeholder POST response, `GET .../expenses`, group settlements, and the unchanged-role PATCH. Elsewhere, detect a guest by the `@splitkaro.local` email suffix where an email is returned.

**The virtual group `"solo-transactions"`** ("Individual Payments")
- `GET /api/groups` lists it **only while you have non-zero individual balances**.
- `GET /api/groups/solo-transactions` always works.
- To create an individual payment, send `groupId: null`. Every other route treats `solo-transactions` as a group that doesn't exist:

| Route with `:groupId = solo-transactions` | Result |
|---|---|
| `PUT`/`DELETE /api/groups/:id` | 404 `Group not found` |
| `POST .../parse` | 403 `You are not a member of this group` |
| `POST .../leave` | 404 `You are not a member of this group` |
| `POST .../members` | 403 `You are not authorized to add members to this group` |
| `POST .../members/placeholder` | 404 `Group not found` (Phase 4) |
| `PATCH`/`DELETE .../members/:memberId` | 403 `Only admins can ...` |
| `GET .../balances`, `GET .../expenses`, `GET .../settlements` | 403 `You are not a member of this group` |
| `POST .../expenses`, `POST .../settlements`, or `POST /api/expenses` / `/api/settlements` with `groupId: "solo-transactions"` | 404 `Group not found` (Phase 4) |

### 1.8 Server cache and failure behaviour

**Server cache**
- Group, analytics, activity, friends, personal summary and insights GETs read through a Redis cache (TTLs in section 3.3).
- Mutations clear the affected keys before they respond. Since Phase 4 this includes the legacy group expense/settlement routes and personal DELETE without a date.
- Cache keys ignore extra query parameters, so a client cannot bypass a stale entry.

**Redis is bounded and fail-open (Phase 4, Q6)** (`src/lib/redis.ts`, `realtime.ts`, `cache.ts`)
- Every Redis call has a 500 ms budget and a 2 s connect budget, and commands are never queued while Redis is down. After a timeout Redis is treated as down for 5 s, and calls fail at once.
- **Fail-open:** cache reads (fall through to the DB), cache writes and clears, publishing, rate limiters and idempotency claims (the request runs without dedup). A Redis failure after a commit no longer turns a saved write into a 500: the route answers its normal success, and other clients catch up on their next refetch or reconnect.
- **Fail-closed:** the Google sign-in nonce step (2 s, then 503) and bot linking (503).
- `/api/events` answers 200 with a "reconnect later" frame instead of hanging (§3.1).
- After a commit, writes clear caches (bounded at 2 s) before they publish, then respond, so an event never reaches a client before the stale entry is gone.

**What the client must do**
- Set request timeouts: about 15 s in general, about 30 s for the AI endpoints.
- **Create POSTs:** send an `Idempotency-Key` (§1.10). After a timeout, network error, 5xx or 503, retrying with the **same key and the same body** is safe: you get the original result or one new row, never two.
- **PUT and DELETE** take no key. After a timeout or 5xx, treat the outcome as unknown: refetch before retrying (a DELETE that already went through answers 404 on retry).
- On 503 `The server is busy, please try again`, wait for `Retry-After` (1 s) before retrying.
- Disable the submit button while a request is in flight.

### 1.9 Input validation (Phase 4, `src/lib/validation.ts`)

One set of rules for every expense, settlement, personal-transaction, group-name and guest-name write, from the web, the app and the bots. Every failure is a 400 with the message shown; `<Field>` is the name used in the message (`Amount`, `Split amount`, `Description`, `Group name`, `Name`).

**Money** (`amount` on expenses, settlements and personal transactions)
- A JSON number, or a plain decimal string matching `/^\s*\d+(\.\d+)?\s*$/`.
  - Missing, `null` or blank: `Amount is required`.
  - Booleans, arrays, objects, NaN, Infinity, and strings with a sign, hex, an exponent (`"1e3"`) or trailing text (`"100abc"`): `Amount must be a valid number`. A negative JSON number fails the "greater than 0" check below.
- Rounded to paise with `Math.round((x + Number.EPSILON) * 100) / 100`. Extra decimals are rounded, not rejected, and the rounded value is what is stored and returned.
- After rounding: `Amount must be greater than 0` (so `0.004` is refused), and `Amount is too large` above ₹10 crore (100,000,000).

**Splits** (`splits` on group and individual expenses)
- Absent, `null` or `[]`: a group expense uses the equal split below; an individual payment gets `Splits are required for individual payments`.
- Present but not an array: `Splits must be a list`. More than 500 rows: `A payment can have at most 500 participants`.
- Each row is `{ userId: non-empty string, amount }`, else `Every split must name a participant`. A repeated `userId`: `A participant can only appear once`.
- Row amounts parse like money but 0 is allowed: `Split amount is required`, `Split amount must be a valid number`, `Split amount cannot be negative`, `Split amount is too large`.
- Group expenses only: every `userId` must be a current member, else `All split users must be members of this group`.
- The **raw** (unrounded) sum must be within ±0.10 of the rounded amount, else `Split amounts must equal the total expense amount`. At least one raw share must be above 0, else `At least one split must be greater than 0`.
- **Reconciliation:** each share is rounded to paise and the leftover (amount minus the rounded sum) goes to the largest share; the payer wins a tie. Stored splits therefore always add up exactly to the amount. If the leftover would make that share negative: the sum message again. Positive shares that each round to 0 paise (₹0.03 among 7 people) are replaced by an equal split among those people.
- **Equal split** (no splits sent): whole paise across all current members, guests included. Leftover paise go one each to the payer first, then to other members. ₹100 among 3 paid by C: C 33.34, the others 33.33.

**Text** (`cleanText`)
- Limits: descriptions 200 characters; group names and guest names (group and individual-payment guests) 100.
- Processing, in order: must be a string (`<Field> must be text`); Unicode NFC; control characters and invisible formatting characters are removed (zero-width space, LRM/RLM, bidi embeddings and isolates U+202A-U+202E and U+2066-U+2069, U+2060-U+2064, BOM; ZWJ and ZWNJ are kept); every run of whitespace, newlines included, becomes one space; trimmed.
- Length is counted in code points after cleaning, so an emoji counts once.
- Empty after cleaning: `<Field> is required`. Too long: `<Field> must be <max> characters or fewer`.
- The cleaned text is what is stored and returned.

**`transactionDate`**
- Absent, `null` or `""`: now on create, unchanged on PUT.
- Accepted: `"YYYY-MM-DD"` (stored as UTC midnight), an ISO datetime `YYYY-MM-DDTHH:mm[:ss[.sss]][Z|±hh:mm]`, or a finite epoch-milliseconds number. A datetime without a zone is read in the server's time zone (UTC on Vercel). The calendar date must exist, so `2026-02-30` fails.
- Any other value or format: `Transaction date is invalid`.
- Outside 2000-01-01T00:00Z … now + 366 days: `Transaction date must be between 2000-01-01 and one year from today`.

**Category**
- A non-string: `Category is invalid`.
- A string is matched case-insensitively. Unknown values become `OTHER` (expenses, income categories included) or `OTHER_INCOME` (income); this is never a 400.
- Absent or blank: inferred from the description on create, and **kept as stored on every PUT** (group expense, individual payment, personal). A personal PUT that changes `type` without sending a category re-infers it, because the stored category belongs to the old type.

**Flags and enums**
- Personal `type`: `INCOME` or `EXPENSE`, any case. Anything else is 400 `Transaction type is invalid`; before Phase 4 it silently became EXPENSE.
- Group PUT `isArchived` and `simplifyDebts`: a boolean, or omitted (`null` counts as omitted). Anything else is 400 `isArchived must be true or false` / `simplifyDebts must be true or false`.

**Unchanged legacy values on PUT**
- Rows saved before these limits stay editable. On expense PUT and personal PUT, a `description` equal to the stored one after trimming is kept exactly as stored, with no length check, and a `transactionDate` that fails validation but denotes the stored date (the same timestamp, or a `YYYY-MM-DD` within UTC−12 to UTC+14 of it) keeps the stored date.
- On group PUT, a `name` equal to the stored one after trimming is treated as unchanged: no rename, no check, no activity.
- Any new value is fully validated.

**Lists and size**
- Personal batch: 1 to 100 items (§2.2F).
- Request body: at most 256,000 bytes, measured by `Content-Length` or by the bytes actually read; over that is 400 `Invalid request body`.

### 1.10 Idempotency keys (Phase 4, `src/lib/idempotency.ts`)

**Routes:** every create POST: `/api/expenses`, `/api/groups/:id/expenses`, `/api/settlements`, `/api/groups/:id/settlements`, `/api/groups`, `/api/groups/:id/members`, `/api/groups/:id/members/placeholder`, `/api/solo/guests`, `/api/personal/transactions`, `/api/personal/transactions/batch`. Other routes ignore the header.

**Header:** `Idempotency-Key`, 8 to 128 characters from `A-Z a-z 0-9 _ . : -` (a UUID fits). Optional: without it the request runs with no dedup. A malformed key is 400 `Invalid Idempotency-Key`.

**How the server handles it**
- **Order:** auth (401), body (400 `Invalid request body`, plus the early field checks some routes run first), user lookup (404), then the key, then the work. Answers given before the key is read are never stored.
- **Scope:** the key is scoped to your user, the method and the path. The request is fingerprinted by its parsed JSON body, so key order and whitespace don't matter.
- **First use:** the key is claimed (pending, for up to 120 s) and the request runs.
  - A 2xx answer is stored for **24 hours** (bodies up to 256 KB).
  - Any other status, or an error, releases the key, so a corrected retry with the same key runs normally.
- **Same key again:**
  - Same body, original finished: its status and body are replayed with the header `Idempotent-Replayed: true`. Nothing is written, cleared or published again.
  - Same body, original still running: 409 `{ message: "This request is already being processed", code: "IDEMPOTENCY_IN_PROGRESS" }` with `Retry-After: 1`.
  - Different body: 422 `{ message: "Idempotency-Key was already used for a different request", code: "IDEMPOTENCY_KEY_REUSED" }`.
- **Fails open:** if Redis is unavailable when the key is claimed, the request runs without dedup, so a retry during an outage can still duplicate. If storing a finished result fails, retries get 409 until the server stores it (about 6 s later) or the 120 s pending marker expires.

**Client rules**
- Create one key (a UUID v4) per logical submission, when the user presses Save, and send it with the identical body on every retry of that submission: timeout, network error, 5xx, 503, and 409 `IDEMPOTENCY_IN_PROGRESS` after `Retry-After`.
- A new submission (the user changes the form and saves again) gets a new key.
- A replayed response is the original success; handle it the same way.
- On 422 `IDEMPOTENCY_KEY_REUSED`, drop the key, refetch, and tell the user it was already submitted.
- Persist a pending submission's key with its body if you queue writes offline, so a retry after an app restart is still deduplicated (within 24 h).

### 1.11 Group balances (Phase 4, `src/lib/group-ledger.ts`, `src/lib/debts.ts`)

- **Full ledger.** Balances count every expense, split and settlement in the group, including those of **former members**: people who left or were removed, removed guests included. Before Phase 4, rows involving ex-members dropped out of every balance.
- **Integer paise.** Each split and settlement is converted to whole paise once (halves away from zero), and the same integer is added to both sides, so a group's balances always sum to exactly 0, legacy half-paisa rows included.
- **Settled rule.** A balance counts when it is at least 1 paisa after that rounding. The same rule decides which rows are shown and drives the exit and delete guards, so every blocking balance is visible and can be settled. Show every row the server sends; don't filter out `|x| <= 0.01`.
- **Former members in the output.** `debts` (group detail and list), `groupDebts` (detail) and member balances still include rows involving a former member, with that person's name and `isFormerMember: true`. On `groupDebts` the flag is true when either side has left. Former members never appear in `members`, and their UPI ID is never revealed.
- **Exit rule** (leave, remove member): with `simplifyDebts` on, the user's net balance must be 0 paise; with it off, every pairwise balance with every participant must be 0 paise. Otherwise 400 with the existing message and `code: "MEMBER_UNSETTLED"`. Member balances use the group's own mode, so settling exactly those rows unblocks the exit.
- **Delete guard.** `DELETE /api/groups/:id` is refused with 409 `GROUP_UNSETTLED` while any participant's net balance, former members included, is non-zero.
- **Simplify toggle.** Turning `simplifyDebts` off is refused with 409 `FORMER_MEMBER_BALANCES` while a former member has any non-zero pairwise balance.
- **Expenses with former members.** A group expense whose stored or new payer or splits name a former member can't be edited or deleted: 409 `EXPENSE_HAS_FORMER_MEMBER`. Expenses among current members stay editable by any member.
- **Settling with former members.** Any current member may record a payment to or from one former member, capped at the balance shown (§2.2E). This is how a leftover balance with someone who left gets cleared.
- **Locks.** Membership changes, settings changes and group delete lock the group row exclusively; expense and settlement writes take a shared lock. A wait over 5 s ends in 503 `The server is busy, please try again` with `Retry-After: 1`.

---

## 2. Endpoints

### 2.1 Table

| Method | Path | Purpose | Success | Notes |
|---|---|---|---|---|
| POST | `/api/mobile/auth/google/nonce` | Issue a single-use sign-in nonce | 200 `GoogleSignInNonce` | Public; 30/min/IP |
| POST | `/api/mobile/auth/google` | Exchange a Google ID token for tokens | 200 `AuthTokens` | Public; 30/min/IP; **the token must carry a nonce from `/nonce`** |
| POST | `/api/mobile/auth/dev` | Dev login | 200 `AuthTokens` | 404 unless dev login is enabled (§1.1) |
| POST | `/api/mobile/auth/refresh` | Rotate the refresh token | 200 `AuthTokens` | No bearer needed |
| POST | `/api/mobile/auth/logout` | Revoke this device | 204 | Idempotent |
| DELETE | `/api/mobile/auth/sessions` | Revoke all devices | 200 `{revoked}` | Also deletes those devices' push tokens |
| PUT | `/api/mobile/push-token` | Register this install's Expo push token and language (Phase 9) | 200 `{ok:true}` | Mobile bearer with a session id only (403 for a cookie); repeatable |
| DELETE | `/api/mobile/push-token` | Stop pushes to this install | 204 | Optional `{token}`; without it, this session's token |
| GET | `/api/me` | Profile | 200 `MeProfile` | |
| PUT | `/api/me` | Edit name / UPI ID | 200 `MeProfile` | On a change: clears others' caches, `PROFILE_UPDATED` / `MEMBER_UPDATED` |
| GET | `/api/me/deletion` | Can the account be deleted now? (Phase 11) | 200 `{allowed, groups, hasIndividualBalances}` | Read only; same answer as `DELETE /api/me`'s first pass; 30 per 10 min |
| DELETE | `/api/me` | Delete (anonymise) your account (Phase 11) | 200 `{message}` | Body exactly `{confirm:true}`; 409 `ACCOUNT_UNSETTLED` while any balance is open; ends every session |
| GET | `/api/friends` | People you share groups or payments with | 200 `Friend[]` | Cached 300 s |
| GET | `/api/users/find?email=` | Look up a registered user | 200 `UserNameRef` | 20/min/user; rejects yourself |
| GET | `/api/groups[?archived=true]` | Group list with your balances | 200 `GroupSummary[]` | Cached 120 s; solo entry last |
| POST | `/api/groups` | Create a group | 201 `GroupRow` | `GROUP_CREATED` to the creator only (Phase 9); idempotency key |
| GET | `/api/groups/:groupId` | Group detail, or `solo-transactions` | 200 `GroupDetailResponse` | Cached 120 s / 300 s; membership checked before the cache |
| GET | `/api/groups/:groupId/summary` | Detail without expenses and settlements, plus Insights stats (Phase 6) | 200 `GroupSummaryResponse` | Same checks and cache entry as the detail |
| GET | `/api/groups/:groupId/feed[?limit=&cursor=]` | Expenses and settlements merged, one page (Phase 6) | 200 `GroupFeedPage` | Same checks and cache entry as the detail; keyset paging |
| PUT | `/api/groups/:groupId` | Rename, archive, simplify (admin) | 200 `GroupRow` | `GROUP_UPDATED` only when something changed |
| DELETE | `/api/groups/:groupId` | Delete a group (admin) | 200 message | `GROUP_DELETED`; **409 `GROUP_UNSETTLED` until every balance is settled** |
| POST | `/api/groups/:groupId/members` | Add registered users by email (any member) | 201 `AddMembersResponse` | `MEMBER_ADDED`; at most 25; 30/h/user; not on archived groups; idempotency key |
| POST | `/api/groups/:groupId/members/placeholder` | Add guests (admin) | 201 `AddGuestsResponse` | At most 25 names, 100 chars each; idempotency key |
| PATCH | `/api/groups/:groupId/members/:memberId` | Change a role (admin) | 200 | `MEMBER_ROLE_UPDATED` |
| DELETE | `/api/groups/:groupId/members/:memberId` | Remove a member (admin) | 200 message | Member must be settled (§1.11) |
| GET | `/api/groups/:groupId/members/:memberId/balances` | One member's balances, in the group's mode | 200 `{balances}` | Not cached |
| POST | `/api/groups/:groupId/leave` | Leave a group | 200 message | Must be settled (§1.11); clears group caches, including yours |
| POST | `/api/groups/:groupId/parse` | Text to expense draft (AI) | 200 `{suggestion}` | Members only; 1000 chars; rate-limited |
| POST | `/api/expenses` | Create a group or individual expense | 201 `ExpenseRow` | **Use this one**; idempotency key |
| PUT | `/api/expenses/:expenseId` | Edit an expense | 200 `ExpenseRow` | Only the person who added it (Phase 7, Q33); an omitted `category` is kept |
| DELETE | `/api/expenses/:expenseId` | Delete an expense | 200 message | Only the person who added it (Phase 7, Q33) |
| GET | `/api/groups/:groupId/expenses` | Group expenses (no emails) | 200 `GroupExpenseListItem[]` | Web doesn't use it |
| POST | `/api/groups/:groupId/expenses` | Old create route | 201 `ExpenseRow` | Same behaviour as `POST /api/expenses` with a group since Phase 4; prefer that one |
| POST | `/api/settlements` | Record a payment (group or individual) | 201 `GroupSettlement \| SoloSettlement` | **Use this one**; idempotency key; payer or receiver only (Phase 7, Q29) |
| DELETE | `/api/settlements/:settlementId` | Undo a payment (Phase 7, Q31) | 200 message | Recorder, payer, receiver, or an admin for a guest's payment |
| GET | `/api/groups/:groupId/settlements` | Group settlements | 200 `GroupSettlement[]` | |
| POST | `/api/groups/:groupId/settlements` | Old record route | 201 `GroupSettlement` | Same behaviour as `POST /api/settlements` with a group since Phase 4; prefer that one |
| GET | `/api/solo/guests` | Your individual-payment guests | 200 `{guests}` | |
| POST | `/api/solo/guests` | Create a guest | 201 `{guest}` | Idempotency key |
| GET | `/api/personal/transactions` | Transaction list | 200 | Always send month and year |
| POST | `/api/personal/transactions` | Create a transaction | 201 `PersonalTransaction` | Idempotency key |
| PUT | `/api/personal/transactions/:transactionId` | Full update | 200 `PersonalTransaction` | Omitted `type`, `category`, date are kept |
| DELETE | `/api/personal/transactions/:transactionId` | Delete | 200 message | `?transactionDate=` is accepted and ignored |
| POST | `/api/personal/transactions/batch` | Create several | 201 `{transactions}` | 1-100 items; **atomic**; idempotency key |
| GET | `/api/personal/summary` | Month summary | 200 `PersonalSummary` | Cached 120 s |
| GET | `/api/personal/insights` | AI insights | 200 `PersonalInsights` | Cached 3 h (cleared by personal and group writes); slow; 30 AI calls/h/user |
| POST | `/api/personal/parse` | Text to transactions (AI); saves nothing | 200 `{expenses}` | 422 when nothing is found; 3000 chars; rate-limited |
| GET | `/api/analytics/overview` | Home dashboard | 200 `AnalyticsOverview` | Cached 180 s |
| GET | `/api/analytics/groups` | Group spending analytics | 200 `GroupAnalytics` | Cached 180 s |
| GET | `/api/activities` | Activity feed (up to 30) | 200 `Activity[]` | Cached 60 s |
| GET | `/api/events` | Realtime SSE stream | 200 `text/event-stream` | See section 3 |
| POST | `/api/telegram/link` | Link a Telegram chat to your account | 200 `{linked: true}` | Bearer or cookie; single-use token |
| POST | `/api/whatsapp/link` | Link a WhatsApp number to your account | 200 `{linked: true}` | Bearer or cookie; single-use token |

Not for the app:
- `/api/auth/[...nextauth]` (web cookie sign-in). Since Phase 3 (Q27) it refuses a Google profile without an email or without `email_verified === true` and redirects to `/login?error=EmailNotVerified`. Like mobile, it never overwrites a non-blank stored name, and `update()` re-reads the name from the DB, ignoring any client-sent name.
- `/api/telegram/webhook` and `/api/whatsapp/webhook`
- the pages `/link-telegram?token=` and `/link-whatsapp?token=`. Since Phase 3 they only show a confirmation (cookie session); they never link or consume the token. Linking happens when the user presses "Link account", which POSTs to the link routes above.

### 2.2 Endpoint details

Each entry gives errors **in the order the server checks them**. "Invalid request body" is the 400 for malformed JSON, an empty body or a non-object body (§1.4).

#### A. Auth (`src/app/api/mobile/auth/**`)

**`POST /api/mobile/auth/google/nonce`** (`issueGoogleNonce` in `mobile-auth-service.ts`; Phase 3, Q26)
- Public: no auth, no body. POST only (GET gives 405).
- **200:** `{ nonce: string, expiresAt: ISO string }` with `Cache-Control: no-store`. The nonce is 48 base64url characters and **opaque to the client**; it expires 10 minutes after issue.
- **Stateless:** the nonce is HMAC-signed with a key derived from `NEXTAUTH_SECRET` and carries its own expiry. Nothing is stored when it is issued, so this endpoint does not depend on Redis and never returns 503.
- **Errors:**
  1. 429 `Too many attempts, try again shortly` (30 per 60 s per IP, bucket `mobile-google-nonce:<ip>`, separate from sign-in; fails open)
  2. 500 `Something went wrong` (for example `NEXTAUTH_SECRET` missing)
- Fetch a fresh nonce for every sign-in attempt and pass it to Credential Manager (`setNonce`).

**`POST /api/mobile/auth/google`** (`verifyGoogleIdToken` + `createMobileSession` in `mobile-auth-service.ts`)
- **Body:** `{ idToken: string; platform?: "ios" | "android"; deviceName?: string }`.
  - `idToken` is required and trimmed.
  - Any other `platform` value is stored as null.
  - `deviceName` is trimmed and cut to 100 characters.
- **Token checks:**
  - signature verified against Google's JWKS (RS256 only; a token must name a `kid` from the set);
  - issuer `accounts.google.com` or `https://accounts.google.com`;
  - audience is `GOOGLE_CLIENT_ID` or any id in `GOOGLE_MOBILE_CLIENT_IDS` (comma-separated);
  - `exp` and, if present, `nbf` (no clock tolerance);
  - `email_verified === true` (the boolean; the string `"true"` is rejected);
  - **the `nonce` claim (Phase 3)**: it must be a nonce issued by `/nonce`, unexpired and never used before. It is checked after the signature and `email_verified`, so a forged or unverified token can't use one up, and before any user or session write.
- **Android tokens (Phase 2):** the app passes the **web** client ID (`GOOGLE_CLIENT_ID`) as Credential Manager's `serverClientId`, so `aud` is the web client and no Android client ID belongs in `GOOGLE_MOBILE_CLIENT_IDS`. `azp` is the Android OAuth client of whichever key signed the build, so it differs per build and is not checked. **A server-issued nonce is required** (Phase 3); the nonce travels inside the ID token, not in the request body.
- **Single use:** a used nonce is recorded in Redis (`google-nonce-used:<nonce>`, `SET NX`, until the nonce's own expiry plus 1 s). So an ID token can be exchanged once; a retry after a lost response gets 401 `Sign-in expired, please try again`. Sign in again with a fresh nonce instead of retrying.
- **200:** `AuthTokens`.
- **Errors:**
  1. 429 `Too many attempts, try again shortly`. Keyed by the first IP in `x-forwarded-for`.
  2. 400 `Invalid request body`
  3. 400 `idToken is required`
  4. 401 `Invalid Google sign-in token` (bad signature, issuer, audience or expiry)
  5. 503 `Google sign-in is temporarily unavailable` (Google's keys unreachable)
  6. 401 `Google account email is not verified`
  7. 401 `Invalid Google sign-in token`: the `nonce` claim is missing, malformed or forged
  8. 401 `Sign-in expired, please try again`: the nonce has expired
  9. 503 `Google sign-in is temporarily unavailable`: Redis is down or slower than 2 s while recording the nonce (**fails closed**)
  10. 401 `Sign-in expired, please try again`: the nonce was already used
  11. 500 `Something went wrong`. This also covers a missing client-id config or `NEXTAUTH_SECRET`, and the missing `MobileSession` table.
- **Side effects:**
  - Upserts the User by email (case-insensitive; never matches a guest row). **A non-blank stored name is never changed by sign-in** (Phase 3, Q16). The Google name (trimmed, at most 100 characters) is used only for a new user or a blank stored name; a missing or blank Google name falls back to the email's local part.
  - Parallel first sign-ins for one email (double tap, retry, web and app at once) share one User row. Before Phase 2 the losers got 500 (unique-email race in `upsertSignedInUser`, shared with web sign-in).
  - When an address has both a legacy mixed-case row and a lowercase row, the lowercase row wins and the other is left alone (`DELETE /api/me` anonymises both). Before Phase 2 the mixed-case row could be picked, and normalizing its email hit the unique index: 500 on every attempt, web included.
  - Creates a `MobileSession` row (only a SHA-256 hash of the refresh token is stored) and prunes this user's expired sessions.
- **Tested by** `expense-ai/scripts/e2e-google-auth.mjs` (72 checks, 73 with `GOOGLE_MOBILE_CLIENT_IDS` set; the used-nonce marker checks run only with a loopback `REDIS_URL`), which signs its own tokens against a mocked Google key set and mints nonces with `NEXTAUTH_SECRET`; see "Local test database" in `PHASES.md`.

**`POST /api/mobile/auth/dev`** (`authorizeDevLogin` in `src/lib/auth.ts`)
- **Body:** `{ email: string; password: string; platform?; deviceName? }`.
- **Errors:**
  1. **404 `Not found` unless dev login is enabled**: `NODE_ENV` is not production, `ALLOW_DEV_LOGIN=1`, and `DATABASE_URL` is a local host (section 1.1). This is checked first.
  2. 429
  3. 400 `Invalid request body` (also `null`, an array, a string or a number)
  4. 400 `email and password are required` (either field not a string)
  5. 401 `Invalid email or password`. Returned when the password, trimmed, is not `DEV_LOGIN_PASSWORD` (default `"password"`), or the email has no `@`.
  6. 500
- **200:** `AuthTokens`, with provider `dev`.
- **Side effects:** creates the user if missing, named after the email's local part. An existing user's name is left alone.
- **Dev tokens where dev login is off:** dev access tokens are rejected (401), and dev refresh sessions are deleted on refresh. That covers production, and also a local server started without `ALLOW_DEV_LOGIN=1` or pointed at a remote DB.

**`POST /api/mobile/auth/refresh`** (`rotateMobileSession` in `mobile-auth-service.ts`)
- **Body:** `{ refreshToken: string }`. No bearer needed, and no rate limit.
- **200:** `AuthTokens` with a new refresh token. The user's name and email are re-read from the DB.
- **Errors:**
  - 400 `Invalid request body` (not a JSON object)
  - 400 `refreshToken is required` (a JSON object without a non-empty string `refreshToken`)
  - 401 `Session expired, please sign in again`. Returned for:
    - an unknown, malformed or forged token;
    - an expired session;
    - a dev session on a server where dev login is off (production, no `ALLOW_DEV_LOGIN=1`, or a non-local DB; see §1.1);
    - a previous token replayed after the 5-minute grace window, or any older token from the session. Both also delete the session.
  - 500
- **Expiry:** each refresh moves the expiry to `min(now + 30 days, first sign-in + 180 days)`. A retry inside the grace window returns the same successor and the stored expiry.

**`POST /api/mobile/auth/logout`**
- **Body:** `{ refreshToken }`. Any token the session ever issued works (current, previous or older). A forged token revokes nothing.
- **204** with no body, even for an unknown token.
- **Errors:** 400 `Invalid request body` (not a JSON object); 400 `refreshToken is required`; 500.
- Clear local storage even if this call fails.

**`DELETE /api/mobile/auth/sessions`** (bearer or cookie)
- **200:** `{ revoked: number }`.
- **Errors:** 401; 404 `User not found`; 500.
- Revokes every app install, this one included. Access tokens stay valid for up to 15 minutes.
- Since Phase 9 each install's push token goes with its session (cascade), so revoked installs get no more pushes.

**`PUT /api/mobile/push-token`** (Phase 9, `src/app/api/mobile/push-token/route.ts`)
- **Auth:** a mobile bearer token that carries its session id (`sid`), and that session must still exist. A web cookie or an old token without `sid` gets 403 `Push notifications need the app's sign-in`; a missing, expired or revoked one gets 401.
- **Body:** `{ token, platform, locale }` (`PushTokenRegistration`). 400 `Invalid request body` (not an object), `Invalid push token` (not `ExponentPushToken[…]`/`ExpoPushToken[…]`, at most 200 characters inside the brackets, no spaces), `Invalid platform` (`android`/`ios`), `Invalid language` (`en`/`hi`/`or`).
- **200:** `{ ok: true }`. Safe to repeat; the app calls it after sign-in, when the language changes and when the token rotates.
- One row per token **and** one per session: registering a token another account had (the phone changed hands) moves it, and a new token for this session replaces the old one.
- The row is deleted with its `MobileSession` (logout, sign out of all devices, reuse revocation), so a signed-out phone stops getting pushes even if the app never unregistered.

**`DELETE /api/mobile/push-token`** (Phase 9)
- Same auth. Optional body `{ token }`: deletes that token if it is yours. Without a body: deletes this session's token. **204** either way.

#### B. Profile and people

**`GET /api/me`** (`src/app/api/me/route.ts`)
- **200:** `{ id, name: string|null, email, upiId: string|null, createdAt }`.
- **Errors:** 401, 404, 500.
- `upiId` is PII: never log it.

**`PUT /api/me`** (`me/route.ts`)
- **Body:** `{ name?: string; upiId?: string | null }`.
- **Checks, in order:**
  1. 401
  2. 400 `Invalid request body`
  3. 400 `Nothing to update` when both fields are missing (`{}`).
  4. 400 `Name cannot be empty`: a non-string or blank name. The name is stored trimmed.
  5. 400 `Name is too long`: over 100 characters after trimming.
  6. 400 `Invalid UPI ID format (e.g. name@bank)`: any type other than string or null, a trimmed length over 100, or a value not matching `/^[\w.-]+@[\w.-]+$/`.
  7. **`upiId` of `null`, `""` or whitespace clears it** (response `upiId: null`).
  8. 404 `User not found` if there is no user row, or if the account was deleted (`DELETE /api/me`) while this request was in flight: the write only applies while the row still has the address it was found by, so a deleted account never gets its name or UPI ID back (Phase 11).
- **200:** `MeProfile`.
- **Side effects (Phase 3, Q16):** only when the name or UPI ID actually changes (saving identical values does nothing):
  - clears the caches that show you to others: every group you are in, and on a name change also groups where you have expenses or settlements, plus the user caches of your real individual-payment counterparts;
  - then publishes `PROFILE_UPDATED` on `user:<you>`, `MEMBER_UPDATED` on each of those `group:<gid>`, and, on a name change, `MEMBER_UPDATED` on `user:<id>` for each counterpart.
  - This fan-out is bounded at 2 s and never fails the request; on a Redis outage the old values expire by TTL.
- Your access token keeps the old `name` until the next refresh, so update local user state from this response.

**`DELETE /api/me`** (`me/route.ts`, `src/lib/account-deletion-service.ts`, Phase 11)
- **Body:** exactly `{ "confirm": true }`. Extra keys are ignored: ids or emails in the body never choose the account, only the session does.
- **Checks, in order:**
  1. 401 (bearer or cookie)
  2. 400 `Confirm the deletion with {"confirm": true}`: no body, malformed or non-object JSON, or `confirm` missing or anything but `true` (`false`, `"true"`, `1`, `null`).
  3. 404 `User not found`: no user row for the session (e.g. already deleted from another device).
  4. 429 `Too many attempts, try again in a few minutes`: 10 attempts per 10 minutes per user (each refusal reads every ledger the user is in).
  5. 409 `ACCOUNT_UNSETTLED`, nothing changed: `{ message: "Settle all your balances before deleting your account", code, groups: [{ id, name, isMember }], hasIndividualBalances }`.
     - `groups`, sorted by name: every group where your balance is not zero, by the same rule as leaving (pairwise, or net with `simplifyDebts`). That includes a group you left whose ledger still shows you with a balance (`isMember: false`, legacy data: you can't open it, its members must record the payment), and a group where you are the **only real member left** (the rest are guests) when someone who left it still has a balance there.
     - Balances with or among guests in a group where you are the only real member left do **not** block: that group is deleted with the account.
     - `hasIndividualBalances`: an open individual-payment balance between you **or one of your own individual-payment guests** and anyone else (a real user, or another user's guest). Balances between you and your own guests do not block.
     - **Legacy duplicate rows:** some addresses have a lowercase row and an older mixed-case row (sign-in uses the lowercase one, an old cookie may still name the other). They are one person: the balances of every non-guest row whose email matches yours ignoring case are checked, `groups` lists the unsettled groups of all of them, and a balance between two of those rows counts like any other. On 200 all of them are anonymised in the same transaction.
  6. 503 busy (a lock wait, or your groups kept changing while they were being locked).
- **200:** `{ "message": "Account deleted" }`. Everything happens in one transaction, with every affected group locked (`FOR UPDATE`, in id order) and then your user row, and the balances checked again under the locks:
  - **Groups:** you leave every group (Activity `MEMBER_LEFT`, text `Deleted user left the group`). If you were its last real admin, the earliest-joined remaining real member becomes `ADMIN` first (Activity `MEMBER_ROLE_UPDATED`, `metadata {memberId, role}`). A group where you were the only real member left is deleted like `DELETE /api/groups/:id`, its guests and records with it.
  - **The user row is kept** (other people's expenses, splits and settlements point at it) and anonymised: `name` is `Deleted user`, `email` is `deleted-<id>@deleted.invalid`, and `upiId`, `password`, `telegramChatId` and `whatsappPhone` are cleared. The tombstone address can't sign in, be found (`/api/users/find`, add by email, friends) or be added to anything. **Signing in again with the same Google account (or dev login) creates a new, empty account.**
  - **Removed:** personal transactions; mobile sessions (with their push tokens and tickets); your activity rows without a group that name nobody else; your individual-payment guests, with every individual expense or payment that involves only you and those guests. Individual records shared with anyone else stay, and so does a guest named in one.
  - **Kept:** group history (expenses, settlements, activities; activity text written before the deletion still contains the old name) and individual records shared with others. They now show `Deleted user`.
  - **Your email address** is replaced with `Deleted user` in every activity row (any letter case, message text and metadata such as legacy `addedUserEmails` / `addedUserEmail`), whoever wrote it. A longer address that merely contains yours is left alone.
  - **Sessions:** every refresh token is gone (401), every bearer token gets 401 on its next call (§1.2), and a web cookie resolves to no user (404). Open streams end with `reauth` (`revoked` for a bearer stream, `gone` for a cookie stream) at their next re-validation.
  - **After the commit:** `MEMBER_LEFT` on each `group:<gid>` left and on `user:<you>`; `GROUP_DELETED` on each deleted group's channel and on `user:<you>`; `MEMBER_ROLE_UPDATED` on `user:<promoted>`; then the `PUT /api/me` name-change fan-out (`MEMBER_UPDATED` / `PROFILE_UPDATED`), so others see `Deleted user`. No push notification. Your caches, rate-limit counters, idempotency records, personal summary and insights caches and pending bot drafts are deleted from Redis.
- **Afterwards,** anything that would give the deleted account a balance again is refused: a new individual expense or payment naming it is 400 `One or more participants no longer exist`; editing or deleting an individual expense, or undoing any payment, that names it is 409 `PARTICIPANT_DELETED`; group expenses that name it were already blocked (`EXPENSE_HAS_FORMER_MEMBER`: it is a former member everywhere). A racing write either commits first (and the deletion answers 409) or waits for the deletion and is refused.
- **Your own requests racing the deletion** (one found your row just before it committed) wait for it and write nothing: `PUT /api/me`, `POST /api/groups`, personal transactions (app, web and bots), `POST /api/solo/guests` answer 404 `User not found`; an app sign-in answers 401 `Session expired, please sign in again`. A group you created just before the deletion locked your row is found under the lock and deleted with the account.
- **Client:** on 200, sign out locally (no logout call: the session is already gone). Treat 404 `User not found` from this route as "already deleted". Show `groups` as links only where `isMember` is true. Ask `GET /api/me/deletion` first and only offer the destructive button when it says `allowed`; a 409 here is then a race (a balance changed in between) and is shown the same way.

**`GET /api/me/deletion`** (`me/deletion/route.ts`, `checkAccountDeletion` in `src/lib/account-deletion-service.ts`, Phase 11)
- Whether `DELETE /api/me` would be refused for open balances, so a client can say so **before** asking for confirmation. Read only: it never writes to the DB, publishes or clears caches (only its rate-limit counter moves).
- **Checks, in order:**
  1. 401 (bearer or cookie).
  2. 404 `User not found`: no user row for the session (e.g. a cookie of an account already deleted; a deleted account's bearer token gets 401 first, §1.2).
  3. 429 `Too many attempts, try again in a few minutes`: 30 checks per 10 minutes per user, a bucket of its own (`ratelimit:account-check:<uid>`), so checking never uses up the `DELETE`'s attempts. Fails open on a Redis outage, like every rate limit.
- **200:** `{ "allowed": boolean, "groups": [{ id, name, isMember }], "hasIndividualBalances": boolean }`. `allowed` is `groups.length === 0 && !hasIndividualBalances`. It is computed by exactly the unlocked first pass the `DELETE` starts with (the same rows of the person, legacy duplicates included, the same groups and the same rules), so `groups` and `hasIndividualBalances` are what a `DELETE` sent now would put in its 409 body, in the same order (by name).
- There is no id parameter: query strings and bodies are ignored, the session alone picks the account.
- `allowed: true` is not a promise: the `DELETE` checks again under locks and may still answer 409 if a balance changed in between.
- **Older servers** don't have this route: Next answers 404 (no JSON `User not found` message) or 405. Clients then fall back to the confirmation and let the `DELETE` decide.

**`GET /api/friends`** (`src/app/api/friends/route.ts`)
- **200:** `Array<{ id, name: string|null, email, isPlaceholder?: false }>`.
- Contents: non-guest co-members of every group you are in (archived included), plus the real counterparties of your individual expenses and settlements. You are excluded. For an individual expense you didn't pay, only its payer is added, not the other participants.
- Entries found through individual payments carry an extra `isPlaceholder: false`. Ignore it.
- Order: insertion order, group members first. No pagination.
- Cached as `friends:<uid>` for 300 s.
- **Errors:** 401, 404, 500.

**`GET /api/users/find?email=`** (`src/app/api/users/find/route.ts`)
- The email is trimmed and lower-cased; the exact row is preferred, then a case-insensitive match. Guests are excluded.
- **200:** `{ id, name }`, **no email** (Phase 3).
- **Errors:**
  1. 401
  2. 400 `Email is required`
  3. 400 `Enter a valid email address` (no `@`, or over 254 characters)
  4. 400 `You can't add yourself` (your own address, compared after trimming and lower-casing)
  5. 404 `User not found` (your own row is missing)
  6. 429 `Too many lookups, try again shortly`: 20 per minute per user. Every lookup counts, found or not.
  7. 404 `User not found`
  8. 400 `You can't add yourself` (a legacy mixed-case row that is yours)
  9. 500
- It still reveals whether an email is registered, but only at the rate limit.

#### C. Groups and membership

**`GET /api/groups[?archived=true]`** (`src/app/api/groups/route.ts`)
- `archived=true` returns **only** archived groups. Any other value returns only active groups.
- **200:** `GroupSummary[]`. Real groups come first, in no defined order; the solo entry is appended last.

  Real group:
  - `totalSpent`: raw sum of every expense in the group, including ones paid by ex-members.
  - `yourBalance`: your net over the full ledger, in whole paise (§1.11); > 0 means you are owed overall. It matches the detail view.
  - `debts`, from the same full ledger as the detail view:
    - `simplifyDebts` true: greedy simplified transfers, as your slice.
    - `simplifyDebts` false: pairwise.
    - 2-dp amounts; only entries of at least ₹0.01. `name` falls back to `"Someone"`, never the email.
    - Each entry has `isFormerMember: boolean` (Phase 4): true when that person has left the group.
  - `members`: **the first 2 characters of each name, upper-cased** (`"RA"` for "Rahul Sharma", not initials), guests included; `"??"` when there is no name.
  - `simplifyDebts`.

  Solo entry (`id: "solo-transactions"`, `name: "Individual Payments"`, `members: ["👤"]`, `isSolo: true`, no `simplifyDebts`):
  - Present only while some solo balance is at least ₹0.01 in either direction. **It is added even when `archived=true`.**
  - `totalSpent` is every individual expense you paid, settled ones included.
  - `debts` and `yourBalance` are summed in whole paise (2-dp amounts). `name` falls back to `"Someone"`. No `isFormerMember`.
- **Cache:** `groups:<uid>:active|archived`, 120 s.
- **Errors:** 401, 404, 500 `Something went wrong`.
- No pagination: the route loads the full ledger of every group in the list.

**`POST /api/groups`** (`groups/route.ts`)
- **Body:** `{ name: string }`, cleaned as in §1.9 (at most 100 characters), stored cleaned.
- **Idempotency key** supported (§1.10).
- **201:** `GroupRow`.
- **Errors:**
  1. 401
  2. 400 `Invalid request body`
  3. 400 `Group name is required` (missing, `null` or blank), `Group name must be text`, `Group name must be 100 characters or fewer`
  4. 404
  5. 400 `Invalid Idempotency-Key`, 409 `IDEMPOTENCY_IN_PROGRESS`, 422 `IDEMPOTENCY_KEY_REUSED`
  6. 500 `Something went wrong`
- **Side effects:** in one transaction, creates the Group and a GroupMember with role ADMIN for you. Then `invalidateUserCaches(you)`.
- **No event and no Activity row.** Reconnect SSE afterwards so the stream picks up the new group's channel.
- The web's Trip/Home/Lunch type picker is UI only and is not sent.

**`GET /api/groups/:groupId`** (`groups/[groupId]/route.ts`)
- **Check order:**
  1. 401
  2. 404 `User not found`
  3. 403 `You are not a member of this group` (real groups only). **Checked before the cache** since Phase 3 (Q4), so a member who left or was removed gets 403 at once. Also returned for a group that doesn't exist or was deleted.
  4. cache hit on `group:<gid>:<uid>`
  5. the solo branch
  6. 404 `Group not found` (a guard only)
  7. 500 `Something went wrong`
- **200 for a real group:** `GroupDetail`
  - The raw Group fields.
  - `members[]`: `{ id, role, createdAt, groupId, userId, user: { id, name, email, upiId, isPlaceholder } }`. In no defined order; current members only; guests included; **`email` and `upiId` are PII**.
  - **UPI visibility (Phase 3):** `upiId` is always present as a key. It is your own UPI ID on your entry. For another member it is non-null only when **you currently owe them** and **they have acted in the group** (they created it, or have any Activity row in it):
    - "owe" means a transfer of at least ₹0.01 from you to that **current** member in the group's mode (simplified transfers, or pairwise);
    - guests and former members are always null.
    - Treat null as "pay manually".
  - `expenses[]`: **all** of them, sorted by `transactionDate` desc, with no pagination. Each has the Expense fields plus `payer: { name, isPlaceholder }` and `splits[]: { id, amount, expenseId, userId, user: { name } }`. The payer may be an ex-member. **`canManage: boolean`** (Phase 7, Q33): true when you may edit or delete it (see `PUT /api/expenses/:expenseId`). `createdById` is never included.
  - `settlements[]`: sorted by `createdAt` desc. Each has the Settlement fields plus `payer` and `receiver` as `{ id, name, isPlaceholder }`, and **`canUndo: boolean`** (Phase 7, Q31; see `DELETE /api/settlements/:settlementId`). `createdById` is never included.
  - `debts[]`: your view, `{ userId, name, amount, isFormerMember }` (same rules as the list).
  - `groupDebts[]`: `{ fromUserId, fromName, toUserId, toName, amount, isFormerMember }`, 2-dp amounts of at least ₹0.01. A missing or blank name is `"Someone"`, never the email. `isFormerMember` is true when either side has left.
    - `simplifyDebts` on: the simplified transfers.
    - `simplifyDebts` off: every pair netted, from `buildPairwiseTransfers`.
  - **Balances use the full ledger (Phase 4, §1.11):** expenses, splits and settlements that involve former members count, and rows with a former member appear in `debts` and `groupDebts` with that person's name. Before Phase 4 they dropped out of every balance.
- **200 for `solo-transactions`:** `SoloGroupDetail`.
  - Fields: `{ id, name, isSolo: true, simplifyDebts: false, members, expenses, settlements, debts }`.
  - `expenses` are sorted by **`createdAt`** desc. Payer and split users are `{ id, name, isPlaceholder }`, with **no email** (Phase 3).
  - Each expense has **`youActAsPayer: boolean`**: true when you paid, or when the payer is a guest you created (a guest can't sign in, so its owner acts as the payer). Balances still use the real `paidById`, so you owe your guest your share.
  - **`canManage: boolean`** (Phase 7, Q33): true when you added it, or, for rows from before that was tracked, when `youActAsPayer`. Offer edit and delete only then.
  - **When both `youActAsPayer` and `canManage` are false, `splits` holds only your own split**; `amount` is still the full total. Whoever added a payment sees every split, so they can edit it.
  - Settlements carry `canUndo: true` (you are always one side). `createdById` is never included (on a trimmed row it could name a hidden participant).
  - `settlements` are unordered. Payer and receiver are `{ id, name, isPlaceholder }`.
  - `members[]` lists only you, the payers of expenses you owe on, the split users of expenses you paid, and settlement counterparties. Entries are `{ userId, user: { id, name, isPlaceholder } }`. Your own entry is the fallback `{ name: tokenName || "You", email }` only while you appear in no individual expense or settlement; after that it is overwritten like the others.
  - `debts` are summed in whole paise; rows that net to 0 paise are omitted, so every amount is at least ₹0.01. `name` falls back to `"Someone"`. No `isFormerMember`.
  - There is no `groupDebts`, `createdAt`, `isArchived`, `createdById`, `member.id` or `member.role`.
- **Cache:** `group:<gid>:<uid>`, 120 s; `group:solo-transactions:<uid>`, 300 s.
- **Web behaviour:** the web hook throws `NOT_FOUND` on 403 or 404 and navigates away (`src/hooks/queries/useGroupDetail.ts:5`).
- **Still 403 for a missing group** (Phase 3 behaviour kept): unlike PUT and DELETE on the same path, which answer 404 `Group not found`.

**`GET /api/groups/:groupId/summary`** (Phase 6, Q20; `groups/[groupId]/summary/route.ts`, `src/lib/group-detail-service.ts`)
- Reads the **same detail** as `GET /api/groups/:groupId`: the same check order (401, 404 `User not found`, 403 for a non-member or a missing group), the same cache entry `group:<gid>:<uid>`, so cache clears and realtime rules need nothing new. Works for `solo-transactions`.
- **200:** the detail without `expenses` and `settlements`, plus `stats` (`GroupStats`): `expenseCount`, `settlementCount`, `total` (sum of every expense), `myShare` (sum of your splits), `iPaid` (expenses whose `paidById` is you), `settledOut` (settlements you paid), and `categories` (`{ category, total, count }` by total desc; empty category = `OTHER`).
- These are the web's group Insights (`groups/[groupId]/page.tsx`), computed with the same raw float sums in the same order, so they equal what the web shows. Round with `roundCurrencyAmount` before display. Net balance is still the sum of `debts`.

**`GET /api/groups/:groupId/feed[?limit=&cursor=]`** (Phase 6, Q20; `groups/[groupId]/feed/route.ts`)
- Same checks and cache entry as the detail. A bad `limit` or `cursor` is checked after auth: 400 `Invalid limit` (not an integer 1-100) or 400 `Invalid cursor`.
- **200:** `{ items, nextCursor }`. Items are the detail's expenses and settlements, each with `kind: "expense" | "settlement"` and otherwise exactly the detail's fields (solo items keep `youActAsPayer` and the trimmed splits).
- **Order:** the web's merged feed, newest first by `transactionDate` (settlements: `createdAt`), ties broken by id descending.
- **Paging:** `limit` defaults to 30. `nextCursor` is opaque (base64url of the last row's sort key) and `null` on the last page. Keyset paging means a row added or deleted between pages never makes the next page repeat or skip older rows; a refetch of page 1 shows new rows.
- **Cost:** the server still loads the full ledger for balances, so paging saves payload and client memory, not DB work. Each page re-reads the cached detail (one Redis GET of the whole group); fine at today's sizes, and Q28 caps would bound it.
- The web keeps using the full detail. Old app versions are unaffected (both routes are new).

**`PUT /api/groups/:groupId`** (`[groupId]/route.ts`)
- **Body (every field optional):**
  - `name`: cleaned as in §1.9 (at most 100 characters) and stored cleaned. **A blank or whitespace-only name is ignored** (no rename). A name equal to the stored one after trimming is unchanged, even if it predates the cap. `null` counts as omitted; any other non-string gives 400 `Group name must be text`.
  - `isArchived`: boolean (§1.9).
  - `simplifyDebts`: boolean (§1.9).
- **No-op (Phase 4):** `{}`, or values equal to the stored ones, return 200 with the group and write, clear and publish nothing.
- **Check order:**
  1. 401
  2. 400 `Invalid request body`
  3. 400 `Group name must be text`
  4. 400 `isArchived must be true or false`, then `simplifyDebts must be true or false`
  5. 404 `User not found`
  6. **404 `Group not found`**: the group is missing **or you are not a member** (Phase 4; also for a former member and `solo-transactions`)
  7. 403 `Only group admins can edit this group`
  8. 400 `Group name must be 100 characters or fewer`
  9. **409 `FORMER_MEMBER_BALANCES`** when turning `simplifyDebts` off while a former member has a non-zero pairwise balance (§1.11)
  10. 503 busy
- **200:** `GroupRow`.
- **Side effects** (only when something changed), all under the group lock:
  - Activity rows, in the same transaction:
    - `GROUP_RENAMED` with `{oldName, newName}`
    - `GROUP_ARCHIVED` or, since Phase 4, `GROUP_UNARCHIVED` (no metadata)
    - `GROUP_SIMPLIFICATION_UPDATED` with `{simplifyDebts}`
  - Activity text uses `"Someone"` when the actor has no name.
  - After commit, `invalidateGroupCaches`, then `GROUP_UPDATED`.
- **Errors:** 500 `Something went wrong`.

**`DELETE /api/groups/:groupId`** (`[groupId]/route.ts`)
- **Check order:**
  1. 401
  2. 404 `User not found`
  3. **404 `Group not found`**: the group is missing **or you are not a member** (Phase 4)
  4. 403 `Only group admins can delete this group`
  5. **409 `{ message: "Settle all balances before deleting this group", code: "GROUP_UNSETTLED" }`** while any participant's net balance, former members included, is at least ₹0.01 (§1.11)
  6. 503 busy
- **200:** `{ message: "Group deleted successfully" }`. **Errors:** 500 `Something went wrong`. Two concurrent deletes: the loser gets 404 `Group not found`.
- **Side effects** (one transaction under the exclusive group lock):
  - Guests of this group that rows outside it still reference (legacy individual payments, another group) are detached from the group instead of being deleted.
  - The group's expenses (with their splits) and settlements are deleted, then the group; the database cascades to members, activities and the remaining guest users. The old FK failure on guests with splits is fixed.
  - **After the commit:** caches are cleared for every member and everyone in the ledger, then `GROUP_DELETED` is published on `group:<gid>` and on `user:<id>` of each real member, with `groupId` (§3.2). No Activity row (the group's activities are deleted with it).
- Once settled, the delete is still permanent. Put a confirmation in front of it, and on 409 `GROUP_UNSETTLED` show the open balances.

**`POST /api/groups/:groupId/members`** (`members/route.ts`)
- **Body:** `{ emails?: string[]; email?: string }`.
  - The two fields are merged, trimmed, lower-cased and de-duplicated. Non-strings and blanks are dropped silently.
  - At most **25** distinct emails per request.
- **Who may call:** **any member**, not just admins (a Phase 3 decision, Q9). **Archived groups are blocked** (Phase 3).
- **Check order:**
  1. 401
  2. 400 `Invalid request body`
  3. 400 `At least one email is required`
  4. 400 `You can add at most 25 people at once`
  5. 404 `User not found`
  6. 400 `Invalid Idempotency-Key`, 409 `IDEMPOTENCY_IN_PROGRESS`, 422 `IDEMPOTENCY_KEY_REUSED` (§1.10)
  7. **404 `Group not found`** (non-member or missing group; Phase 4). `solo-transactions` still gets 403 `You are not authorized to add members to this group`.
  8. 400 `Cannot add members to an archived group`
  9. 429 `Too many add requests. Please try again later.`: 30 requests per hour per user, counted before the lookup, so failed attempts count too. Fails open if Redis is down.
  10. 404 when an email has no registered account: `This person hasn't signed up yet` (one email requested) or `Some of these people haven't signed up yet`, with `emails: string[]`.
  11. 400 when a user is already a member: `This person is already in this group` or `Some of these people are already in this group`, with `emails: string[]`.
  - `emails` lists only your own normalised inputs that failed; messages never contain an address.
- **All or nothing.**
- **201:** `{ addedCount, members: GroupMemberRow[] }`, with no nested `user`.
- **Side effects:**
  - One transaction re-checks the archive flag under a row lock, creates the members, and writes an Activity `MEMBER_ADDED` with `{ addedUserIds, addedUserNames }`.
  - Then `invalidateGroupCaches`, then `MEMBER_ADDED` to `user:<added>` for each added user (**with `groupId`**) and to `group:<gid>`.
- **Edge cases:** a concurrent duplicate add gives 400 `Some of these people are already in this group` (no `emails`). An archive committed during the add gives 400 `Cannot add members to an archived group`.

**`POST /api/groups/:groupId/members/placeholder`** (`members/placeholder/route.ts`)
- **Body:** `{ names: string[] }` or `{ name: string }`. `names` wins when it is present.
  - Each name is cleaned as in §1.9. Since Phase 4 a blank or non-text entry rejects the whole request instead of being dropped. Names are **not** de-duplicated.
  - 1 to **25** names per request, each **100** characters or fewer (was 60).
- **Idempotency key** supported (§1.10).
- **Check order:**
  1. 401
  2. 400 `Invalid request body`
  3. 400 `Names must be a list` (`names` present but not an array)
  4. 400 `At least one name is required`
  5. 400 `You can add at most 25 guests at once`
  6. 400, for the first bad name: `Name is required`, `Name must be text`, `Name must be 100 characters or fewer`
  7. 404 `User not found`
  8. 400 `Invalid Idempotency-Key`, 409 `IDEMPOTENCY_IN_PROGRESS`, 422 `IDEMPOTENCY_KEY_REUSED`
  9. **404 `Group not found`**: missing group **or not a member** (Phase 4; also `solo-transactions`)
  10. 403 `Only admins can add guest members`
  11. 400 `Cannot add members to an archived group` (also when an archive commits during the add)
- **201:** `{ members: Array<GroupMemberRow & { user: { id, name, email, upiId: null, isPlaceholder: true } }>, addedCount }`, in the order the names were sent.
- **Side effects:**
  - One transaction (10 s wait, 20 s timeout) creates the guest Users, the GroupMembers, and an Activity `MEMBER_ADDED` with `{placeholderNames}`.
  - Then `invalidateGroupCaches`, then `MEMBER_ADDED` on `group:<gid>`.

**`PATCH /api/groups/:groupId/members/:memberId`** (`members/[memberId]/route.ts`)
- **Body:** `{ role: "ADMIN" | "MEMBER" }`. Exact, case-sensitive.
- **Check order:**
  1. 401
  2. 400 `Invalid request body`
  3. 400 `Invalid role`
  4. 404 `User not found`
  5. 403 `Only admins can change member roles`
  6. 404 `Member not found`
  7. 400 `Guests can't be made admins` (`role: "ADMIN"` on a guest, even one that is already ADMIN; Phase 3, Q9)
  8. If the role is unchanged: **200 with the existing membership plus `user: { id, name, isPlaceholder }`** (no email), and no event.
  9. 400 `The group must have at least one admin.` Only real (non-guest) admins count, and demoting a guest admin is never blocked.
- **200:** `GroupMemberRow` (no `user`).
- **Side effects:**
  - Activity `MEMBER_ROLE_UPDATED` with `{memberId, role}`.
  - Then `invalidateGroupCaches`, then `MEMBER_ROLE_UPDATED` to `user:<memberId>` (with groupId) and to `group:<gid>`.
- **Concurrency (Phase 4):** every guard is re-read under the exclusive group lock, so two admins demoting each other at once can no longer leave the group with no admin. A target removed meanwhile gives 404 `Member not found`.
- Guests that were made ADMIN before Phase 3 keep the role but no longer count as admins; they can still be demoted or removed.

**`DELETE /api/groups/:groupId/members/:memberId`** (`members/[memberId]/route.ts`)
- **Check order:**
  1. 401
  2. 404 `User not found`
  3. 403 `Only admins can remove members`
  4. 404 `Member not found`
  5. 400 `Use the leave action to remove yourself from the group.`
  6. 400 `{ message: "A member can only be removed after all of their balances in this group are settled.", code: "MEMBER_UNSETTLED" }`
  7. 400 `Promote another member to admin before removing this admin.` (unreachable in practice). Guest admins don't count, and removing a guest admin is never blocked by it.
  8. 503 busy
- **The balance check follows `simplifyDebts`** since Phase 4 (§1.11): net balance when on, every pairwise balance when off, over the full ledger. The old "last member" check is gone (it could never trigger).
- A double remove gives 200, then 404 `Member not found`.
- **200:** `{ message: "Member removed successfully" }`.
- **Side effects:**
  - Activity `MEMBER_REMOVED` with `{memberId}`.
  - Then `invalidateGroupCaches(groupId, [memberId])`, which also clears the removed member's `group:<gid>:<memberId>` key and user caches (Phase 3, Q4).
  - Then `MEMBER_REMOVED` to `user:<memberId>` (with groupId) and to `group:<gid>`.
  - A guest's User row is kept.

**`GET /api/groups/:groupId/members/:memberId/balances`** (`members/[memberId]/balances/route.ts`)
- **Check order:**
  1. 401
  2. 404 `User not found`
  3. 403 `You are not a member of this group`
  4. 404 `Member not found in this group`
- **200:** `{ balances: Array<{ userId, name, amount, isFormerMember }> }`.
  - From that member's point of view: `amount > 0` means the counterparty owes the member.
  - Since Phase 4: the full ledger, in the group's own mode (that member's simplified transfers when `simplifyDebts` is on, pairwise when off), 2-dp amounts of at least ₹0.01. Counterparties who left are included with `isFormerMember: true`.
  - `name` is the user's name, else `"Someone"`. It never falls back to the email.
- Not cached.
- Use it to explain why a leave or removal is blocked (settling exactly these rows unblocks it), and for the guest settle-up sheet.

**`POST /api/groups/:groupId/leave`** (`leave/route.ts`)
- No body.
- **Check order:**
  1. 401
  2. 404 `User not found`
  3. **404** `You are not a member of this group` (also a missing group)
  4. 400 `{ message: "You can only leave after all your balances in this group are settled.", code: "MEMBER_UNSETTLED" }`: net balance when `simplifyDebts` is on, every pairwise balance when off, over the full ledger (§1.11)
  5. 400 `You are the last member. Delete the group instead of leaving it.`
  6. 400 `Promote another member to admin before leaving the group.`
  7. 503 busy
- Guests count neither as members nor as admins (Phase 3). A sole real admin whose other members are all guests gets error 5.
- Every guard runs under the exclusive group lock (Phase 4): two concurrent leaves can't both pass the last-member or last-admin check, and a double leave gives 200, then 404.
- **200:** `{ message: "You left the group successfully" }`.
- **Side effects:** Activity `MEMBER_LEFT` (no metadata), then `invalidateGroupCaches(groupId, [you])`, which clears your own keys too (Phase 3, Q4), then `MEMBER_LEFT` to `user:<you>` (with groupId) and to `group:<gid>`.
- On mobile, still remove the group locally.

**`POST /api/groups/:groupId/parse`** (`parse/route.ts`; hardened in Phase 3, Q3)
- **Body:** `{ message: string }`, non-blank, at most **1000** characters after trimming.
- **Check order:**
  1. 401 (checked before the body is read)
  2. 400 `Invalid request body`
  3. 400 `Message is required` (missing, blank or non-string)
  4. 400 `Message is too long (max 1000 characters)`
  5. 429, per-minute limit (see "AI parse rate limits" below)
  6. 429, daily limit
  7. 404 `User not found`
  8. 403 `You are not a member of this group`: also for an unknown group, a removed member and `solo-transactions`
  9. 400 `Could not detect an amount. Please include a number, like 'paid 500 for dinner'.` when the regex fallback finds no positive amount (0 included). Now a `{ message }` body.
  10. 500 `Something went wrong`
- Archived groups still parse.
- **What is sent to Gemini:** only display names (or `"Unnamed member"`) and opaque per-request handles. No userIds and no email parts.
- **200:** `{ suggestion: { amount, description, paidByUserId, splitMode: "equal"|"custom", activeSplitMembers: string[], customSplits: Record<userId, number> } }`. The ids are real userIds of current members.
  - The AI path is tried first. It requires `amount > 0`.
  - `customSplits` is **not** checked to add up to `amount`.
  - `activeSplitMembers` defaults to every member, guests included.
- No writes. The suggestion is a draft: validate it and let the user edit it before `POST /api/expenses`.

**AI parse rate limits** (group parse, `POST /api/personal/parse` and, since Phase 4, the Telegram and WhatsApp bots share both buckets, keyed by user id; `consumeAiParseQuota` in `src/lib/rate-limit.ts`)
- **Per minute:** 20 requests per 60 s (`ai-parse:<uid>`). 429 `{ message: "Too many requests. Please wait a minute and try again.", code: "rate_limited" }` with `Retry-After: 60`.
- **Per day:** 300 requests in a fixed 24 h window that starts at the first counted parse (`ai-parse-day:<uid>`). 429 `{ message: "Daily limit reached. Please try again later.", code: "daily_limit" }` with `Retry-After` set to the seconds left in the window (up to 86400).
- The minute check runs first; only requests that pass it count toward the day.
- Requests rejected with 401 or a body/length 400 are not counted. The 403, the no-amount 400, the 422 and 500s are counted.
- Both limits fail open if Redis is unavailable.
- **Bots:** each AI call from a linked chat counts against the linked user's buckets, so heavy bot use can produce 429 `daily_limit` in the app. Bots also limit every chat to 20 updates per minute (`bot:tg:<chatId>`, `bot:wa:<sha256(phone)>`), checked before any DB, AI or outbound work, and cap input at 1000 characters before the quota is touched.
- Clients: branch on `code`, not on the message or the `Retry-After` size; show a localised notice and never auto-retry. Cap the input at 1000 (group) and 3000 (personal) characters, and clip shared text.

#### D. Expenses

**`POST /api/expenses`** (`src/app/api/expenses/route.ts`). The web uses this route for group **and** individual expenses, and mobile should too.

Common checks:
1. 401
2. 400 `Invalid request body`
3. 400 `Invalid request body` when `groupId` is present but not a string
4. 404 `User not found`
5. 400 `Invalid Idempotency-Key`, 409 `IDEMPOTENCY_IN_PROGRESS`, 422 `IDEMPOTENCY_KEY_REUSED` (§1.10)

The old `Missing required fields` pre-check is gone (Phase 4): a missing amount is `Amount is required`, a missing description `Description is required`.

Field rules (§1.9), checked in this order on both branches:
- `amount`: money rules (`Amount is required`, `Amount must be a valid number`, `Amount must be greater than 0`, `Amount is too large`); stored rounded to paise.
- `description`: cleaned, required, at most 200 characters (`Description is required`, `Description must be text`, `Description must be 200 characters or fewer`); stored cleaned. This now also applies to individual payments, which used to accept `"   "`.
- `paidById`: optional; absent, `null` or `""` means you. Any other non-string, or a blank string: 400 `Payer is required`.
- `category`: optional; unknown values and income categories become `OTHER`; a non-string is 400 `Category is invalid`. If absent it is **inferred from the description** by keyword (`src/lib/expense-categories.ts`).
- `transactionDate`: optional; absent, `null` or `""` means now. Otherwise the §1.9 formats and range (`Transaction date is invalid`, `Transaction date must be between 2000-01-01 and one year from today`).

A Redis failure after the commit no longer fails the request (§1.8). Internal failures give 500 `Something went wrong`; with an `Idempotency-Key`, retry with the same key.

*Group branch* (truthy `groupId`), via `groupExpenseService.create` (`src/lib/group-expense-service.ts`):
- Errors, in order, after the field rules:
  1. **404 `Group not found`**: the group is missing **or you are not a member** (Phase 4; was 403). Also a group deleted while the request waited.
  2. 400 `Payer must be a member of this group` (guests may pay; a former member may not)
  3. Split errors from §1.9, including `All split users must be members of this group` for a former member
  4. 503 busy
- **No `splits`** means an equal split in whole paise across **all current members, guests included**, with the leftover paise on the payer (§1.9).
- **Archived groups are not blocked** (kept by decision, Q9).
- **201:** `ExpenseRow`, with no payer or splits.
- **Side effects:**
  - One transaction under the shared group lock writes the Expense, its splits, and an Activity `EXPENSE_ADDED` with `{amount, description, category, splitUserIds, paidById}`. Activity text uses `"Someone"` when the actor has no name.
  - Then `invalidateGroupCaches`, then `EXPENSE_ADDED` on `group:<gid>`.

*Individual branch* (`groupId` null, `""` or omitted). Participant checks are in `src/lib/solo-participants.ts`.
- `paidById` defaults to you.
- Errors, in order, after the field rules:
  1. Split errors from §1.9, without the membership rule; `Splits are required for individual payments` when absent or empty
  2. **403 `You must be part of an individual payment you create or edit`** (you must be the payer or a split user)
  3. 400 `An individual payment needs someone other than the payer` (Phase 4: a payment whose only participant is the payer)
  4. 400 `One or more participants no longer exist`
  5. 400 `You can only include guests you created` (also excludes group guests)
- Any registered user may be included; no friendship is required.
- Leftover paise from reconciling the splits go to the largest share, the payer winning a tie (§1.9).
- **201:** `ExpenseRow` with `groupId: null`.
- **Side effects:**
  - One transaction writes the Expense, its splits, and an Activity `EXPENSE_ADDED` (`groupId: null`) with `{amount, description, category, splitUserIds, paidById, participantIds}`. `participantIds` is only for the server's feed filter and is stripped from responses (§2.2G).
  - Then, for you, the payer and every split user (Phase 4, Q11: the payer is included even when they are neither you nor in `splits`): `invalidateUserCaches(id)`, then `EXPENSE_ADDED` on `user:<id>`.

What the web sends for an individual payment (`src/components/ui/SoloExpenseModal.tsx`):
- `{ amount, description, category, groupId: null, transactionDate: "YYYY-MM-DD", splits: [{ userId: counterpartyId, amount }] }`, with an `Idempotency-Key`.
- That means "they owe me the full amount". For a 50/50 split, put both people in `splits`.

**`PUT /api/expenses/:expenseId`** (`expenses/[expenseId]/route.ts`)
- **Body:** `{ amount, description, paidById?, splits?, category?, transactionDate? }`. Any `groupId` sent is ignored: an expense cannot move between groups. No idempotency key.
- **Check order** (Phase 3: authorization comes before the body is read, so an unauthorized caller with a malformed body gets 403 or 404, not 400):
  1. 401
  2. 404 `Expense not found` (checked before membership)
  3. 401 `Unauthorized` (no user row)
  4. **Group expense:** 403 `Forbidden` if you are not a member, then **403 `{ code: "EXPENSE_NOT_YOURS" }`** unless you may change it (Phase 7, Q33): the person who added it (`Expense.createdById`). Rows from before that was tracked, rows whose adder's account was deleted, and rows whose adder has left the group fall back to the payer; when the payer is a guest or has left, any group admin.
  5. **Individual expense:** 403 `Forbidden` if you are not the *stored* payer or a *stored* split user.
  6. **Individual expense: 403 `{ code: "EXPENSE_NOT_YOURS" }`** for any participant other than the person who added it (Phase 7, Q33). Rows from before that was tracked count as added by the acting payer (the payer, or the owner of a guest payer). The adder sees every split in the detail, so a full-replace edit keeps the others' shares.
  7. 400 `Invalid request body`
  8. Field rules (§1.9): `amount`, then `paidById` (`Payer is required`), then `category` (`Category is invalid`)
  9. **Group expense:** split errors from §1.9 (shape, duplicates, amounts, sum), then, under the group lock:
     - 404 `Expense not found` (deleted meanwhile, or its group was deleted), 403 `Forbidden` (you left meanwhile)
     - `description` and `transactionDate` rules; an unchanged legacy value passes (§1.9)
     - **409 `EXPENSE_HAS_FORMER_MEMBER`** when the stored payer or splits, or the new payer or splits, name a former member (Phase 4, §1.11)
     - 400 `Payer must be a member of this group` (the payer is `paidById`, else the stored payer)
     - 400 `All split users must be members of this group`
  10. **Individual expense:** the *new* payer and splits run through the create checks (403 or 400), then, under the expense row lock: 404, 403, and the `description` / `transactionDate` rules.
  11. 503 busy
- **Group expense with no splits:** an equal split across current members, leftover paise on the payer.
- **`category` omitted keeps the stored one** (Phase 4; it used to be re-inferred). A blank `transactionDate` keeps the stored date.
- **200:** `ExpenseRow`.
- **Side effects:**
  - One transaction: lock and re-read the expense, update it, delete and recreate its splits, write an Activity **`EXPENSE_EDITED`**. Metadata: group `{description, amount, category}`; individual `{description, amount, category, paidById, splitUserIds, participantIds}` with the new payer and splits (`participantIds`, old and new participants, is stripped from responses).
  - Group expense: `invalidateGroupCaches`, then **`EXPENSE_UPDATED`** on `group:<gid>`.
  - Individual expense: `invalidateUserCaches`, then `EXPENSE_UPDATED`, for you and the **old and new** payer and split users.
- No row versioning: concurrent edits are serialised by the row lock and the last write wins. A concurrent delete gives 404 `Expense not found` (was 500).

**`DELETE /api/expenses/:expenseId`** (`expenses/[expenseId]/route.ts`)
- **Check order:**
  1. 401
  2. 404 `Expense not found`
  3. 401 `Unauthorized` (no user row)
  4. 403 `Forbidden` (group: not a member; individual: not the stored payer or a split user)
  5. **403 `{ code: "EXPENSE_NOT_YOURS" }`**: the same rule as edit (Phase 7, Q33), for group expenses and individual payments.
  6. **Group expense: 409 `EXPENSE_HAS_FORMER_MEMBER`** when its payer or splits name a former member
  7. 404 `Expense not found` when a concurrent delete won
  8. 503 busy, 500 `Something went wrong`
- **200:** `{ message: "Expense deleted successfully" }`.
- **Side effects:**
  - One transaction locks and re-reads the expense, deletes it (splits cascade), and only then writes the Activity `EXPENSE_DELETED`. Two concurrent deletes give one 200, one 404, and exactly one activity row.
  - Metadata: group `{description, amount}`; individual `{description, amount, paidById, splitUserIds, participantIds}` (`participantIds` is stripped from responses).
  - Group expense: `invalidateGroupCaches`, then `EXPENSE_DELETED` on `group:<gid>`.
  - Individual expense: `invalidateUserCaches`, then `EXPENSE_DELETED`, for you, the stored payer and split users.
- Any member can delete any group expense among current members. There is no `GET /api/expenses/:id`.
- **Not fixed:** an individual payment paid by a guest whose owner is not recorded (legacy data) can't be edited or deleted by anyone: 403 (Q30).

**`GET /api/groups/:groupId/expenses`** (`group-expense-service.ts`)
- **200:** `GroupExpenseListItem[]`: Expense fields, `payer: {id, name, isPlaceholder}`, and `splits[]` with `user: {id, name, isPlaceholder}`. No emails (Phase 3).
- Sorted by **`createdAt`** desc. Not cached; no pagination.
- **Errors:** 401, 404, 403, 500.

**`POST /api/groups/:groupId/expenses`** (legacy). Since Phase 4 (Q5) it is the twin of the group branch above: same service, field rules, lock, idempotency key, cache clear and `EXPENSE_ADDED` event, and it keeps `transactionDate`. Any `groupId` in the body is ignored. Errors: 401, 400 `Invalid request body`, 404 `User not found`, the idempotency errors, then the group-branch errors. Prefer `POST /api/expenses`.

#### E. Settlements and solo guests

**`POST /api/settlements`** (`src/app/api/settlements/route.ts`)
- **Body:** `{ amount: number; payerId: string; receiverId: string; groupId?: string | null }`.
- **Idempotency key** supported (§1.10). Recording the same payment twice is the classic double-tap: always send one.
- **Common checks:**
  1. 401
  2. 400 `Invalid request body`
  3. 400 `Invalid request body` (`groupId` present but not a string)
  4. 404 `User not found`
  5. 400 `Invalid Idempotency-Key`, 409 `IDEMPOTENCY_IN_PROGRESS`, 422 `IDEMPOTENCY_KEY_REUSED`
  6. `amount`: money rules (§1.9), stored rounded to paise
  7. 400 `Payer and receiver are required` (`payerId` or `receiverId` missing, blank or not a string)
  8. 400 `Payer and receiver must be different users`
- The old `Missing required fields` pre-check is gone (Phase 4).
- A `payerId` equal to your id (token id or DB id) is mapped to your DB id. `receiverId` is never rewritten.
- A Redis failure after the commit no longer fails the request (§1.8).

*Group branch* (truthy `groupId`), via `src/lib/group-settlement-service.ts`:
- Errors, after the common checks:
  1. **404 `Group not found`**: the group is missing **or you are not a current member** (Phase 4; was 403). A former member recording a payment gets this too.
  2. 400 `One person in this payment must be a current member of this group` (both payer and receiver have left)
  3. 400 `Payer and receiver must both be members of this group` (one side never appears in this group)
  4. 400 `FORMER_MEMBER_SETTLEMENT_DIRECTION` / `FORMER_MEMBER_SETTLEMENT_TOO_LARGE` (below)
  5. 503 busy
- **Only the payer or the receiver may record it** (Phase 7, Q29): 403 `{ message: "Only the payer or the receiver can record this payment", code: "SETTLEMENT_NOT_PARTY" }`, checked right after the membership check. A guest can't sign in, so with a guest on one side the other side **or a group admin** records it, and between two guests an admin. A former member can't record (they aren't a member), so a payment with someone who left is recorded by the current member on the other side. Between two current members there is no check against the outstanding debt (overpaying flips the direction), and archived groups are not blocked.
- The new row stores `createdById` (you); it is not returned.
- **Settling with a former member (Phase 4).** Exactly one side may be someone who left the group (a removed guest included), as long as they appear in its ledger. The payment may only clear part or all of the balance the group shows for them, compared in whole paise:
  - `simplifyDebts` on: it must move the former member's net balance toward zero and be no larger than it;
  - `simplifyDebts` off: it must be no larger than what the payer owes the receiver pairwise.
  - Wrong direction: 400 `{ message: "This payment goes the wrong way for the balance with someone who left the group", code: "FORMER_MEMBER_SETTLEMENT_DIRECTION" }`.
  - Over the cap, or any amount against a zero balance: 400 `{ message: "This payment is more than the balance with someone who left the group", code: "FORMER_MEMBER_SETTLEMENT_TOO_LARGE" }`.
  - These payments run under the exclusive group lock, so parallel payments can't both pass the cap (one 201, the rest 400).
  - Prefill the amount from the `debts` / `groupDebts` / member-balances row marked `isFormerMember`.
- **201:** `GroupSettlement`, with `payer` and `receiver` as `{id, name, isPlaceholder}` (no email since Phase 3).
- **Side effects:**
  - Activity `SETTLEMENT_ADDED`. Message: `... recorded a payment of Rs <amount> from X to Y` (`"Someone"` for a missing name). Metadata `{amount, payerId, receiverId}`.
  - Then `invalidateGroupCaches` (plus the payer's and receiver's own caches, since a former member has no member row), then `SETTLEMENT_ADDED` on `group:<gid>`.

*Individual branch*, via `validateSoloSettlement` in `solo-participants.ts`:
- Errors, after the common checks:
  - **403** `You must be part of an individual payment you create or edit` (you must be the payer or the receiver)
  - 400 `One or more participants no longer exist`
  - 400 `You can only include guests you created`
- **201:** `SoloSettlement`, with `payer` and `receiver` as `{id, name}` only; **no email**.
- **Side effects:**
  - Activity `SETTLEMENT_ADDED`. Message: `<payer.name> paid ₹<amount> to <receiver.name>`, with `"Someone"` for a missing name.
  - Then `invalidateUserCaches`, then `SETTLEMENT_ADDED`, for both people.

**`DELETE /api/settlements/:settlementId`** (Phase 7, Q31; `src/app/api/settlements/[settlementId]/route.ts`, `src/lib/settlement-undo-service.ts`). Undoes a payment; there is still no edit.
- **Who may:** whoever recorded it (`Settlement.createdById`), its payer, its receiver, or, with a guest on one side, a group admin (anyone who could record it now). Rows from before `createdById` existed: the payer, the receiver, or an admin for a guest's side.
- **Check order:**
  1. 401
  2. 404 `User not found`
  3. 404 `Payment not found`: no such payment, a group payment when you are not a current member, or an individual payment you are not a side of (so ids can't be probed)
  4. 403 `{ message: "Only the person who recorded this payment, its payer or its receiver can undo it", code: "SETTLEMENT_UNDO_FORBIDDEN" }`
  5. 503 busy, 500 `Something went wrong`
- **One side has left the group:** allowed. Balances are recomputed from the ledger, so the balance reopens on the "(left)" row and can be settled again (capped as usual). A past exit isn't affected.
- **200:** `{ message: "Payment deleted" }`. A retried undo whose first attempt landed gets 404 `Payment not found`: treat that as done.
- **Side effects:** one transaction (group row `FOR SHARE`, then the payment row `FOR UPDATE`) deletes it and writes Activity `SETTLEMENT_DELETED` with `{amount, payerId, receiverId}`; two concurrent undos give one 200 and one 404 with exactly one activity row. Then group: `invalidateGroupCaches` (plus both sides' own caches) and `SETTLEMENT_DELETED` on `group:<gid>`; individual: `invalidateUserCaches` and `SETTLEMENT_DELETED` on `user:<id>` for you and both sides.

**`GET /api/groups/:groupId/settlements`**
- **200:** `GroupSettlement[]`, sorted by `createdAt` desc. Not cached.
- **Errors:** 401, 404, 403, 500.

**`POST /api/groups/:groupId/settlements`** (legacy). Since Phase 4 (Q5) it is the twin of the group branch above: same service, checks, former-member rules, lock, idempotency key, cache clear and `SETTLEMENT_ADDED` event. Body `{ amount, payerId, receiverId }`; errors 401, 400 `Invalid request body`, 404 `User not found`, the idempotency errors, then the group-branch errors. The web's guest settle-up still uses it; mobile should use `POST /api/settlements` with `groupId`.

**`GET /api/solo/guests`**
- **200:** `{ guests: Array<{ id, name }> }`: your solo guests, oldest first. There is no `isPlaceholder` field; they are all guests.
- **Errors:** 401, 404, 500.

**`POST /api/solo/guests`**
- **Body:** `{ name }`, cleaned as in §1.9, at most **100** characters (was 60 UTF-16 units).
- **Idempotency key** supported (§1.10).
- **Errors:**
  - 401
  - 400 `Invalid request body` (malformed or non-object JSON)
  - 400 `Name is required` (missing, `null` or blank; was `A name is required`), `Name must be text`, `Name must be 100 characters or fewer`
  - 404
  - 400 `Invalid Idempotency-Key`, 409 `IDEMPOTENCY_IN_PROGRESS`, 422 `IDEMPOTENCY_KEY_REUSED`
- **201:** `{ guest: { id, name } }`.
- No de-duplication, no cap on the number of guests (Q28), no Activity, no event, no cache clear. There is no rename or delete endpoint.

#### F. Personal finance

These routes publish no realtime events. Since Phase 3, domain errors keep their 400/404 message, internal failures give 500 `Something went wrong`, and a malformed, empty or non-object body gives 400 `Invalid request body`. Field rules are in §1.9.

**Row shapes in personal lists**
- `PersonalTransaction` (an own row): `{ id, description, category, type, amount, transactionDate, createdAt, updatedAt, ownerId }`.
- `DerivedGroupTransaction`: **read-only**, built from your share of a group expense (`personal-transaction-service.ts`). Fields: `{ id: "group-split:<ExpenseSplit.id>", description, category, type: "EXPENSE", amount (your share), transactionDate, source: "group", groupId, groupName, editable: false }`.
  - Derived rows include archived groups and groups you have left. They never include individual payments.
  - They have no expense id; link to the group with `groupId`.
  - PUT or DELETE on a `group-split:` id returns 404.

**`GET /api/personal/transactions`**
- **Query:**
  - `month`, `year`: when present and non-empty, `month` must be 1-12 and `year` 2000 to the current UTC year + 1, else 400 `Invalid month or year`. An empty or missing value means no filter. The month filter applies only when **both** are given.
  - `type`: `"INCOME"` or `"EXPENSE"`, exact case (the list filter is still case-sensitive; anything else means no filter).
  - `includeGroup`: only `false` turns it off. Derived rows are never included when `type=INCOME`.
- **200:** own rows sorted by `transactionDate` desc, then `createdAt` desc. Once derived rows are merged in, the list is re-sorted by `transactionDate` only.
- **No pagination.** Leaving out `month`/`year` returns your entire history.
- Not cached. **Errors:** 401, 404, 400 `Invalid month or year`, 500.

**`POST /api/personal/transactions`**
- **Body:** `{ amount, description, category?, type?, transactionDate? }`.
- **Idempotency key** supported (§1.10).
- **Errors:**
  1. 401
  2. 400 `Invalid request body`
  3. 404
  4. 400 `Invalid Idempotency-Key`, 409 `IDEMPOTENCY_IN_PROGRESS`, 422 `IDEMPOTENCY_KEY_REUSED`
  5. Field rules, in this order: `amount`, `description` (at most 200), `type` (`Transaction type is invalid`), `category` (`Category is invalid`), `transactionDate`
- **Field rules:**
  - `type`: `INCOME` or `EXPENSE`, any case; omitted means `EXPENSE`. Since Phase 4 any other value is a 400 instead of silently becoming `EXPENSE`.
  - `category` is normalised against the list for that type; unknown or wrong-type values become `OTHER`/`OTHER_INCOME`. If omitted or blank it is inferred from the description; a non-string is a 400.
- **201:** `PersonalTransaction`.
- **Side effects:** `invalidatePersonalCaches`: bumps `personal:gen:<uid>` (which retires every summary and insights entry of yours) and clears `analytics:overview:<uid>`.

**`PUT /api/personal/transactions/:transactionId`**
- **Body:** the same fields as POST. **This is not a partial update**: `amount` and `description` are always required. No idempotency key.
- Omitted `type`, `category` or `transactionDate` keep the stored value (Phase 4: an omitted category is no longer re-inferred). Changing `type` without a category re-infers the category for the new type. An unchanged legacy description or date passes (§1.9).
- **Check order:**
  1. 401
  2. 400 `Invalid request body`
  3. 404 `User not found`
  4. 404 `Transaction not found` (also when the row belongs to someone else, or the id is `group-split:`)
  5. field rules, as for POST (an invalid `type` is now a 400)
  6. 404 `Transaction not found` if the row is deleted mid-update
- **200:** `PersonalTransaction`. Clears the same caches as POST. The last write wins.

**`DELETE /api/personal/transactions/:transactionId`**
- **200:** `{ message: "Transaction deleted successfully" }`.
- **Errors:** 401; 404 `User not found`; 404 `Transaction not found` (also another user's id); 500. Two racing deletes give 200 for one and 404 for the other.
- **Always clears the caches** since Phase 4 (Q13). `?transactionDate=` is still accepted and ignored.

**`POST /api/personal/transactions/batch`**
- **Body:** `{ expenses: PersonalTransactionInput[] }`, **1 to 100** items. Each item follows the POST rules.
- **Idempotency key** supported (§1.10); the replay is the same `{ transactions }` body.
- **Errors:**
  1. 401 (checked first, even when the body is malformed)
  2. 400 `Invalid request body`
  3. 400 `Transactions must be a list`, `Transactions must not be empty`, `Transactions can have at most 100 items` (Phase 4; replaces `expenses array required`)
  4. 400 `Invalid request body` when any element is `null`, an array or a primitive
  5. 404
  6. 400 `Invalid Idempotency-Key`, 409 `IDEMPOTENCY_IN_PROGRESS`, 422 `IDEMPOTENCY_KEY_REUSED`
  7. 400 with the **first** failing item's message, unprefixed
- **201:** `{ transactions: PersonalTransaction[] }`, in the order sent.
- **All or nothing (Phase 4, Q13):** every item is validated before any write, and the writes run in one transaction, so a 400 or a 500 saves nothing. Retry a failed batch with the same `Idempotency-Key`.
- Clears the caches once per request.

**`GET /api/personal/summary?month&year[&includeGroup=false]`**
- `month` and `year` **each default on their own** to the server's current UTC month or year when absent. When present they are validated as for the transaction list (400 `Invalid month or year`; `month=0` is now a 400).
- **Errors:** 401, 404, 400 `Invalid month or year`, 500.
- **200:** `PersonalSummary`:
  - `totals.income` and `totals.expense`, each `{ lifetimeAmount, lifetimeCount, monthlyAmount, monthlyCount }`. The expense side includes group split shares when `includeGroup` is on.
  - `totals.net`: `{ lifetimeAmount, monthlyAmount }`.
  - `totals.savingsRate`: a **fraction**, which can be negative; 0 when there is no monthly income.
  - `totals.month`, `totals.year`.
  - `expenseByCategory` and `incomeByCategory`: `[{ category, amount, count, label }]` for the month only, sorted by amount desc. `label` is English. `incomeByCategory` is not merged, so legacy mixed-case rows can produce duplicate categories.
  - `monthlySummary`: always 6 entries, **oldest first**, ending at the target month: `[{ month: "YYYY-MM", income, expense, net }]`.
  - `recentTransactions`: the 8 most recent of **all time** (not filtered by month), own and derived rows merged.
- Sums are not rounded (new rows are already whole paise; legacy rows may not be).
- **Cache:** `personal:summary:<uid>:<gen>:<year>:<month>:<g1|g0>`, 120 s, keyed by the resolved month (no parameters shares the current month's entry). Retired by any personal write and any group write you are part of. If the generation counter can't be read, the summary is computed without the cache.

**`GET /api/personal/insights?month&year`**
- There is no `includeGroup` parameter; group shares are **always** included.
- **200:** `{ summary: string, insights: Array<{ text, tone: "positive"|"neutral"|"watch" }>, empty: boolean }`, with at most 4 insights in English.
  - `empty: true` means nothing was recorded that month, and no AI call was made.
  - `empty: false` with `insights: []` means the AI failed. The route still returns 200, doesn't cache the result, and a retry tries again.
- **Cache:** `personal:insights:<uid>:<gen>:<year>:<month>`, 3 h, only when there are insights. Since Phase 4 (Q13) personal writes **and group mutations** retire it through the generation counter.
- Slow, because it waits on Gemini.
- **Errors:** 401; 404; 400 `Invalid month or year`; **429 `Too many requests. Please try again later.`** (30 AI-calling requests per user per hour, bucket `ai-insights:<uid>`, separate from parse; cache hits and empty months don't count; no `Retry-After`; fails open); 500. Hide the card on 400 or 429.

**`POST /api/personal/parse`** (saves nothing)
- **Body:** `{ text: string }`, non-blank, at most **3000** characters after trimming.
- **Errors:**
  1. 401 (checked before the body is read)
  2. 400 `Invalid request body`
  3. 400 `Text is required` (missing, blank or non-string)
  4. 400 `Text is too long (max 3000 characters)`
  5. 429, per-minute or daily limit, shared with group parse and the bots (see "AI parse rate limits" in §2.2C)
  6. **422 `Nothing detected. Try speaking more clearly.`**
  7. 500 `Something went wrong` (an AI failure)
- **200:** `{ expenses: Array<{ description, amount, category (normalised), type, transactionDate: "YYYY-MM-DD", dateReplaced?: true }> }`. Since Phase 4 the items are already shaped for `/batch`:
  - `amount` is rounded to paise and > 0; `description` is trimmed and cut to 200 code points (it may be `""`).
  - `transactionDate` is a valid, in-range `YYYY-MM-DD`. "today" and "yesterday" are **IST** dates (Asia/Kolkata). A missing date is today; an invalid or out-of-range one is replaced by today with `dateReplaced: true`, so show a note on that row.
- Next step: let the user review and edit the items, then send them to `/batch`.

#### G. Analytics and activity

**`GET /api/analytics/overview[?month&year]`**
- **Query (Phase 8, Q15):** optional `month` (1-12) and `year`, validated like the personal summary (400 `Invalid month or year`, checked after 401/404). Each defaults on its own to the server's current month or year, so a request without them (the web) is unchanged. The app always sends its local month and year.
- **200:** `AnalyticsOverview`.
  - `personal`: `{ thisMonthAmount, thisMonthCount, lifetimeAmount, lifetimeCount, incomeMonthly, netMonthly, savingsRate, topCategories (at most 3, with label), recentTransactions (at most 5 own rows) }`.
    - Computed for the requested month (default: the server's current month) **without group split shares**. `/api/personal/summary` includes them by default, so the two "spent this month" numbers differ for anyone in a group.
  - `groups`: `{ totalPaid, totalOwed, netBalance, expenseCount, topGroups (at most 3), recentExpenses (at most 5), recentActivity (at most 5) }`.
- **Cache:** `analytics:overview:<uid>`, 180 s, **only for the server's current month**. Any other month is computed uncached, so the one key every invalidation deletes still covers what is cached. **Errors:** 401, 404, 400 `Invalid month or year`, 500.

**`GET /api/analytics/groups`** (`src/lib/group-analytics-service.ts`)
- **200:** `GroupAnalytics`:
  - `totals`:
    - `totalPaid`: sum of group expenses you paid, archived and left groups included;
    - `totalOwed`: sum of your group split shares;
    - `netBalance = totalPaid - totalOwed`. **This ignores settlements, so don't label it a balance.**
    - `expenseCount`: number of group expenses you paid.
  - `categoryBreakdown`: `[{ category, label, amount, count }]` for expenses **you paid**, sorted desc. Not merged, so duplicates are possible.
  - `topGroups`: at most 5, `[{ groupId, groupName ("Unknown" fallback), totalPaid, expenseCount }]`.
  - `recentExpenses`: 8 group expenses where you are the payer or in the splits, sorted by `createdAt` desc. Each is `{ id, description, amount (full amount), category (raw), createdAt, paidById, group: {id, name}, payer: {id, name} }`.
  - `recentActivity`: those 8 expenses plus your 8 latest group settlements, merged and sorted by `createdAt` desc. Each is `{ type: "EXPENSE", ... }` or `{ type: "SETTLEMENT", id, amount, createdAt, group, payer: {id, name}, receiver: {id, name} }` (no email since Phase 3).
  - Every `payer.name` and `receiver.name` here is a string: a missing or blank name is `"Someone"`.
- Individual payments are not counted anywhere here.
- **Cache:** 180 s.

**`GET /api/activities`** (`src/app/api/activities/route.ts`)
- **200:** up to 30 rows, newest first, de-duplicated: `{ id, type, message, metadata, createdAt, userId (the actor) | null, groupId|null, user: { name }, group: { name } | null }`. **No email** (Phase 3).
- **Solo trimming (Phase 3, extended in Phase 4), per viewer, before caching:**
  - Applies to every individual-payment row that carries participant metadata: `EXPENSE_ADDED`, and since Phase 4 new `EXPENSE_EDITED` and `EXPENSE_DELETED` rows.
  - Where you aren't the acting payer (`metadata.paidById` is neither you nor a guest you created), `metadata.splitUserIds` is cut to `[you]` (or `[]` when the row doesn't list you, e.g. after an edit removed you). The acting payer gets the full list and the actor's name.
  - On such a row, if the actor is neither you nor the payer, the actor is anonymised: `userId: null`, `user: { name: null }`, and `message` reads `Someone added "<description>"` (or `Someone updated` / `Someone deleted`).
  - `metadata.participantIds` is **never** returned to anyone: it exists only for the server-side filter below.
- **Sources:**
  - The 30 latest activities from groups you are in **now**. Archived groups are included; groups you left are not.
  - **The 30 latest individual-payment (`groupId = null`) activities that involve you**, filtered in the database (Phase 4, Q12): you are the actor, or you appear in `metadata.splitUserIds` or `participantIds`, or as `paidById`, `payerId` or `receiverId`. Other users' traffic no longer pushes your history out.
  - Legacy individual `EXPENSE_EDITED` and `EXPENSE_DELETED` rows (written before Phase 4) have no participant metadata, so only their actor sees them.
  - The two sources are merged and cut to 30.
- **`type` values and their `metadata`:**

  | type | metadata |
  |---|---|
  | `EXPENSE_ADDED` | `{ amount, description, category, splitUserIds, paidById }`. Legacy rows: `{ amount, description }` only. Individual rows you didn't pay: `splitUserIds` is `[you]` (see above). |
  | `EXPENSE_EDITED` | Group: `{ description, amount, category }`. Individual (Phase 4): also `paidById` and `splitUserIds` (the new values, trimmed as above). Legacy rows: no `category`. |
  | `EXPENSE_DELETED` | Group: `{ description, amount }`. Individual (Phase 4): also `paidById` and `splitUserIds`, trimmed as above. |
  | `SETTLEMENT_ADDED` | `{ amount, payerId, receiverId }` |
  | `SETTLEMENT_DELETED` | `{ amount, payerId, receiverId }` (Phase 7 undo; message "… undid a payment of …") |
  | `MEMBER_ADDED` | Every row gets `addedCount`. New rows: `{ addedUserIds, addedUserNames, addedCount }` (names may be null) or `{ placeholderNames, addedCount }`. Legacy email rows (`addedUserEmails`, `addedUserEmail`) are served as `{ addedCount }`: the emails are stripped on read. Legacy guest rows: `{ placeholderName, placeholderId, addedCount }`. |
  | `MEMBER_REMOVED` | `{ memberId }` (a userId) |
  | `MEMBER_ROLE_UPDATED` | `{ memberId, role }` |
  | `MEMBER_LEFT` | `null` |
  | `GROUP_RENAMED` | `{ oldName, newName }` |
  | `GROUP_ARCHIVED` | `null` |
  | `GROUP_UNARCHIVED` | `null` (Phase 4; older un-archives wrote no row) |
  | `GROUP_SIMPLIFICATION_UPDATED` | `{ simplifyDebts }` |

  There is no `GROUP_CREATED` type, and no row for a group delete (a deleted group's activities are deleted with it).
- `message` is pre-built **English** text. New rows use the display name, or `"Someone"` when a name is missing. On read, email-like text in legacy rows is replaced with `"Someone"`, except between the first and last double quote (descriptions and group names are returned verbatim, even if they look like an email). Currency in it is inconsistent: `Rs` from groups, `₹` from individual payments. To localise, build text from `type` and `metadata`, and fall back to `message`.
- **Cache:** `activities:<uid>`, 60 s.

#### H. Bot linking (Phase 3)

**`POST /api/telegram/link`** (`src/app/api/telegram/link/route.ts`, `linkTelegramChat` in `src/lib/telegram-bot.ts`)
- **Auth:** web cookie or mobile bearer (`getAuthSession`); identity is `session.user.id`.
- **Body:** `{ token: string }`, the `?token=` value from the bot's link, matching `^[A-Za-z0-9_-]{1,128}$`.
- **200:** `{ linked: true }`.
- **Errors:**
  1. 401 `Unauthorized` (checked before the body; an invalid bearer is also 401, and the token is not consumed)
  2. 400 `Invalid request body`
  3. 400 `A valid link token is required` (missing, non-string, empty or bad format)
  4. 503 `Linking is unavailable right now. Please try again in a few minutes.` (Redis unavailable)
  5. 410 `This link has expired or was already used. Send /start to the bot to get a new one.` (unknown, expired, already used, or an unreadable stored value)
  6. 401 `Unauthorized` (your user row is missing)
  7. 409 `This Telegram account is already linked to another SplitKaro account.`
  8. 500 `Something went wrong`
- **Single use:** the token is consumed atomically (`GET` + `DEL` in one `MULTI`) by any authenticated, well-formed request that reaches that step, including one later refused with 409.
- Relinking the chat that is already yours returns 200. On success the bot messages the chat, and also messages the previously linked chat if it was replaced.
- The `/link-telegram?token=` page only shows a confirmation; it never links or consumes the token.

**`POST /api/whatsapp/link`** (`src/app/api/whatsapp/link/route.ts`, `linkWhatsAppPhone` in `src/lib/whatsapp-bot.ts`)
- The same contract. The 409 message is `This WhatsApp number is already linked to another SplitKaro account.`, and the field set is `User.whatsappPhone`.

---

## 3. Realtime

### 3.1 Stream: `GET /api/events` (`src/app/api/events/route.ts`, `src/lib/realtime.ts`)

**Request and responses**
- **Auth:** the bearer header (the web uses its cookie); a query-string token is not supported.
- **Responses:**
  - 200: `Content-Type: text/event-stream`, `Cache-Control: no-cache, no-transform`. This includes the "reconnect later" answer below.
  - 401 `{"message":"Unauthorized"}`: no, invalid or expired token, and since Phase 4 also a token whose `sid` session was revoked or has expired.
  - 404 `{"message":"User not found"}`.
  - Since Phase 4 there is no 500 and no hang: when Redis or the database is unavailable (Redis connect or SUBSCRIBE over its bound, a failed DB read, a full pool), the server answers **200 with only a "reconnect later" frame and closes** (below).

**Wire format**
- Each message is `event: <name>\ndata: <one-line JSON>\n\n`.
- There are no `id:` lines. Since Phase 4 the stream sends `retry:` lines and one comment:
  - The `connected` frame is preceded by `retry: 3000\n`.
  - **"Reconnect later" frame:** `retry: 15000\n: realtime unavailable\n\n`, then the stream closes. No `event:`, so a named-event listener never sees it. Wait about 15 s, then reconnect. It is sent at connect when Redis or the DB is unavailable, and mid-stream when a re-validation or membership re-read fails.
- Four event names exist; **nothing is ever sent on the default `message` event**:
  - `connected`: `{"ok":true}`. Sent once, **after** SUBSCRIBE finishes and memberships are re-read (below). Treat this, not the HTTP 200, as "subscribed".
  - `update`: a `RealtimeUpdatePayload`.
  - `ping`: `{"timestamp": ISO}` every 15 s. The first one arrives about 15 s after connecting.
  - `reauth` (Phase 4): `{"reason": "expired" | "revoked" | "gone"}`, then the stream closes. See Lifecycle.

**Channels**
- The stream subscribes to `user:<you>` plus `group:<id>` for every group you belong to when it connects.
- **Connect window (Phase 3):** after the SUBSCRIBE, the server re-reads your memberships once and reconciles, so a join, leave or removal during connect is not missed. `update` frames that arrive before `connected` are held and sent right after it, minus any for a group you are no longer in. If the re-read fails, the stream sends the "reconnect later" frame and closes without `connected`.
- **It follows membership changes on your user channel (Phase 3):**
  - `MEMBER_LEFT`, `MEMBER_REMOVED` or, since Phase 4, `GROUP_DELETED` with `groupId` on `user:<you>`: the stream unsubscribes from that group and drops any later `group:<gid>` frames.
  - `GROUP_DELETED` on `group:<gid>` is forwarded, and the stream then unsubscribes from that channel.
  - `MEMBER_ADDED` with `groupId` on `user:<you>`: the stream subscribes to the new group, with no reconnect.
  - `GROUP_CREATED` with `groupId` on `user:<you>` (Phase 9): the stream subscribes to the group you just created, like `MEMBER_ADDED`. Before Phase 9 a new group stayed silent until the next re-validation tick.
- Malformed pub/sub messages are dropped.

**Lifecycle**
- No replay: events published while you are disconnected are lost.
- **Shared Redis connection lost (Phase 11):** every stream on that server instance ends at once, because events published meanwhile are lost. A stream that already had `connected` just closes; one still connecting gets the "reconnect later" frame. Reconnect as after any close.
- **Re-validation (Phase 4):** about every 60 s (±15% jitter), and also at the credential's own expiry if that comes first, the stream checks that:
  - the access token (or web cookie) has not expired: else `reauth` with `expired`;
  - your user row still exists and is not a guest: else `gone`;
  - for a bearer token with `sid`, its `MobileSession` still exists and is unexpired: else `revoked` (logout and "sign out of all devices" both end it). Tokens minted before Phase 4 have no `sid` and only get the expiry check.
  - Each tick also re-runs the membership reconcile, which repairs a lost `MEMBER_ADDED` / `MEMBER_REMOVED` publish and picks up groups you created.
  - A DB error during a tick is not an auth verdict: the stream sends the "reconnect later" frame and closes.
- Because access tokens last 15 minutes, a bearer stream ends with `reauth: expired` at most 15 minutes after it opened, unless the app reconnects with a fresh token first.
- No `maxDuration` is exported, so expect the platform to end the stream periodically.

**Cost**
- Each connect runs 4 or 5 Prisma reads (your user, the re-validation: user row plus `MobileSession` for a token with `sid`, memberships, and the membership re-read). Each tick runs 2 or 3 more.
- **One Redis subscriber connection per server instance (Phase 11), shared by every open stream** (before Phase 11, one per stream; the free Redis plan allows 30 connections).
  - Channels are ref-counted: SUBSCRIBE when the first stream on the instance needs a channel, UNSUBSCRIBE when the last one leaves it. Each stream only receives the channels it holds.
  - The first stream opens the connection; streams arriving meanwhile wait for that same connect. It closes after 30 s with no streams. On Vercel each instance has its own.
  - A SUBSCRIBE or UNSUBSCRIBE unanswered for 2 s counts as a lost connection (see Lifecycle). After a failed connect, streams answer "reconnect later" for 1 s without trying Redis again.

**React Native client**
- Use an SSE library that can send headers, register named events and expose `retry:` (for example `react-native-sse`), or `expo/fetch` streaming with a small parser: split on `\n\n`, read the `event: ` / `data: ` / `retry: ` lines, and ignore lines starting with `:`.
- **Status handling:**
  - 401: refresh the token, then open a new connection. Headers are fixed per connection.
  - 404: sign out.
  - 5xx, or a response that isn't `text/event-stream`: back off.
  - **`reauth`:** `expired` or `revoked`: refresh the token and reconnect; if the refresh returns 401, sign out. `gone`: sign out.
  - **Stream closed after a "reconnect later" frame** (no `connected`, or a close with no `reauth`): reconnect after the `retry` value (15 s), then continue the usual backoff.
- **Watchdogs:**
  - abort if `connected` hasn't arrived within about 10 s;
  - reconnect if no bytes arrive for about 40 s.
- **Backoff:** exponential with jitter, about 1 s up to 30 s, never below the last `retry:` value received.
- **Proactive reconnect:** after each token refresh, reconnect the stream with the new token, so it doesn't end with `reauth: expired`.
- **When to open and close:**
  - Close the stream when the app is backgrounded and on logout.
  - Reopen it when the app becomes active or the network comes back.
- **After every `connected`:** invalidate every query on screen, because missed events are not replayed.
- **Coalescing:** batch invalidations for about 300-500 ms. Member events and `GROUP_DELETED` arrive twice (user and group channel, see below).

### 3.2 Events

**Payload shapes** (`realtime.ts`, `publishUserEvent` / `publishGroupEvent`)
- On a group channel: `{ "type", "groupId", "timestamp" }`.
- On a user channel: `{ "type", "userId", "timestamp" }`. `userId` is the **recipient**, not the actor. The four membership event types and `GROUP_DELETED` also add `groupId`, as the table shows.
- Payloads carry no entity ids or amounts: refetch.
- **Your own mutations echo back to you.**
- Since Phase 4, publishing is bounded (500 ms) and fail-open: a Redis outage drops the event but never fails the write (§1.8). Every write clears the server caches **before** it publishes.

| `type` | Channel / payload | Fired by | Mobile should invalidate |
|---|---|---|---|
| `EXPENSE_ADDED` | `group:<gid>` `{type, groupId}` | `POST /api/expenses` with a group, `POST /api/groups/:id/expenses` (since Phase 4), and group saves from the Telegram/WhatsApp bots (since Phase 4) | `["group",gid]`, `["groups"]`, `["analytics"]`, `["activities"]`, `["personal"]` |
| `EXPENSE_ADDED` | `user:<uid>` `{type, userId}`, sent to you, the payer and each split user (Phase 4, Q11: the payer is included even when neither you nor in `splits`) | `POST /api/expenses`, individual | `["group","solo-transactions"]`, `["groups"]`, `["analytics"]`, `["activities"]`, `["friends"]` |
| `EXPENSE_UPDATED` | `group:<gid>` | `PUT /api/expenses/:id`, group (stored as Activity `EXPENSE_EDITED`) | like group `EXPENSE_ADDED` |
| `EXPENSE_UPDATED` | `user:<uid>`, sent to you and the old and new payer and split users | `PUT /api/expenses/:id`, individual | like individual `EXPENSE_ADDED` |
| `EXPENSE_DELETED` | `group:<gid>` | `DELETE /api/expenses/:id`, group | like group `EXPENSE_ADDED` |
| `EXPENSE_DELETED` | `user:<uid>`, sent to you, the stored payer and split users | `DELETE /api/expenses/:id`, individual | like individual `EXPENSE_ADDED` |
| `SETTLEMENT_ADDED` | `group:<gid>` | `POST /api/settlements` with a group, `POST /api/groups/:id/settlements` (since Phase 4) | `["group",gid]`, `["groups"]`, `["analytics"]`, `["activities"]`, the member balances |
| `SETTLEMENT_ADDED` | `user:<uid>`, sent to the payer and the receiver | `POST /api/settlements`, individual | `["group","solo-transactions"]`, `["groups"]`, `["analytics"]`, `["activities"]` |
| `SETTLEMENT_DELETED` | `group:<gid>` | `DELETE /api/settlements/:id`, group payment (Phase 7) | same as `SETTLEMENT_ADDED` (group) |
| `SETTLEMENT_DELETED` | `user:<uid>`, sent to you, the payer and the receiver | `DELETE /api/settlements/:id`, individual payment (Phase 7) | same as `SETTLEMENT_ADDED` (individual) |
| `GROUP_UPDATED` | `group:<gid>`. Since Phase 4 only when something changed. | `PUT /api/groups/:id` | `["group",gid]`, `["groups"]`, `["activities"]`, `["analytics"]` |
| `GROUP_DELETED` (Phase 4) | `group:<gid>` `{type, groupId}`; plus `user:<member>` `{type, userId, groupId}` for each real member at delete time | `DELETE /api/groups/:id` | Remove `["group",gid]` (don't refetch it: it now answers 403), leave that screen, invalidate `["groups"]`, `["analytics"]`, `["activities"]`, `["friends"]`, `["personal"]`. The stream unsubscribes from the group itself. |
| `MEMBER_ADDED` | `user:<added>` `{type, userId, groupId}`; plus `group:<gid>` | `POST .../members` | `["groups"]`, `["group",gid]`, `["friends"]`, `["activities"]`. The stream subscribes to the new group itself. |
| `MEMBER_ADDED` | `group:<gid>` only | `POST .../members/placeholder` | `["group",gid]`, `["groups"]`, `["activities"]` |
| `MEMBER_ROLE_UPDATED` | `user:<target>` `{type, userId, groupId}`; plus `group:<gid>`. Not sent when the role is unchanged. | `PATCH .../members/:memberId` | `["group",gid]`, `["activities"]` |
| `MEMBER_REMOVED` | `user:<target>` with groupId; plus `group:<gid>` | `DELETE .../members/:memberId` | Others: `["group",gid]`, `["groups"]`, `["friends"]`, `["activities"]`. **If `userId` is you:** drop `["group",gid]`, leave that screen, invalidate `["groups"]`, `["analytics"]`, `["personal"]`. The stream unsubscribes from the group itself. |
| `MEMBER_LEFT` | `user:<self>` with groupId; plus `group:<gid>` | `POST .../leave`; `DELETE /api/me` for each group left (Phase 11) | same as `MEMBER_REMOVED` |
| `PROFILE_UPDATED` | `user:<self>` `{type, userId}` | `PUT /api/me` when the name or UPI ID changed | `["me"]`, and as any user-channel event |
| `GROUP_CREATED` (Phase 9) | `user:<creator>` `{type, userId, groupId}` | `POST /api/groups` | `["groups"]`, `["group",gid]`, `["activities"]`. The creator's stream subscribes to the new group itself. |
| `MEMBER_UPDATED` | `group:<gid>` for every group you are in (on a name change also groups where you have expenses or settlements); on a name change also `user:<id>` `{type, userId}` for each real individual-payment counterpart | `PUT /api/me` when the name or UPI ID changed | group: `["group",gid]`, `["groups"]`, `["activities"]`; user: `["group","solo-transactions"]`, `["friends"]`, `["activities"]` |

**Server caches cleared before each event:** group events clear `invalidateGroupCaches` (for leave and remove also the departed user's keys, detail key included; for group delete every member and ledger participant; for a group settlement also the payer's and receiver's own keys). Individual-payment events clear `invalidateUserCaches` for every recipient. `PROFILE_UPDATED` / `MEMBER_UPDATED` clear the caches that show you to others.

**Mutations that publish nothing:**
- every personal-transaction route, and personal saves from the bots (they clear caches only)
- `POST /api/solo/guests`
- a `PUT /api/groups/:id` that changes nothing
- auth routes

Because of these, refetch on app focus.

**Mobile mapping compared with the web**
- **How the web reacts** (`src/hooks/useRealtimeInvalidation.ts`):
  - `GROUP_DELETED`: invalidates `["groups"]`, `["analytics"]`, `["activities"]`, `["friends"]`; navigates to the groups list if that group is open, otherwise removes its cached detail.
  - Any other payload with `groupId`: invalidates `["group",gid]`, `["groups"]`, `["analytics"]`, `["activities"]` and `["friends"]`.
  - Otherwise (a `userId`-only event): invalidates `["groups"]`, `["analytics"]`, `["activities"]`, `["friends"]` and `["group","solo-transactions"]`.
  - On every `connected`: invalidates every `["group"]` query, `["groups"]`, `["analytics"]`, `["activities"]` and `["friends"]`.
  - It has no `reauth` handler: the browser's EventSource reconnects on its own after the close, honouring `retry:`.
- **What the web misses**, which mobile should add:
  - `["personal"]` on expense events (summaries include group shares);
  - `["me"]` on `PROFILE_UPDATED`;
  - nothing after creating a group since Phase 9: `GROUP_CREATED` subscribes the stream (the web treats it as a generic `groupId` event).

### 3.3 Push notifications (Phase 9, `src/lib/push-service.ts`)

- **Transport:** Expo's push service (`https://exp.host/--/api/v2/push/send`), which reaches Android through FCM (Firebase project `split-karo-491319`, key held by Expo). iOS needs APNs, so it waits for the Apple account. `EXPO_ACCESS_TOKEN` is sent only if set (Expo's optional "enhanced push security").
- **When, and to whom** (never the person who did it; only installs whose `MobileSession` hasn't expired):

| Trigger | Recipients | Text (`push.*` in the web locales) | Tap opens |
|---|---|---|---|
| Expense added (both group routes, individual payments, Telegram/WhatsApp group saves) | the payer and everyone in the split | `expenseAdded` "{actor} added {description}, {amount}" | `/group/<gid>` or `/group/solo-transactions` |
| Expense edited | payer and split, before **and** after the edit | `expenseEdited` | same |
| Expense deleted | payer and split at deletion | `expenseDeleted` | same |
| Payment recorded (both routes) | the receiver; the payer when someone else recorded it | `paymentToYou` / `paymentConfirmed` (recorded by the receiver) / `paymentRecordedForYou` (by an admin) | the group |
| Payment undone | the payer and the receiver | `paymentUndoneToYou` / `paymentUndoneFromYou` | the group |
| Added to a group by email | each added user | `addedToGroup` | the group |
| Removed from a group | that user | `removedFromGroup` | `/groups` |
| Group deleted | every real member | `groupDeleted` | `/groups` |

- Not pushed: leaving a group, renames and role changes, profile edits, guests, personal transactions.
- **Content:** the title is the group's name (or "Individual payments", translated); the body uses names (`displayName`, never an email), the description and the amount with lakh grouping. `data` is only `{ path }`. Android channel `activity`, priority high, TTL 3 days. Each device gets its registered language.
- **Never blocks a request:** it runs after the response (`after()`), and every error is logged by name only and dropped. Expo has a 10 s timeout.
- **Pruning:** a `DeviceNotRegistered` ticket deletes the token at once. Accepted tickets are stored (`PushTicket`); their receipts are checked after a later send, at most once a minute across instances (Redis key `push:receipts:checked`), once they are 15 minutes old, and a `DeviceNotRegistered` receipt deletes the token. A ticket with no receipt after 2 h is dropped.
- **Test overrides** (only off production with a local DB): `EXPO_PUSH_API_URL` (a local mock), `PUSH_RECEIPT_DELAY_MS`, `PUSH_RECEIPT_INTERVAL_S`.

### 3.4 Server cache keys (`src/lib/cache-invalidation.ts`)

| Key | Written by | TTL | Cleared by |
|---|---|---|---|
| `groups:<uid>:active` / `:archived` | `GET /api/groups` | 120 s | user, group |
| `group:<gid>:<uid>` | `GET /api/groups/:gid` | 120 s | group (current members, plus the departed ids passed by leave, remove, delete and group settlements) |
| `group:solo-transactions:<uid>` | `GET /api/groups/solo-transactions` | 300 s | user, group |
| `analytics:overview:<uid>` | overview | 180 s | user, group, personal |
| `analytics:groups:<uid>` | group analytics | 180 s | user, group |
| `activities:<uid>` | activities | 60 s | user, group |
| `friends:<uid>` | friends | 300 s | user, group |
| `personal:summary:<uid>:<gen>:<y>:<m>:<g1\|g0>` | summary | 120 s | retired by a generation bump: user, group, personal |
| `personal:insights:<uid>:<gen>:<y>:<m>` | insights | 3 h | retired by a generation bump: user, group, personal |

What each helper clears:
- **user** = `invalidateUserCaches`: the user's keys above, plus a bump of `personal:gen:<uid>`.
- **group** = `invalidateGroupCaches(groupId, departedUserIds = [])`: for each current member **and each departed id passed in**, that user's `group:<gid>:<uid>` key plus everything `invalidateUserCaches` clears.
- **personal** = `invalidatePersonalCaches(uid)`: bumps `personal:gen:<uid>` and deletes `analytics:overview:<uid>`.
- **Generation counter (Phase 4):** summary and insights keys embed the current `personal:gen:<uid>`, so a bump retires every one of them without a pattern delete. Nothing uses Redis `KEYS` any more. If the counter can't be read, those routes skip the cache.
- All of them are bounded and fail open (§1.8).

Other Redis keys. These are **not caches**, no helper clears them, and no broad `DEL` may touch them:

| Key | Purpose | TTL |
|---|---|---|
| `personal:gen:<uid>` | Personal cache generation counter (`INCR`) | 30 days, renewed on each bump |
| `idem:v1:<uid>:<METHOD>:<path>:<sha256(key)>` | Idempotency record: pending `{state, fp, owner}`, then done `{state, fp, status, body}` (§1.10) | 120 s pending, 24 h done |
| `google-nonce-used:<nonce>` | Marks a Google sign-in nonce as used (`SET NX`) | until the nonce's expiry + 1 s |
| `ratelimit:<bucket>` | Rate-limit counters: `mobile-google:<ip>`, `mobile-google-nonce:<ip>`, `add-member:<uid>`, `users-find:<uid>`, `ai-parse:<uid>` and `ai-parse-day:<uid>` (shared by both parse routes and the bots), `ai-insights:<uid>`, `bot:tg:<chatId>`, `bot:wa:<sha256(phone)>` | the window |
| `bot:tg:update:<update_id>`, `bot:wa:msg:<sha256(message id)>` | Bot webhook redelivery guard (`SET NX`) | 24 h |
| `tg:link:<token>` | `{ chatId, firstName, username }` for a pending Telegram link (legacy `{ chatId }` still accepted) | 900 s |
| `wa:link:<token>` | `{ phone, name }` for a pending WhatsApp link (legacy `{ phone }` still accepted) | 900 s |
| `tg:*`, `wa:*` (e.g. `tg:pending:`, `wa:gsel:`) | Bot conversation drafts and prompts | 2 to 5 minutes |

---

## 4. Query-key map (web, `src/hooks/queries/`)

Web defaults (`src/components/providers/QueryProvider.tsx`): `staleTime` 30 s, `gcTime` 5 min, `retry` 1, `refetchOnWindowFocus` true.

On mobile:
- wire `focusManager` to `AppState`, and `onlineManager` to NetInfo;
- don't retry mutations.

| Key | Endpoint | staleTime | Enabled when |
|---|---|---|---|
| `["groups", {archived}]` | `GET /api/groups[?archived=true]` | 30 s | always |
| `["group", groupId]` (also `"solo-transactions"`) | `GET /api/groups/:groupId` | 30 s | `!!groupId`. Uses `keepPreviousData`; throws `NOT_FOUND` on 403/404. |
| `["activities"]` | `GET /api/activities` | 30 s | Activity tab open |
| `["friends"]` | `GET /api/friends` | 60 s | Add-member modal open |
| `["analytics","overview"]` | `GET /api/analytics/overview` | 60 s | Home |
| `["analytics","groups"]` | `GET /api/analytics/groups` | 60 s | "Spending Overview" expanded |
| `["personal","summary",year,month,includeGroup]` | `GET /api/personal/summary` | 30 s | Personal tab |
| `["personal","transactions",year,month,type??"ALL",includeGroup]` | `GET /api/personal/transactions` | 30 s | Transactions screen |
| `["personal","insights",year,month]` | `GET /api/personal/insights` | 5 min | Personal tab |

**Additions for mobile** (the web fetches these directly, without the query cache):
- `["me"]` for `GET /api/me`
- `["soloGuests"]` for `GET /api/solo/guests`
- `["group", gid, "balances", memberId]` for the member-balances endpoint
- `["group", gid, "summary"]` for `/summary` and `["group", gid, "feed"]` (infinite) for `/feed` (Phase 6). The app uses these instead of the full detail; both sit under `["group", gid]`, so every rule below that refreshes or removes the group covers them.
- `["userLookup", email]` for `/api/users/find`; no caching needed

**What to invalidate after each mutation** (one helper; the web invalidates inconsistently):

| Mutation | Invalidate |
|---|---|
| Create group | `["groups"]`; then reconnect SSE |
| Update group | `["group",gid]`, `["groups"]`, `["activities"]` |
| Archive group | `["group",gid]`, `["groups"]` (both archived states) |
| Delete group, leave group | Remove `["group",gid]`; invalidate `["groups"]`, `["analytics"]`, `["activities"]`, `["friends"]`, `["personal"]`. The server clears your caches on both; also remove the group locally. The stream unsubscribes itself on both (`GROUP_DELETED` / `MEMBER_LEFT`). On 409 `GROUP_UNSETTLED` or 400 `MEMBER_UNSETTLED`, refetch `["group",gid]` and show the open balances instead. |
| Add members or guests | `["group",gid]`, `["groups"]`, `["friends"]`, `["activities"]` |
| Change role | `["group",gid]`, `["activities"]` |
| Remove member | `["group",gid]`, `["groups"]`, `["friends"]`, `["activities"]` |
| Group expense create, edit, delete | `["group",gid]`, `["groups"]`, `["analytics"]`, `["activities"]`, `["personal"]` |
| Individual expense create, edit, delete | `["group","solo-transactions"]`, `["groups"]`, `["analytics"]`, `["activities"]`, `["friends"]` |
| Group settlement | `["group",gid]`, `["group",gid,"balances"]`, `["groups"]`, `["analytics"]`, `["activities"]` |
| Individual settlement | `["group","solo-transactions"]`, `["groups"]`, `["analytics"]`, `["activities"]` |
| Create solo guest | `["soloGuests"]` |
| Personal create, edit, delete, batch | `["personal"]`, `["analytics","overview"]` |
| `PUT /api/me` | `["me"]`; update the local auth user (group-mates get `MEMBER_UPDATED`) |
| `DELETE /api/me` | 200: sign out (web: `signOut({ callbackUrl: "/" })`); 409: nothing to invalidate |
| `GET /api/me/deletion` | Not cached: asked fresh on each tap of "Delete account" (a mutation-style call, never a stored query) |

---

## 5. Screens to match the web

The web route is in brackets after each screen.

**Shell**
- Four bottom tabs:
  - Home (`nav.home`)
  - Groups (`nav.groups`)
  - Personal (`nav.personal`)
  - Me (`nav.me`)
- A header with the brand mark and a light/dark toggle.
- An offline banner or screen ("You're offline", "Try again"). The web has no offline data at all.

**Sign-in** [`/welcome`, `/login`]
- App name and tagline, and a Google button.
- A dev email/password form in non-production builds only.

**Home** [`/dashboard`] uses `["analytics","overview"]`.
- A greeting with the first name, and the current month.
- **Net savings card:** `personal.netMonthly`. Emerald "+" when ≥ 0, rose "−" otherwise. Below it, `Math.round(savingsRate*100)%`.
- **Group total card:** `groups.totalPaid` and the expense count.
- **Recent Activity card** with a Personal/Groups toggle:
  - Personal rows: category icon, description, date, amount; income in emerald.
  - Group rows: an expense shows its category icon; a settlement shows a HandCoins icon on an emerald chip and "X paid Y". Each row shows "group • date".

**Groups** [`/dashboard/groups`] has segments Groups, Activity and People.
- **Balance card:**
  - The sum of `yourBalance` over every group, the virtual one included.
  - Text: "You are owed ₹X" or "You owe ₹X", then "₹X to collect • ₹Y to pay".
  - A badge: Owed, You Owe or Settled.
- **Groups segment:**
  - Actions: "Add Individual" opens the individual-payment sheet; "Create Group".
  - A "Show Archived" toggle.
  - Group cards: name, "Total spent", a balance badge (`|x| < 0.005` shows Settled since Phase 4), up to 4 initials avatars plus "+N".
  - A collapsible "Spending Overview" that loads `["analytics","groups"]` and draws category bars.
- **Activity segment:** each row shows `message`, `group?.name ?? "Individual Payment"`, the date, and `metadata.amount`.
- **People segment:**
  - Built on the client: every group's `debts` summed per person; anyone with `|amount| < 0.005` is dropped.
  - Each person gets chips:
    - "Individual · settle": opens "Record Payment", which sends `POST /api/settlements` with `groupId: null`. The payer is them when amount > 0, otherwise you.
    - "{group} · go": opens that group.
  - When the list is empty: "All settled up" and "Invite a new friend".

**Create group** [`/create-group`]
- A name field and a Trip/Home/Lunch/Other type picker. The type is UI only.

**Group detail** [`/groups/[groupId]`]
- **Mobile (Phase 6)** loads `/summary` for everything above the feed and `/feed` page by page for the list; the numbers below are the same either way.
- **Header** in the primary colour: back, name, 3 initials, "N members". For real groups only: "+ add member" and settings.
- **Balances strip:** one chip per debt the server sends (the web filters `|amount| < 0.005`, which drops nothing). Emerald means they owe you, rose means you owe them. Each chip has **Settle**.
  - A row with `isFormerMember` gets a "(left)" marker on the side that is no longer in `members`. Its Settle opens "Record Payment" prefilled with the shown amount and the note "{name} has left the group. You can record up to {amount}." (§2.2E caps it).
- **"Who Owes Whom"** (collapsed): the `groupDebts` entries that don't involve you, with the same "(left)" marker.
- **Net / "Settled"** (web): "Settled" only when no row is left; rows that cancel to ₹0 show "balances still open".
- **"Insights"** (collapsed), all computed on the client:
  - Group Total
  - My Share (sum of your splits, and its %)
  - I Paid, plus "₹X settled"
  - Net (sum of `debts`)
  - Top 5 categories
- **Feed:** expenses and settlements merged and sorted newest first by `transactionDate || createdAt`.
  - A settlement is a centred pill.
  - An expense card has a category icon tinted emerald (you paid), orange (you owe) or slate (not involved). It shows "You paid" or "Paid by X", the total, and on the right "+₹lent", "Settled" or "−₹share". Tapping it expands the split chips.
  - Edit and delete are shown only when `canManage` is true (Phase 7, Q33; cached rows without the field fall back to the old rule). The server enforces it either way, and still answers 409 `EXPENSE_HAS_FORMER_MEMBER` for an expense involving someone who left. Payment rows show an Undo button when `canUndo` is true (Phase 7, Q31).
- **Chat bar** (real groups only): "+" opens the add-expense sheet; a mic; a text input that calls `POST .../parse` and pre-fills the sheet.
- **Add/edit expense sheet:**
  - Amount, description (max 200), date (local `YYYY-MM-DD`, 2000-01-01 … today + 365 days), category chips.
  - "Who paid?" chips. Omit `paidById` when it is you.
  - **Equal** split: member chips. **Custom** split: a ₹ input per person; the total must be within 0.1 of the amount.
  - When editing, treat saved splits as equal if every split is within 0.1 of `amount/n`.
  - The web sends unrounded `amount/n` and lets the server reconcile (§1.9). **Mobile should send 2-dp splits that add up exactly, leftover paise on the payer.**
  - Create sends an `Idempotency-Key` (one per submission, reused on a retry). The web keeps the key across failed attempts and drops it after success or a 422 `IDEMPOTENCY_KEY_REUSED`.
  - Update optimistically, then refetch. Show the server's `message` on failure; on 404 or 409 reload the group.
- **Settle:**
  - If they owe you: "Record Payment", pre-filled.
  - If you owe them: the UPI sheet. A guest, or a member whose `upiId` is null, gets a manual sheet instead (plus the toast "This user hasn't set up their UPI ID yet." for a non-guest). Since Phase 3 the server sends another member's UPI ID only while you owe them (§2.2C), so null can also mean "not visible to you".
  - Manual settle sends `POST /api/settlements`, with `groupId: null` in the solo group.
- **Add Member sheet:**
  - Friends (`["friends"]`) minus current members, multi-select, plus a typed email. Sends `POST .../members {emails}`.
  - Admins also get "Add Guests (no account)": queue names (max 100 characters), then `POST .../placeholder {names}`.
- **Settings sheet:**
  - Name and a "Simplify Payments" toggle (`PUT`).
  - A member list with You / Guest / role badges.
    - Admins can promote a member who is not an admin and **not a guest**.
    - Admins can remove others, after a confirmation that says balances must be settled.
  - Archive, "Delete Entire Group" and Leave are shown to everyone; the server rejects non-admins for the first two. A delete refused with `GROUP_UNSETTLED` (which also closes the sheet), or a leave/removal refused with `MEMBER_UNSETTLED`, refetches the group and opens "Who Owes Whom" on the blocking rows.
- **Manage Guest sheet** (admin taps remove on a guest):
  - Loads that guest's balances (member-balances endpoint).
  - "Mark settled" records the settlement, also on rows with someone who left (capped at the shown amount). Use `POST /api/settlements` with `groupId`, not the old route.
  - "Remove Guest" is enabled only once the guest's balances are empty.

**Individual Payments**
- The same detail screen with `isSolo`: no add-member, settings or chat bar. Settlements use `groupId: null`.

**Individual payment sheet** (SoloExpenseModal)
- Pick a friend chip or a solo-guest chip (amber), add a guest (`POST /api/solo/guests`), or type an email (`/api/users/find`; on 404 show "User not found by that email"; map its 400s and 429 too).
- Save with `POST /api/expenses` and `groupId: null`, with an `Idempotency-Key`. Guest names are at most 100 characters.
- If the category is still OTHER when the description loses focus, infer it.

**Personal** [`/dashboard/personal`]
- **Month stepper:** can't go past the current month, which shows a "current" badge.
- **"Include group expenses" switch:** default on, stored on the device.
- **Cards:**
  - Income (emerald)
  - Expense (rose)
  - Net plus savings rate
  - AI Insights: shown while loading, or when `!empty && insights.length`. A tone dot (positive emerald, watch rose, neutral slate) and a disclaimer.
  - 6-month trend bars, with a minimum height of 4%.
  - Expense-by-category bars (primary) and income-by-source bars (emerald).
  - An empty state.
  - The recent list, with "View all".
- **Rows from groups:** show a badge and "View in group"; no edit or delete.
- **Delete:** a confirmation, then DELETE (the web still adds `?transactionDate=`, which the server now ignores).
- **Floating menu:** voice note, paste message, add transaction.

**Transactions** [`/dashboard/personal/transactions`]
- Month stepper, an ALL/INCOME/EXPENSE filter, the include-group switch, and a count header.

**Transaction sheet**
- An Expense/Income toggle; switching resets the category to `OTHER` or `OTHER_INCOME`.
- Amount (decimal keypad), local date, description (infers the category when it loses focus), a category grid.
- Saves with `POST` or `PUT`.

**Paste / share / voice**
- Text, from a paste, the share sheet or speech, goes to `POST /api/personal/parse`. The web's speech is `en-IN`; the app's (Phase 10) follows the app language (`en-IN`, `hi-IN`, `or-IN`) and retries once in `en-IN` when the phone lacks that language.
- Then an editable preview: amber marks uncertain rows (category OTHER or amount 0). Rows with a date outside 2000-01-01 … today + 365 days get a red ring and block the save; mobile should also flag `dateReplaced` rows.
- Then `POST /batch` (at most 100 items, all or nothing, with an `Idempotency-Key`).
- Typed input is capped at 3000 characters (the server rejects longer text); clip shared text to fit.
- **Native share:** handle Android `ACTION_SEND text/plain` and an iOS share extension, and keep the shared text through sign-in.
- **Group voice:** the final transcript is sent straight to `.../parse`.

**Profile** [`/me`]
- Inline name edit, which updates the local user.
- UPI ID edit, checked on the client with the same regex; `""` removes it.
- Email (read-only) and "Member since".
- Language: English / हिंदी / ଓଡ଼ିଆ.
- Dark-mode switch and 6 accent swatches.
- The active groups list.
- Sign out, plus "Sign out of all devices" (`DELETE /api/mobile/auth/sessions`).

**UPI flow**
- **The sheet:** "Paying ₹X to {name}", the UPI ID with Copy, and the hint "Copy the UPI ID → Open your app & pay".
- **iOS:** buttons that open the apps' bare launch schemes, `phonepe://`, `tez://` and `paytmmp://`. Declare `LSApplicationQueriesSchemes`.
- **Android:**
  - The web opens a bare `upi://pay` with no parameters.
  - The app (Phase 10, Q22) opens the pre-filled link (`pa`, `pn`, `am`, `cu=INR`, `tn`), built like the web's unused `generateUpiLink`. It uses `Linking.openURL` without `canOpenURL`, so no `<queries>` entry is needed: a phone with no UPI app makes `openURL` reject, and the screen says so.
- **The app's version** (Phase 10): the UPI card sits on the Settle screen, which stays open; on return it shows a "back from your UPI app?" note above the Record button. The pending payment below only matters when the phone killed the app meanwhile: the signed-in layout then reopens Settle with the saved values.
- **Before leaving the app:** save a pending payment to AsyncStorage: `{amount, payerId, receiverId, receiverName, groupId, groupName, savedAt}`, **no UPI ID**.
- **On return** (`AppState` becomes active, anywhere in the app; entries older than 10 minutes are dropped): ask "Did you pay ₹X to {name}?"
  - Yes: `POST /api/settlements`, then confetti.
  - No: clear the entry.

**Static pages**
- About, Privacy and Terms are hard-coded English. Link to the web pages.
- Bot linking: the `/link-telegram` and `/link-whatsapp` pages are cookie-only confirmation pages; open them in the system browser. A native screen that handles the bot's link can instead show its own confirmation and call `POST /api/telegram/link` or `/api/whatsapp/link` with the bearer token.

---

## 6. i18n and theme

### 6.1 Translations (`src/locales/{en,hi,or}.json`, `src/contexts/LanguageContext.tsx`)

**Files**
- Plain nested JSON with camelCase keys in dotted namespaces.
- Leaf key counts (Phase 5): 573 in each of `en`, `hi` and `or`. (Phase 5 added the missing `or` `personal.categoryEntries`.)
- Namespace sizes: `app` 2, `nav` 4, `common` 28, `auth` 12, `about` 12, `dashboard` 16, `groups` 41, `createGroup` 12, `groupDetail` 137, `personal` 42, `personalModal` 19, `soloExpenseModal` 16, `voiceModal` 23, `aiParse` 9, `messageModal` 18, `profile` 28, `header` 1, `categories` 19, `months` 24, `apiErrors` 90, `linkChat` 20.

**How `t(key, vars)` works**
- It looks the key up in the current language, then in English, then returns the key itself.
- Interpolation uses single braces, `{var}`, with the regex `/\{(\w+)\}/g`. A missing variable is left as the literal `{var}`.
- There is no pluralisation.
- If you use i18next, set `interpolation: { prefix: "{", suffix: "}" }`. Otherwise port the resolver, which is about 30 lines.
- The default language is `en`, stored on the device (`localStorage["language"]` on the web). The device locale is not detected.

**Coverage gaps**
- These namespaces exist but the web **never uses** them: `groups`, `soloExpenseModal`, `about`, `categories`, and (Phase 5) `months` and `apiErrors`. `groupDetail` is partly used since Phase 4. The app uses all of them (Q23).
- These screens are hard-coded in English on the web: the Groups tab, group detail, the individual-payment sheet, the UPI sheet, the payment confirmation, login, and the toasts on `/me`.
- Category labels on the web come from the English constants in `src/lib/*-categories.ts`. Since Phase 5 the `categories` namespace has one key per `ExpenseCategory` and `IncomeCategory`, named after the enum in camelCase (`BILLS` → `bills`, `OTHER_INCOME` → `otherIncome`); the old `utilities` key is gone.
- Month names are an English array on the web. Since Phase 5 the locale files have `months.long.*` and `months.short.*` (`jan` … `dec`).
- Speech recognition is fixed to `en-IN`.
- **Server text is English:** error messages, Activity `message`, category `label`, AI insights and parse descriptions. Localise from enums and metadata where you can. Since Phase 5 the `apiErrors` namespace translates every error `code` and known message in §1.4, §1.9 and §7 #16; the app maps them in `mobile/src/api/error-message.ts`.

### 6.2 Theme (`src/app/globals.css`, `src/components/providers/ThemeProvider.tsx`)

**Tokens** (the web uses hex and rgba, not HSL, whatever CLAUDE.md says; `tailwind.config.mjs` isn't loaded by Tailwind v4)

| Token | Light | Dark |
|---|---|---|
| background | `#F8FAFC` | `#111827` |
| foreground | `#1f2937` | `#f9fafb` |
| card | `#ffffff` | `#1f2937` (but most surfaces render navy `#1e2d3d` through overrides) |
| secondary / muted | `#f3f4f6` | `#374151` |
| muted-foreground | `#6b7280` | `#9ca3af` |
| destructive | `#ef4444` | `#ef4444` |
| border | `rgba(0,0,0,.08)` | `rgba(255,255,255,.08)` |

**Dark-mode overrides** (`globals.css:271-334`), which many components rely on:
- Surfaces: `bg-white` → `#1e2d3d`, `slate-50` → `#162333`, `slate-100` → `#1a2a3a`, `slate-200` → `#243447`.
- Tints: emerald-50 `#0f2a1e`, rose-50 `#2d1520`, amber-50 `#281d0f`, blue-50 `#162038`, orange-50 `#2a1a0a`, purple-50 `#1e1535`.
- Text: slate-900 `#f0f4f8`, 800 `#e2e8f0`, 700 `#cbd5e1`, 600 `#8fa3be`, 500 `#7a94b0`. Placeholders `#4a6580`.

**Dark mode**
- Stored on the device; follows `prefers-color-scheme` once if unset.

**Accent themes** (stored on the device; independent of dark mode)
- `emerald` (default) `#16a34a`
- `ocean` `#2563eb`
- `violet` `#7c3aed`
- `sunset` `#ea580c`
- `rose` `#e11d48`
- `teal` `#0d9488`

Each defines a full 50-950 ramp. Labels: `profile.themeEmerald` … `profile.themeTeal`.

**Fixed brand green** `#16a34a`: the app icon, splash, status bar and offline screen do not follow the accent.

**Semantic colours, which never follow the accent** (project rule `theme-semantic-green-invariant`)
- **Emerald/green:** money in or positive. Income, positive net or savings rate, "owed to you", "+₹", "you paid / you lent", settlement pills, the success toast. Typically `emerald-600`, `emerald-400` in dark mode, `emerald-500` for bars and dots.
- **Rose:** expense, negative, you owe, destructive.
- **Orange:** "you owe" in the Groups list badges and group-detail rows only, on the web. The app uses rose everywhere (Q24).
- **Amber:** guests, uncertain AI rows, UPI hints.
- **Slate:** neutral or settled.
- **`primary`** (follows the accent): buttons, active tabs, the floating button, headers, the active nav tab, category icons, spending bars.
- **Web bug:** "You are owed" uses `text-primary` (`dashboard/groups/page.tsx:186`), so it turns red in the rose and sunset themes. The app uses emerald (Q24); the web is unchanged.

**Type and shape**
- Radius base 12 px; cards about 32 px; sheets about 40 px at the top.
- Font: Inter. Numbers are `font-black`; labels are tiny upper-case with wide tracking (9-10 px).

---

## 7. Gotchas for the mobile client

### Corrections between the source reports (verified against the code)

1. **Error key.** Since Phase 3 every app route uses `{message}`, the group-parse fallback 400 included; only the bot webhooks use `{error}`. Since Phase 4 some errors add `code` (§1.4).
2. **Realtime publish is fail-open since Phase 4** (`realtime.ts`): bounded at 500 ms and never throws, so a Redis error after a commit no longer gives 500 (section 1.8).
3. **Parse sends no emails or userIds to Gemini** (Phase 3): only display names and opaque per-request handles. It returns member userIds only to members of the group.
4. **Guest promotion and admin-only buttons.** "Archive/delete for everyone" describes the **web UI**; the server rejects archive and delete from non-admins. Promoting a guest is rejected server-side since Phase 3 (400 `Guests can't be made admins`).

### Auth

5. Refresh on 401 once, with one refresh in flight at a time. Refresh proactively when less than 60 s remains.
6. Treat 404 `User not found` from `GET /api/me` (and 401 from expense PUT/DELETE) as signed out. Elsewhere the same text can mean a looked-up user is missing.
7. Google sign-in (web and mobile) never changes a non-blank stored name; the Google name is used only for a new account or a blank name. Tokens and the web session carry the stored name.
   - Fetch a fresh nonce from `/api/mobile/auth/google/nonce` for every Google sign-in attempt, and never retry the same ID token. Map 401 `Sign-in expired, please try again` to a "try again" message, 503 to "temporarily unavailable", and 429 to "too many attempts".

### Requests

8. Send numbers. Plain decimal strings are accepted since Phase 4, but nothing else is.
9. Send `transactionDate` as local `YYYY-MM-DD`, between 2000-01-01 and today + 365 days.
10. Always send `month` and `year`.
11. An omitted `category` is **kept** on expense PUT and personal PUT since Phase 4. Sending it is still clearer.
12. Personal PUT is a full replace, so send `amount`, `description`, `category` and `type`.
13. Personal DELETE always clears the caches since Phase 4; `?transactionDate=` is optional and ignored.
14. Use `POST /api/expenses` and `POST /api/settlements` (with `groupId`). The legacy `/api/groups/:id/expenses` and `/settlements` POSTs behave the same since Phase 4, but there is no reason to use them.
15. The server now validates splits, names, dates and amounts (§1.9). Mirror the limits on the client so users rarely see a 400:
    - amounts > 0 and at most ₹10 crore, 2 dp;
    - splits: no duplicates, no negatives, adding up exactly to the amount;
    - descriptions at most 200 characters, group and guest names at most 100 (in code points);
    - dates 2000-01-01 … today + 365 days;
    - personal batch at most 100 items;
    - no adding yourself by email; don't offer guests the ADMIN role;
    - cap AI input at 1000 characters (group chat) and 3000 (personal parse).
16. **Send an `Idempotency-Key` on every create POST** (§1.10): one per submission, reused with the same body on every retry. Only then auto-retry a POST after a timeout, network error, 5xx or 503. PUT and DELETE have no key: refetch before retrying. Batch create is all or nothing.
    - Add the Phase 3 messages to the i18n map: `Invalid request body`, `Guests can't be made admins`, `You can add at most 25 people at once`, `Too many add requests. Please try again later.`, `This person hasn't signed up yet`, `Some of these people haven't signed up yet`, `This person is already in this group`, `Some of these people are already in this group`, `Only the payer can edit this payment`, `Enter a valid email address`, `You can't add yourself`, `Too many lookups, try again shortly`, `Name is too long`, `Transaction date is invalid`, `Invalid month or year`, `Sign-in expired, please try again`, and the parse 429 `code`s.
    - Add the Phase 4 messages: every `code` in §1.4, `Only the payer can delete this payment`, `Group not found`, `The server is busy, please try again`, `Invalid Idempotency-Key`, `One person in this payment must be a current member of this group`, `An individual payment needs someone other than the payer`, `Transaction date must be between 2000-01-01 and one year from today`, `Transaction type is invalid`, `Category is invalid`, and the §1.9 patterns (`<Field> is required`, `<Field> must be a valid number`, `<Field> must be greater than 0`, `<Field> is too large`, `<Field> must be text`, `<Field> must be <max> characters or fewer`, the split messages, `Transactions must be a list` / `must not be empty` / `can have at most 100 items`).
    - Removed in Phase 4: `Missing required fields`, `expenses array required`, `A name is required`, `Each name must be 60 characters or fewer`, `Name must be 60 characters or fewer`, `Split amounts must be valid, non-negative numbers`, `A participant can only appear once per payment`.

### Money

17. Round to 2 decimals for display. A balance is settled only when it rounds to 0 paise (`|x| < 0.005`); show every row the server sends, ₹0.01 included.
18. Group and individual-payment balances, the `solo-transactions` detail `debts` included, come back in whole paise (§1.6).
19. `savingsRate` is a fraction.
20. `analytics.groups.netBalance` ignores settlements: don't label it a balance.
21. Overview personal totals leave out group shares, the summary includes them by default, and insights always include them.

### Groups

22. `:memberId` is a userId.
23. **For a missing or deleted group, `GET /api/groups/:id` (and group parse, the group lists, member balances) return 403, while PUT/DELETE of the group, expense and settlement create, add member and add guest return 404 `Group not found`.** Treat both as "group gone or not yours".
24. `members` in the list is an array of 2-character name strings, not objects.
25. List and member order is undefined; sort on the client.
26. Group detail returns every expense with no pagination. Render with a virtualised list.
27. **The simplified-debts trap is fixed (Phase 4, Q7):** with `simplifyDebts` on, leave and remove check the net balance, matching what the UI shows. With it off, every pairwise balance must be settled. The member-balances endpoint follows the group's mode, so use it to explain a `MEMBER_UNSETTLED` refusal.
28. A member who left or was removed gets 403 from group detail at once (membership is checked before the cache since Phase 3). The user-channel event is still the fastest signal.
29. Group delete is refused with 409 `GROUP_UNSETTLED` until every balance is settled, and publishes `GROUP_DELETED`. Once it goes through it is irreversible on live data: still ask for confirmation.
30. Rows with `isFormerMember: true` belong to someone who left. Show their name with a "left" marker; you can record a payment to or from them up to the amount shown (§2.2E), but you can't edit or delete an expense that involves them (409 `EXPENSE_HAS_FORMER_MEMBER`), and simplify can't be turned off while they have a balance (409 `FORMER_MEMBER_BALANCES`).

### Guests and individual payments

31. Never show `@splitkaro.local` emails.
32. Guests have no UPI ID, so settling with a guest is always manual. Another member's `upiId` is null unless you currently owe them and they have acted in the group; treat null as "pay manually".
33. Individual payments may include only your own solo guests, you must stay a participant on every create and edit, and someone other than the payer must be in it.
34. The "Individual Payments" entry disappears from the group list once everything is settled; keep a route to `/api/groups/solo-transactions`.
35. Settlement shapes differ: group settlements have `payer`/`receiver` `{id, name, isPlaceholder}`, the individual POST returns `{id, name}`. Neither has an email.
    - In Individual Payments, a payment you neither paid nor added shows only your own split; offer **edit and delete** only when `canManage` is true (Phase 7).

### Realtime and cache

36. Listen for the named events (`update`, `connected`, `ping`, `reauth`), not `message`. Handle the "reconnect later" frame (a `retry:` line and a comment, then close) by waiting before reconnecting.
37. After every reconnect, refetch everything on screen.
38. The stream subscribes and unsubscribes by itself on `MEMBER_ADDED`, `GROUP_CREATED` (Phase 9), `MEMBER_LEFT`, `MEMBER_REMOVED` and `GROUP_DELETED` on your user channel, so no reconnect is needed after creating a group.
39. Individual-payment events have no `groupId`; map them to `["group","solo-transactions"]` yourself.
40. Personal data and bot-created personal transactions emit no events. Refetch on app focus. (Bot-created group expenses publish `EXPENSE_ADDED` since Phase 4.)

### Platform

41. The access token is opaque: use `accessTokenExpiresAt`.
42. Keep UI preferences on the device (AsyncStorage): language, theme, accent, the include-group toggle, and the pending payment. Store tokens in `expo-secure-store`.
43. UPI IDs are PII: don't log them, and mask them in lists.
44. Replace the web's `alert()` calls with in-app UI.
45. The web shows "SplitSmart AI" on `/login` and `/about`. Use "SplitKaro AI" everywhere.

---

## 8. Open questions

These were found by reading the code and have **not been verified at runtime**. Before fixing one, reproduce it against the local test DB. The phase that owns each question is in PHASES.md.

**Q1.** Live-data rollout: the `MobileSession` migration (20261016000000_add_mobile_sessions, additive) is not on Supabase. Until it is deployed, sign-in and refresh against production return 500. Does Vercel Preview share the production DATABASE_URL? `build:vercel` runs `prisma migrate deploy` on every deployment, so pushing this branch could migrate live data. Who decides when it ships?

**Q2. Resolved in Phase 1:** dev login now needs `ALLOW_DEV_LOGIN=1` and a local `DATABASE_URL` host on both web and mobile, and no longer renames existing users. The seed script refuses non-local DB and Redis hosts. Original question: Dev login is enabled whenever NODE_ENV is not production. A local `next dev` on the default .env (live Supabase) lets anyone who can reach it sign in as any email with the default password 'password', creates missing users, and renames existing users to their email local part. Should dev login also need an explicit opt-in env flag, and should seed-test-users.mjs refuse non-local DB hosts?

**Q3. Resolved in Phase 3:** group parse now checks auth first, returns 400 `Invalid request body` for bad JSON, requires membership (403), caps the message at 1000 characters, shares a 20/min and 300/day per-user limit with personal parse, and sends Gemini only display names and opaque handles. Original question: POST /api/groups/:groupId/parse has no membership check, no length cap and no rate limit. It sends member names (or email local parts) to Gemini and returns member userIds to any signed-in caller. Malformed JSON gives 500 before the auth check. Should this be fixed before the app ships?

**Q4. Resolved in Phase 3:** group detail checks membership before the cache; leave and remove clear the departed member's keys (detail key included) before publishing, and group delete clears every member's keys after the commit. Original question: Membership exits and the cache. POST /leave clears no cache, and GET /api/groups/:groupId serves the cache before checking membership. Removal never clears the removed member's `group:<gid>:<uid>` key. A member who left or was removed can read full detail, including UPI IDs, for up to 120 s. Fix both before launch?

**Q5. Resolved in Phase 4 (decided: fixed in place):** both legacy routes now use the same service, validation, group lock, idempotency key, cache clear and event as `POST /api/expenses` / `POST /api/settlements`, and the expense route keeps `transactionDate`. Original question: POST /api/groups/:groupId/expenses and /settlements publish events but never invalidate caches. The web's guest settle-up uses the settlements route today. Fix server-side, or deprecate the routes and switch the web to POST /api/settlements? Mobile will avoid them either way.

**Q6. Resolved in Phase 4:** every Redis call is bounded (500 ms per operation, 2 s to connect, no offline queue, 5 s fail-fast after a timeout); publishing, caches and rate limits fail open, so a saved write is never a 500 and nothing hangs; `/api/events` answers a retry frame; create POSTs accept an `Idempotency-Key` (24 h, fail-open). Original question: Realtime publish runs after the DB commit with no try/catch or timeout. A Redis error turns a saved write into a 500 (no longer a 400 since Phase 3), and a Redis outage hangs mutations, cached GETs and /api/events. Nothing is idempotent. Add bounded timeouts and fail-open publishing (like rate-limit.ts), and an idempotency key for POSTs?

**Q7. Resolved in Phase 4 (decided):** leave and remove check the net balance when simplifyDebts is on and every pairwise balance when off, over the full ledger including former members, with a 1-paisa threshold; the refusal keeps its 400 message and adds `code: "MEMBER_UNSETTLED"`. Original question: With simplifyDebts on, leave and remove-member still use pairwise balances, so a member can be blocked while the simplified view shows them settled. Should the exit check (`ensureUserCanExitGroup` then, `assertCanExitGroup` in `src/lib/group-ledger.ts` now) use net balances when simplifyDebts is true?

**Q8. Resolved in Phase 4 (decided):** delete is refused with 409 `GROUP_UNSETTLED` until every full-ledger balance is settled; it runs under an exclusive group lock, deletes expenses and settlements before the group and detaches guests still referenced elsewhere (no FK failure), and publishes `GROUP_DELETED` to the group and to every member. Non-members get 404. Original question: Group delete has no unsettled-balance guard and publishes no event. It may also fail with an FK error when guests have splits or settlements: ExpenseSplit and Settlement user FKs are ON DELETE RESTRICT while guest users cascade from Group. Not verified at runtime. Should mobile hide delete until the queued guard ships, and should a group event be published?

**Q9. Resolved in Phase 3 (decided):** guests can't be made admins (400) and no longer count toward the admin or member guards; add-by-email stays open to any member but is blocked on archived groups (also under a row lock against a concurrent archive); archived groups keep accepting expenses and settlements by decision. Original question: Server-side permission gaps. Guests can be promoted to ADMIN. Adding by email is open to any member and ignores archived groups (guest adds are admin-only and archive-aware). Archived groups still accept expenses and settlements. Are these intended?

**Q10. Resolved in Phase 4:** one validation module (`src/lib/validation.ts`, §1.9) covers amounts (paise, ₹10 crore cap, strict strings), splits (duplicates, negatives, ±0.10, reconciliation), text (cleaning, 200/100-character caps), dates (strict formats, 2000-01-01 to one year ahead), personal `type` and boolean flags; PUT keeps an omitted category. Original question: Validation gaps the client must cover. Group splits allow NaN, negative and duplicate users. Since Phase 3 the individual-payment `amount` must be > 0 and a whitespace-only group rename is ignored, but `parseFloat` still stores `"100abc"` as 100. PUT re-infers category when it is omitted. Group names have no length cap. Fix server-side before launch, or rely on mobile-only guards?

**Q11. Resolved in Phase 4:** individual-payment POST, PUT and DELETE clear caches for, and notify, you, the payer, and the old and new split users. Original question: Individual-payment fan-out. POST misses the payer when the payer is neither the caller nor in splits: no event and no cache clear. (PUT now notifies old and new participants, fixed in Phase 3.) Fix?

**Q12. Resolved in Phase 4:** the feed filters individual-payment activity by participant in the database (Json path filters on `metadata`, no migration); new EXPENSE_EDITED/DELETED rows carry participant metadata, and `participantIds` is never returned. Legacy edited/deleted rows stay actor-only, and the filter is not index-backed (Q32). Original question: /api/activities only scans the 50 most recent platform-wide solo activities, so a user's individual-payment history drops out as usage grows. Individual EXPENSE_EDITED and EXPENSE_DELETED rows carry no participant metadata. Should the activity query filter by participant server-side?

**Q13. Resolved in Phase 4:** personal DELETE always clears caches; batch create is capped at 100 items, atomic and idempotent with a key; summary and insights keys carry a per-user generation counter that personal writes and group mutations bump. Original question: Personal-finance gaps. DELETE clears caches only when ?transactionDate= is sent. Batch create validates every item first (Phase 3) but is not atomic against a DB failure and has no idempotency. Insights are not cleared by group mutations. (Raw error text as 400 was fixed in Phase 3.) None of these needs a migration. Fix before launch?

**Q14. Resolved in Phase 8 (2026-10-24, decided: match the web, with clear labels):** the server totals are unchanged. Home's overview numbers are personal-only (as on the web) and the app says so under Net Savings; the Personal tab follows its include-group switch and states which it is showing. Original question: Inconsistent totals. Overview personal totals exclude group splits, /api/personal/summary includes them by default, and insights always include them. analytics.groups.netBalance ignores settlements. Which numbers should mobile show, and should the server align them?

**Q15. Resolved in Phase 8 (2026-10-24, decided: optional month/year on the overview):** `GET /api/analytics/overview` takes optional `month`/`year` (§2.2G); the app sends its local month, and only the server's current month is cached. The summary, transactions and insights already took them. Original question: Month buckets and the summary's default month use the server's UTC clock. That is wrong for IST users near midnight and at month boundaries. (Since Phase 4 the AI parser's and the bots' "today" is the IST date.) Should the API accept a client timezone or local date?

**Q16. Resolved in Phase 3:** sign-in (web and mobile) never overwrites a non-blank stored name; `PUT /api/me` now clears the caches that show the user to others and publishes `PROFILE_UPDATED` / `MEMBER_UPDATED` when the name or UPI ID changes. Original question: Every Google sign-in overwrites a name set through PUT /api/me. PUT /api/me also clears no cache, so group-mates see a stale UPI ID or name for up to 120 to 300 s. Intended?

**Q17. Resolved in Phase 8 (2026-10-24, decided: no server change):** the app builds the sentence from `type` + `metadata` in the user's language (`mobile/src/lib/activity-text.ts`). Settlement and member rows carry only user ids, so a name the app can't resolve from `/api/friends` (a guest, someone outside your friends) falls back to the English `message`, as do legacy rows without metadata. Original question: Activity `message` is server-built English, with inconsistent currency (Rs vs ₹). Since Phase 3 a missing name is 'Someone' (not 'null' or an email), and MEMBER_ADDED carries `addedUserIds`/`addedUserNames`/`addedCount`. Live data also holds legacy metadata shapes (email rows served as `{ addedCount }`, placeholderName/placeholderId, EXPENSE_ADDED without splitUserIds). Should the server add structured actor/target fields so mobile can localise?

**Q18.** Live solo expenses that include group guests, other users' guests or duplicate split users will now reject PUT edits under the new solo-participants validation. Phase 4 adds two more legacy shapes that refuse edits: individual payments whose only participant is the payer (400), and group expenses that involve a former member (409 `EXPENSE_HAS_FORMER_MEMBER`, by decision). Should we size this with a read-only count on a Supabase snapshot or replica before deploying?

**Q19. Resolved in Phase 9 (2026-10-24, decided: small fix only):** `POST /api/groups` now sends `GROUP_CREATED` to the creator, whose stream subscribes at once. No `id:` lines or replay: the app refetches what's on screen after every reconnect. Redis is on the free plan (30 connections) and each open stream holds one; the app closes its stream when backgrounded, and sharing one subscriber per server instance is a Phase 11 item (done in Phase 11: §3.1 Cost). Original question: Realtime transport. Should the server add `id:` fields (for replay) and entity ids to payloads? (Since Phase 3 the stream follows MEMBER_ADDED/LEFT/REMOVED without a reconnect, and since Phase 4 GROUP_DELETED, sends `retry:` lines, re-validates every 60 s and picks up a group you create at the next tick.) Is /api/events without maxDuration intended, and is the Redis connection limit sized for one subscriber per open web or mobile stream? Does any developer's local .env point REDIS_URL at production Redis?

**Q20. Resolved in Phase 6 (2026-10-22, user: add cursor pagination):** `GET /api/groups/:id/summary` and `GET /api/groups/:id/feed` (§2.2C), read from the cached detail; the web is unchanged. The personal transactions list is still unpaged (Phase 8 sends month and year anyway). Original question: No endpoint paginates (group detail returns every expense, the transactions list without a month returns all history). Acceptable for launch, or should cursor pagination be added (additive and non-breaking) before Phase 6?

**Q21. Resolved in Phase 8 (2026-10-24, decided: device-local):** language, theme, accent and the include-group switch stay in AsyncStorage on each device; no migration. Original question: Should preferences (language, theme, accent, include-group toggle) stay device-local, which needs no DB change, or sync to the account, which needs an additive migration on live data?

**Q22. Resolved in Phase 10 (2026-10-25, decided: pre-filled on Android):** the app's Settle screen opens `upi://pay?pa=…&pn=…&am=…&cu=INR&tn=SplitKaro: <group>` (the web's `generateUpiLink`, copied to `mobile/src/lib/upi.ts`) with the amount from its field. Copy and Record stay visible, because some apps refuse pre-filled person-to-person payments. iOS opens PhonePe/Google Pay/Paytm bare, like the web. The web is unchanged (still bare `upi://pay`). Original question: Android UPI: keep the web's bare `upi://pay`, or use the existing but unused generateUpiLink with pa/pn/am/cu/tn pre-filled, as PHASES.md Phase 10 plans?

**Q23. Resolved in Phase 5 (decided: translate everything):** the app sends every user-visible string through the locale files, reusing the web's unused keys where they fit (drift is reviewed as each screen is built in Phases 6-8). `categories` now covers every expense and income enum. Original question: Translations: should native translate the screens the web hard-codes in English (groups, group detail, individual payment, UPI sheet, payment confirmation) using the unused groupDetail/groups/soloExpenseModal keys, which may have drifted from the UI? The `categories` namespace also has `utilities` instead of `bills` and no income categories.

**Q24. Resolved in Phase 5 (decided: fix in the app only):** owed to you is always emerald and what you owe is always rose in the app, never the accent or orange; the web keeps its current colours. Original question: Colours: fix the web inconsistencies in native ('You are owed' in emerald instead of text-primary; 'you owe' always rose instead of orange in two places), or match the web exactly?

**Q25. Resolved for now in Phase 8 (2026-10-24, decided: system browser):** the bots' https links open the website in the phone's browser, which asks for a web sign-in and a confirmation. An in-app confirm screen needs verified app links; revisit with deep links in Phase 9. Original question: Bot linking. Since Phase 3 the /link-telegram and /link-whatsapp pages are cookie-only confirmation pages, and the actual link is `POST /api/telegram/link` / `POST /api/whatsapp/link`, which accept a bearer token. Open the links in the system browser, or have the app handle the bot link with its own confirmation screen?

**Q26. Resolved in Phase 3 (decided: fail closed):** `POST /api/mobile/auth/google/nonce` issues a stateless HMAC-signed nonce (10 min, nothing stored); sign-in requires it in the token and marks it used with `SET NX` after the signature and `email_verified` checks, returning 503 only at sign-in when Redis is down. The same token sent twice now gives 200 then 401 (before: 200/200). Original question: Replay protection for mobile Google sign-in. A Google ID token stays valid for about an hour, and the server accepts it from anyone who presents it. Google recommends a nonce: the server issues a single-use value (Redis, short TTL), the app passes it to Credential Manager (the native module already supports this), and the server requires the token's `nonce` claim to match, then deletes it. The cost is that new mobile sign-ins fail while Redis is down. Add it before launch (Phase 3), and should it fail closed?

**Q27. Resolved in Phase 3:** web Google sign-in now refuses a profile without an email or without `email_verified === true` (redirect to `/login?error=EmailNotVerified`, shown localised). Accounts are still linked by email; keying on `sub` was not done. Original question: Web Google sign-in (NextAuth `jwt` callback in `src/lib/auth.ts`) links accounts by email without checking `email_verified`; the mobile route requires it. Google also says email is only authoritative for `@gmail.com` addresses or when `hd` is set, and recommends keying users on `sub`. Align the web check (Phase 3), and is email-based linking acceptable long term?

**Q28.** Size caps. Nothing caps a group's member count (registered or guests; only 25 per request) or the number of individual-payment guests a user can create. Group detail and the group list load full ledgers and every expense. Add caps, and at what numbers, or leave them unbounded for launch?

**Q29. Resolved in Phase 7 (2026-10-24):** only the payer or the receiver may record a group payment (403 `SETTLEMENT_NOT_PARTY`); with a guest on one side, the other side or an admin; between two guests, an admin (§2.2E). Original question: Third-party group settlements. Any current member can record a payment between two other members (and, since Phase 4, up to the shown balance with a former member). Intended, or should the recorder have to be the payer, the receiver or an admin?

**Q30.** (Unchanged by Phase 7: such rows have no `createdById` and no owner, so they stay locked.) Orphan guest-paid individual payments. Legacy individual payments paid by a guest whose `placeholderOwnerId` is null can't be edited or deleted by anyone (403, not 500). Fix with a data backfill on live data (needs approval) or a fallback rule (for example, the recorder acts as the payer)?

**Q31. Resolved in Phase 7 (2026-10-24):** `DELETE /api/settlements/:settlementId`, allowed for the recorder, the payer, the receiver, or an admin for a guest's side; allowed when one side has left (§2.2E). `Settlement.createdById` added (nullable). Original question: No settlement delete or undo. A mistaken settlement is fixed only by recording the reverse payment, and the former-member cap can block that when the mistake involved someone who left. Add a delete/undo route (with an Activity row and an event), and who may use it?

**Q32.** Activity filter performance. The individual-payment feed filter (Q12) uses Prisma Json path filters on `Activity.metadata` with no index, so it scans every `groupId = null` activity row. Fine at today's size; at scale it needs a GIN index on `metadata` or a participant table, either one a migration on live data. When?

**Q33. Resolved in Phase 7 (2026-10-24):** only the person who added an expense may edit or delete it (403 `EXPENSE_NOT_YOURS`, no admin override). Rows from before tracking count as added by the payer; a guest payer → group admins (group) or the guest's owner (individual); an adder who has left → the payer, then admins. `Expense.createdById` added (nullable); detail rows carry `canManage` (§2.2C/D). Original question: Who may edit or delete expenses. Any member can edit or delete any group expense among current members; individual payments are payer-only. A configurable setting (for example creator, payer or admins only) is planned and needs a schema change. Decide its options and default before the edit screens are built?
