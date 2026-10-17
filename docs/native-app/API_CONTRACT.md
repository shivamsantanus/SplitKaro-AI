# SplitKaro API contract for the native app

This describes the `expense-ai/` working tree on 2026-10-16, including uncommitted changes. All paths are relative to `expense-ai/`. If this document and the code disagree, the code is right; fix the document.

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
- **Nothing is idempotent.** Every test write against production creates a real row, and a retried POST creates a duplicate.
- **No other endpoint here needs a schema change.** The server fixes suggested in section 7 and in the open questions are code-only.

### 1.2 Tokens (`src/lib/mobile-auth-service.ts`, `src/lib/session.ts`)

**Access token**
- Lifetime: 15 minutes.
- Send it as `Authorization: Bearer <accessToken>` on every `/api/**` route, `/api/events` included.
- It is an encrypted NextAuth JWE, so it is **opaque to the client**. Schedule refreshes from `accessTokenExpiresAt`.
- It carries `sub`/`id`, `email`, `name` and `provider` as they were when the token was issued.

**Refresh token**
- Format: `<sessionId>.<256-bit secret>`. Treat it as **opaque**: store it and send it back unchanged.
- Expiry slides to 30 days on each refresh, with a hard cap of 180 days after the first sign-in.
- It **rotates on every refresh**.
  - Sending the previous token again within **5 minutes** returns the same successor. This covers a lost response or parallel refreshes.
  - After that window, sending **any** older token from the session, however many rotations back, **deletes the whole session** and returns 401. This is the stolen-token signal.
  - A forged token that carries a real session id gets 401 and deletes nothing.
- On a network error or 5xx from `/refresh`, keep the tokens and retry with the **same** refresh token. Sign out only on 401.

**How the bearer header is handled** (`session.ts:9-18`)
- A header matching `/^bearer(\s|$)/i` is authoritative, even when the token is invalid. There is no fallback to the cookie.
- A missing, expired or tampered token, or a dev token on a server where dev login is off (production, no `ALLOW_DEV_LOGIN=1`, or a non-local DB; see §1.1), all return `401 {"message":"Unauthorized"}`. The client cannot tell these apart.
- Client rule:
  1. Refresh once, then retry the request once.
  2. If the refresh returns 401, sign out locally.
  3. Keep one refresh in flight at a time and share it between callers.

**Revocation**
- Logout and `DELETE /api/mobile/auth/sessions` do **not** invalidate access tokens already issued (they last up to 15 minutes).
- They also do not close open SSE streams.

**Keys**
- Web cookies and bearer tokens derive different keys (salt `splitkaro.mobile-access-token`). Neither is accepted in place of the other.

### 1.3 How the server identifies the caller

- **Lookup by email.** Almost every route looks the caller up again by `session.user.email`, case-insensitively (`src/lib/users.ts:35-47`). It does not use the token's id.
  - If the token is valid but no user row matches, the route returns `404 {"message":"User not found"}`.
  - `PUT` and `DELETE /api/expenses/:id` return `401 Unauthorized` for that case instead.
  - Treat both as "account gone": sign out. Only do this where the 404 is about the caller: other routes (e.g. `/api/users/find`) reuse the text `User not found` for a looked-up user. The Phase 1 client signs out on it only for `GET /api/me` (`signOutIfUserMissing`).
- **Routes that use token claims instead:**
  - `POST /api/groups/:id/parse` uses `session.user.id`.
  - `GET /api/users/find` and `POST /api/personal/parse` do no user lookup.
  - The solo group detail uses the token's `name` for your own member entry.
- **Client ids are data, not identity.** Payer, receiver, split and member ids sent by the client are checked against membership. They never decide who the caller is.

### 1.4 Error body and status codes

**Error body**
- Every error body is `{ "message": string }`. CLAUDE.md says `{ error }`, but the code uses `message` everywhere.
- Exceptions:
  - The regex-fallback 400 of `POST /api/groups/:id/parse` is `{ "error": string }`.
  - `POST /api/mobile/auth/logout` returns `204` with no body.
  - A 500 from `GET /api/events` is Next.js's default error response, not JSON.
- Read errors as `body.message ?? body.error`.
- Server messages are English text. Map the known ones to i18n keys and show generic text for anything else.

| Status | Meaning |
|---|---|
| 200 | Reads, PUT, DELETE, PATCH, and the auth token responses (sign-in returns 200, not 201) |
| 201 | Created (groups, members, guests, expenses, settlements, personal transactions, solo guests) |
| 204 | `POST /api/mobile/auth/logout` |
| 400 | Validation failure. On some routes it also carries **raw JS, Prisma or Redis error text** (malformed JSON, wrong field types, failures after commit). Details are per endpoint. |
| 401 | No, invalid or expired token. Also: a bad Google token, wrong dev credentials, an expired refresh session, and expense PUT/DELETE when the user row is missing. |
| 403 | Not a member, not an admin, or not a participant. **`GET /api/groups/:id` returns 403 for a group that doesn't exist.** |
| 404 | `User not found` (account gone), or the entity is missing. `POST /leave` uses 404 for "You are not a member of this group". |
| 422 | `POST /api/personal/parse` found nothing |
| 429 | Auth rate limit (30 requests per 60 s per IP) |
| 500 | Generic failure. **Malformed JSON or a wrong field type also gives 500 on most group, expense and settlement routes.** |
| 503 | `POST /api/mobile/auth/google` could not fetch Google's keys |

### 1.5 Dates

- **Format:** every `DateTime` is an ISO-8601 UTC string with milliseconds (`"2026-10-16T00:00:00.000Z"`). Cached responses have exactly the same shape.
- **Sending `transactionDate`:** send the device's local date as `"YYYY-MM-DD"`, as the web does. The server stores it as UTC midnight of that date. Do not send a full local timestamp: in IST, `2026-10-01T01:00+05:30` is stored as 30 September.
- **Displaying `transactionDate`:** format with `timeZone: "UTC"`. Otherwise users west of UTC see the previous day.
- **Month buckets** use the server's time zone (UTC on Vercel) (`personal-transaction-service.ts:66-75`). Always send `month` (1-12) and `year` explicitly, taken from the device's local date.
- **Settlements** have only `createdAt`, which is set by the server. They cannot be backdated.
- **Expenses** have `transactionDate`, `createdAt` and `updatedAt`.

### 1.6 Money

- **Type:** every amount is a Prisma `Float` (double precision) and arrives as a JSON number. INR is implied; there is no currency field.
- **Storage:** the server stores exactly what it is sent and never rounds. Equal splits it generates itself are unrounded (`33.333333333333336`).
- **Rounding in balances:** some balance paths round to cents (`src/lib/debts.ts`) and others are raw float sums. Each field below says which. `|x| <= 0.01` means settled everywhere.
- **Display:** round as `roundCurrencyAmount`: `Math.round((v + Number.EPSILON) * 100) / 100`, then turn `-0` into `0`. Format as `₹` with `en-IN` grouping and 0-2 decimals (`src/lib/currency.ts`).
- **Sending:**
  - Send JSON **numbers** only. Numeric strings work on some paths and break on others.
  - Round to 2 decimal places before sending.
  - Make splits add up exactly to the amount by putting any leftover paise on one person. The server accepts a difference of up to ±0.10.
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
- `isPlaceholder` is returned only in group-detail `members[].user`, in the solo detail, and in the placeholder POST response. Elsewhere, detect a guest by the `@splitkaro.local` email suffix.

**The virtual group `"solo-transactions"`** ("Individual Payments")
- `GET /api/groups` lists it **only while you have non-zero individual balances**.
- `GET /api/groups/solo-transactions` always works.
- To create an individual payment, send `groupId: null`. Every other route treats `solo-transactions` as a group that doesn't exist:

| Route with `:groupId = solo-transactions` | Result |
|---|---|
| `PUT`/`DELETE /api/groups/:id`, `POST .../parse` | 404 `Group not found` |
| `POST .../leave` | 404 `You are not a member of this group` |
| `POST .../members` | 403 `You are not authorized to add members to this group` |
| `POST .../members/placeholder` | 403 `Only admins can add guest members` |
| `PATCH`/`DELETE .../members/:memberId` | 403 `Only admins can ...` |
| `GET .../balances`, `GET .../expenses`, `GET .../settlements` | 403 `You are not a member of this group` |
| `POST /api/expenses` or `/api/settlements` with `groupId: "solo-transactions"` | 403 `You are not a member of this group` |

### 1.8 Server cache and failure behaviour

**Server cache**
- Group, analytics, activity, friends, personal summary and insights GETs read through a Redis cache (TTLs in section 3.3).
- Most mutations clear the affected keys; some don't (section 7).
- Cache keys ignore extra query parameters, so a client cannot bypass a stale entry.

**Realtime publishing is not fail-open** (`src/lib/realtime.ts:122-145`)
- Publishing has no try/catch and runs **after** the DB commit. A Redis error at that point means the write was saved but the response reports a failure:
  - **400 carrying the Redis error text** on the group branches of `POST /api/expenses` and `POST /api/settlements`, and on the `POST /api/groups/:id/expenses` and `/settlements` routes;
  - **500** everywhere else.
- If Redis is unreachable, node-redis retries for ever and queues commands with no limit (`src/lib/redis.ts:19`). Cached GETs, mutations (after they commit) and `/api/events` all **hang** until the platform times them out.
- Only the auth rate limiter has a bound (500 ms, then it lets the request through).

**What the client must do**
- Set request timeouts: about 15 s in general, about 30 s for the AI endpoints.
- After a mutation times out, returns 5xx, or returns an unexpected 400, treat the outcome as **unknown**: refetch and reconcile before retrying.
- Never auto-retry a POST.
- Disable the submit button while a request is in flight.

---

## 2. Endpoints

### 2.1 Table

| Method | Path | Purpose | Success | Notes |
|---|---|---|---|---|
| POST | `/api/mobile/auth/google` | Exchange a Google ID token for tokens | 200 `AuthTokens` | Public; 30/min/IP |
| POST | `/api/mobile/auth/dev` | Dev login | 200 `AuthTokens` | 404 unless dev login is enabled (§1.1) |
| POST | `/api/mobile/auth/refresh` | Rotate the refresh token | 200 `AuthTokens` | No bearer needed |
| POST | `/api/mobile/auth/logout` | Revoke this device | 204 | Idempotent |
| DELETE | `/api/mobile/auth/sessions` | Revoke all devices | 200 `{revoked}` | |
| GET | `/api/me` | Profile | 200 `MeProfile` | |
| PUT | `/api/me` | Edit name / UPI ID | 200 `MeProfile` | Clears no cache |
| GET | `/api/friends` | People you share groups or payments with | 200 `Friend[]` | Cached 300 s |
| GET | `/api/users/find?email=` | Look up a registered user | 200 `UserRef` | Can return the caller |
| GET | `/api/groups[?archived=true]` | Group list with your balances | 200 `GroupSummary[]` | Cached 120 s; solo entry last |
| POST | `/api/groups` | Create a group | 201 `GroupRow` | No event |
| GET | `/api/groups/:groupId` | Group detail, or `solo-transactions` | 200 `GroupDetailResponse` | Cached 120 s / 300 s; **cache read before membership check** |
| PUT | `/api/groups/:groupId` | Rename, archive, simplify (admin) | 200 `GroupRow` | `GROUP_UPDATED` |
| DELETE | `/api/groups/:groupId` | Delete a group (admin) | 200 message | No event, **no balance guard** |
| POST | `/api/groups/:groupId/members` | Add registered users by email (any member) | 201 `AddMembersResponse` | `MEMBER_ADDED` |
| POST | `/api/groups/:groupId/members/placeholder` | Add guests (admin) | 201 `AddGuestsResponse` | At most 25 names, 60 chars each |
| PATCH | `/api/groups/:groupId/members/:memberId` | Change a role (admin) | 200 | `MEMBER_ROLE_UPDATED` |
| DELETE | `/api/groups/:groupId/members/:memberId` | Remove a member (admin) | 200 message | Member must be settled |
| GET | `/api/groups/:groupId/members/:memberId/balances` | One member's pairwise balances | 200 `{balances}` | Not cached |
| POST | `/api/groups/:groupId/leave` | Leave a group | 200 message | **Clears no cache** |
| POST | `/api/groups/:groupId/parse` | Text to expense draft (AI) | 200 `{suggestion}` | 400 uses `{error}` |
| POST | `/api/expenses` | Create a group or individual expense | 201 `ExpenseRow` | **Use this one** |
| PUT | `/api/expenses/:expenseId` | Edit an expense | 200 `ExpenseRow` | Always send `category` |
| DELETE | `/api/expenses/:expenseId` | Delete an expense | 200 message | |
| GET | `/api/groups/:groupId/expenses` | Group expenses with payer/split emails | 200 `GroupExpenseListItem[]` | Web doesn't use it |
| POST | `/api/groups/:groupId/expenses` | Old create route | 201 `ExpenseRow` | **Avoid** |
| POST | `/api/settlements` | Record a payment (group or individual) | 201 `GroupSettlement \| SoloSettlement` | **Use this one** |
| GET | `/api/groups/:groupId/settlements` | Group settlements | 200 `GroupSettlement[]` | |
| POST | `/api/groups/:groupId/settlements` | Old record route | 201 `GroupSettlement` | **Avoid** |
| GET | `/api/solo/guests` | Your individual-payment guests | 200 `{guests}` | |
| POST | `/api/solo/guests` | Create a guest | 201 `{guest}` | |
| GET | `/api/personal/transactions` | Transaction list | 200 | Always send month and year |
| POST | `/api/personal/transactions` | Create a transaction | 201 `PersonalTransaction` | |
| PUT | `/api/personal/transactions/:transactionId` | Full update | 200 `PersonalTransaction` | |
| DELETE | `/api/personal/transactions/:transactionId?transactionDate=` | Delete | 200 message | **Send `transactionDate`** |
| POST | `/api/personal/transactions/batch` | Create several | 201 `{transactions}` | **Not atomic** |
| GET | `/api/personal/summary` | Month summary | 200 `PersonalSummary` | Cached 120 s |
| GET | `/api/personal/insights` | AI insights | 200 `PersonalInsights` | Cached 3 h; slow |
| POST | `/api/personal/parse` | Text to transactions (AI); saves nothing | 200 `{expenses}` | 422 when nothing is found |
| GET | `/api/analytics/overview` | Home dashboard | 200 `AnalyticsOverview` | Cached 180 s |
| GET | `/api/analytics/groups` | Group spending analytics | 200 `GroupAnalytics` | Cached 180 s |
| GET | `/api/activities` | Activity feed (up to 30) | 200 `Activity[]` | Cached 60 s |
| GET | `/api/events` | Realtime SSE stream | 200 `text/event-stream` | See section 3 |

Not for the app:
- `/api/auth/[...nextauth]` (web cookie sign-in)
- `/api/telegram/webhook` and `/api/whatsapp/webhook`
- the pages `/link-telegram` and `/link-whatsapp`. They accept only the cookie session; open them in the system browser.

### 2.2 Endpoint details

Each entry gives errors **in the order the server checks them**. "Malformed JSON gives 500" means `req.json()` throws into the route's generic catch.

#### A. Auth (`src/app/api/mobile/auth/**`)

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
  - `email_verified === true` (the boolean; the string `"true"` is rejected).
- **Android tokens (Phase 2):** the app passes the **web** client ID (`GOOGLE_CLIENT_ID`) as Credential Manager's `serverClientId`, so `aud` is the web client and no Android client ID belongs in `GOOGLE_MOBILE_CLIENT_IDS`. `azp` is the Android OAuth client of whichever key signed the build, so it differs per build and is not checked. No `nonce` is required; the app's native module can pass one if the server starts issuing them (Q26).
- **200:** `AuthTokens`.
- **Errors:**
  1. 429 `Too many attempts, try again shortly`. Keyed by the first IP in `x-forwarded-for`.
  2. 400 `Invalid request body`
  3. 400 `idToken is required`
  4. 401 `Invalid Google sign-in token`
  5. 503 `Google sign-in is temporarily unavailable`
  6. 401 `Google account email is not verified`
  7. 500 `Something went wrong`. This also covers a missing client-id config and the missing `MobileSession` table.
- **Side effects:**
  - Upserts the User by email (case-insensitive; never matches a guest row) and **overwrites `name` with the Google profile name**. That undoes any rename made through `PUT /api/me`. A missing name falls back to the email's local part.
  - Parallel first sign-ins for one email (double tap, retry, web and app at once) share one User row. Before Phase 2 the losers got 500 (unique-email race in `upsertSignedInUser`, shared with web sign-in).
  - When an address has both a legacy mixed-case row and a lowercase row, the lowercase row wins and the other is left alone. Before Phase 2 the mixed-case row could be picked, and normalizing its email hit the unique index: 500 on every attempt, web included.
  - Creates a `MobileSession` row (only a SHA-256 hash of the refresh token is stored) and prunes this user's expired sessions.
- **Tested by** `expense-ai/scripts/e2e-google-auth.mjs` (46 checks, 47 with `GOOGLE_MOBILE_CLIENT_IDS` set), which signs its own tokens against a mocked Google key set; see "Local test database" in `PHASES.md`.

**`POST /api/mobile/auth/dev`** (`authorizeDevLogin` in `src/lib/auth.ts`)
- **Body:** `{ email: string; password: string; platform?; deviceName? }`.
- **Errors:**
  1. **404 `Not found` unless dev login is enabled**: `NODE_ENV` is not production, `ALLOW_DEV_LOGIN=1`, and `DATABASE_URL` is a local host (section 1.1). This is checked first.
  2. 429
  3. 400 `Invalid request body`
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
  - 400 `refreshToken is required`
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
- **Errors:** 400 `refreshToken is required`; 500.
- Clear local storage even if this call fails.

**`DELETE /api/mobile/auth/sessions`** (bearer or cookie)
- **200:** `{ revoked: number }`.
- **Errors:** 401; 404 `User not found`; 500.
- Revokes every app install, this one included. Access tokens stay valid for up to 15 minutes.

#### B. Profile and people

**`GET /api/me`** (`src/app/api/me/route.ts:8-27`)
- **200:** `{ id, name: string|null, email, upiId: string|null, createdAt }`.
- **Errors:** 401, 404, 500.
- `upiId` is PII: never log it.

**`PUT /api/me`** (`me/route.ts:29-71`)
- **Body:** `{ name?: string; upiId?: string }`.
- **Checks, in order, before the user lookup:**
  1. 400 `Nothing to update` when both fields are missing.
  2. 400 `Name cannot be empty` (blank after trimming). There is no length limit.
  3. 400 `Invalid UPI ID format (e.g. name@bank)`. The trimmed value must match `/^[\w.-]+@[\w.-]+$/`.
  4. **`upiId: ""` clears it** (stored as null).
  5. **`null` or a non-string value for either field, or malformed JSON, gives 500.**

  Then 404 if there is no user row.
- **200:** `MeProfile`.
- **No cache invalidation and no event.** Group-mates can see your old UPI ID or name for up to 120 s in group detail, 300 s in friends and 60 s in activities.
- Your access token keeps the old `name` until the next refresh, so update local user state from this response.

**`GET /api/friends`** (`src/app/api/friends/route.ts`)
- **200:** `Array<{ id, name: string|null, email, isPlaceholder?: false }>`.
- Contents: non-guest co-members of every group you are in (archived included), plus the real counterparties of your individual expenses and settlements. You are excluded.
- Entries found through individual payments carry an extra `isPlaceholder: false`. Ignore it.
- Order: insertion order, group members first. No pagination.
- Cached as `friends:<uid>` for 300 s.
- **Errors:** 401, 404, 500.

**`GET /api/users/find?email=`** (`src/app/api/users/find/route.ts`)
- The email is trimmed, lower-cased and matched case-insensitively. Guests are excluded. The format isn't checked.
- **200:** `{ id, name, email }`. **This can be you**: block adding yourself on the client.
- **Errors:** 401; 400 `Email is required`; 404 `User not found`; 500.
- No rate limit, so this endpoint reveals whether an email is registered.

#### C. Groups and membership

**`GET /api/groups[?archived=true]`** (`src/app/api/groups/route.ts:121-621`)
- `archived=true` returns **only** archived groups. Any other value returns only active groups.
- **200:** `GroupSummary[]`. Real groups come first, in no defined order; the solo entry is appended last.

  Real group:
  - `totalSpent`: raw sum of every expense in the group, including ones paid by ex-members.
  - `yourBalance`: raw float, not rounded; > 0 means you are owed overall. Counts current members only.
  - `debts`:
    - `simplifyDebts` true: greedy simplified transfers, as your slice, **rounded**.
    - `simplifyDebts` false: pairwise and **raw**.
    - Only entries with `|amount| > 0.01`. `name` falls back to email.
  - `members`: **2-letter upper-case initials strings**, guests included; `"??"` when there is no name.
  - `simplifyDebts`.

  Solo entry (`id: "solo-transactions"`, `name: "Individual Payments"`, `members: ["👤"]`, `isSolo: true`, no `simplifyDebts`):
  - Present only while some solo balance is above 0.01 in either direction. **It is added even when `archived=true`.**
  - `totalSpent` is every individual expense you paid, settled ones included.
  - `debts` are raw. `name` falls back to email, or to `"Unknown"` for a settlement-only counterparty.
- **Cache:** `groups:<uid>:active|archived`, 120 s.
- **Errors:** 401, 404, 500 `Failed to fetch groups`.
- No pagination: the route loads every split and settlement you are part of.

**`POST /api/groups`** (`groups/route.ts:56-119`)
- **Body:** `{ name: string }`, non-blank after trimming, stored trimmed. No length limit.
- **201:** `GroupRow`.
- **Errors:**
  1. 401
  2. 500 for malformed JSON or a non-string `name`
  3. 400 `Group name is required`
  4. 404
  5. 500 `Something went wrong`
- **Side effects:** in one transaction, creates the Group and a GroupMember with role ADMIN for you. Then `invalidateUserCaches(you)`.
- **No event and no Activity row.** Reconnect SSE afterwards so the stream picks up the new group's channel.
- The web's Trip/Home/Lunch type picker is UI only and is not sent.

**`GET /api/groups/:groupId`** (`groups/[groupId]/route.ts:10-330`)
- **Check order:**
  1. 401
  2. 404 `User not found`
  3. **Cache hit** on `group:<gid>:<uid>`: returns 200 **without checking membership**
  4. the solo branch
  5. 403 `You are not a member of this group`, **also returned for a group that doesn't exist**
  6. 404 `Group not found` (unreachable)
  7. 500 `Something went wrong`
- **200 for a real group:** `GroupDetail`
  - The raw Group fields.
  - `members[]`: `{ id, role, createdAt, groupId, userId, user: { id, name, email, upiId, isPlaceholder } }`. In no defined order; current members only; guests included; **`email` and `upiId` are PII**.
  - `expenses[]`: **all** of them, sorted by `transactionDate` desc, with no pagination. Each has the Expense fields plus `payer: { name }` and `splits[]: { id, amount, expenseId, userId, user: { name } }`. The payer may be an ex-member.
  - `settlements[]`: sorted by `createdAt` desc. Each has the Settlement fields plus `payer` and `receiver` as `{ id, name }`.
  - `debts[]`: your view (same rules as the list).
  - `groupDebts[]`: `{ fromUserId, fromName, toUserId, toName, amount }`, rounded to cents. Names fall back to `"Unknown User"`.
    - `simplifyDebts` on: the simplified transfers.
    - `simplifyDebts` off: every pair netted, from `buildPairwiseTransfers`.
  - **Expenses, splits and settlements that involve ex-members stay in the lists but drop out of every balance.**
- **200 for `solo-transactions`:** `SoloGroupDetail`.
  - Fields: `{ id, name, isSolo: true, simplifyDebts: false, members, expenses, settlements, debts }`.
  - `expenses` are sorted by **`createdAt`** desc. Payer and split users are `{ id, name, email, isPlaceholder }`.
  - `settlements` are unordered. Payer and receiver are `{ id, name, isPlaceholder }`, with **no email**.
  - `members[].user` changes shape depending on where the member was last seen:
    - Your fallback entry is `{ name: tokenName || "You", email }`.
    - Entries taken from settlements have no `email`.
  - `debts` are raw. A debt's `name` **can be missing from the JSON** when the counterparty has no name and was last seen in a settlement.
  - There is no `groupDebts`, `createdAt`, `isArchived`, `createdById`, `member.id` or `member.role`.
- **Cache:** `group:<gid>:<uid>`, 120 s; `group:solo-transactions:<uid>`, 300 s.
- **Web behaviour:** the web hook throws `NOT_FOUND` on 403 or 404 and navigates away (`src/hooks/queries/useGroupDetail.ts:5`).

**`PUT /api/groups/:groupId`** (`[groupId]/route.ts:381-482`)
- **Body (every field optional):**
  - `name`: applied if truthy, stored trimmed. **A whitespace-only name is saved as `""`.** A non-string gives 500.
  - `isArchived`: boolean.
  - `simplifyDebts`: boolean.
  - `{}` succeeds and still publishes the event.
- **Check order:**
  1. 401
  2. 404 `User not found`
  3. 404 `Group not found`
  4. 403 `You are not a member of this group`
  5. 403 `Only group admins can edit this group`
  6. 500 for malformed JSON
- **200:** `GroupRow`.
- **Side effects:**
  - Activity rows, in the same transaction:
    - `GROUP_RENAMED` with `{oldName, newName}`
    - `GROUP_ARCHIVED`, only when going from not archived to archived (un-archiving writes nothing)
    - `GROUP_SIMPLIFICATION_UPDATED` with `{simplifyDebts}`
  - After commit, `GROUP_UPDATED` is published in parallel with `invalidateGroupCaches`.
- **Errors:** 500 `Server error`.

**`DELETE /api/groups/:groupId`** (`[groupId]/route.ts:332-379`)
- **Check order:**
  1. 401
  2. 404 `User not found`
  3. 404 `Group not found`
  4. 403 `You are not a member of this group`
  5. 403 `Only group admins can delete this group`
- **200:** `{ message: "Group deleted successfully" }`. **Errors:** 500 `Server error`.
- **Side effects:**
  - `invalidateGroupCaches` runs first, then `group.delete`.
  - The database cascades the delete to members, expenses, splits, settlements, activities and the group's guest users.
- **No balance guard, no event, and no Activity row.** This permanently wipes a shared ledger. Other members find out through a 403 on their next fetch.
- **Possible FK failure (not verified):** `ExpenseSplit.userId` and `Settlement.payerId`/`receiverId` are `ON DELETE RESTRICT`, while guest users cascade from the group. Deleting a group whose guests have splits may fail with a 500.
- On mobile, put a strong confirmation in front of this action, or hide it until the server guard ships.

**`POST /api/groups/:groupId/members`** (`members/route.ts`)
- **Body:** `{ emails?: string[]; email?: string }`.
  - The two fields are merged, trimmed, lower-cased and de-duplicated. Non-strings and blanks are dropped silently.
  - There is no maximum count.
- **Who may call:** **any member**, not just admins. Archived groups are **not** blocked.
- **Check order:**
  1. 401
  2. 500 for malformed JSON
  3. 400 `At least one email is required`
  4. 404 `User not found`
  5. 403 `You are not authorized to add members to this group` (non-member or missing group)
  6. 404 when an email has no registered account:
     - one email: `<email> has not signed up yet.`
     - several: `These emails have not signed up yet: a, b`
  7. 400 when a user is already a member:
     - one: `<email> is already in this group`
     - several: `These users are already in this group: a, b`
- **All or nothing.**
- **201:** `{ addedCount, members: GroupMemberRow[] }`, with no nested `user`.
- **Side effects:**
  - One transaction creates the members and an Activity `MEMBER_ADDED` with `{addedUserEmails}`.
  - Then, in parallel:
    - `MEMBER_ADDED` to `user:<added>` for each added user, **with no groupId**;
    - `MEMBER_ADDED` to `group:<gid>`;
    - `invalidateGroupCaches`.
- **Edge cases:** a concurrent duplicate add hits the unique constraint and returns 500. A very long list can exceed the 5 s transaction timeout.

**`POST /api/groups/:groupId/members/placeholder`** (`members/placeholder/route.ts`)
- **Body:** `{ names: string[] }` or `{ name: string }`. `names` wins when it is an array.
  - Each name is trimmed and blanks are dropped. Names are **not** de-duplicated.
  - 1 to **25** names per request, each **60** characters or fewer.
  - Malformed JSON counts as an empty body and gives 400.
- **Check order:**
  1. 401
  2. 400 `At least one name is required`
  3. 400 `You can add at most 25 guests at once`
  4. 400 `Each name must be 60 characters or fewer`
  5. 404 `User not found`
  6. 403 `Only admins can add guest members`
  7. 404 `Group not found`
  8. 400 `Cannot add members to an archived group`
- **201:** `{ members: Array<GroupMemberRow & { user: { id, name, email, upiId: null, isPlaceholder: true } }>, addedCount }`, in the order the names were sent.
- **Side effects:**
  - One transaction (10 s wait, 20 s timeout) creates the guest Users, the GroupMembers, and an Activity `MEMBER_ADDED` with `{placeholderNames}`.
  - Then `MEMBER_ADDED` on `group:<gid>` and `invalidateGroupCaches`.

**`PATCH /api/groups/:groupId/members/:memberId`** (`members/[memberId]/route.ts:61-145`)
- **Body:** `{ role: "ADMIN" | "MEMBER" }`. Exact, case-sensitive.
- **Check order:**
  1. 401
  2. 500 for malformed JSON
  3. 400 `Invalid role`
  4. 404 `User not found`
  5. 403 `Only admins can change member roles`
  6. 404 `Member not found`
  7. If the role is unchanged: **200 with the existing membership plus `user: {id, name, email}`**, and no event.
  8. 400 `The group must have at least one admin.`
- **200:** `GroupMemberRow` (no `user`).
- **Side effects:**
  - Activity `MEMBER_ROLE_UPDATED` with `{memberId, role}`.
  - Then, in parallel: `MEMBER_ROLE_UPDATED` to `user:<memberId>` (with groupId) and to `group:<gid>`, plus `invalidateGroupCaches`.
- **Not prevented by the server:**
  - **A guest can be promoted to ADMIN.** Hide that option.
  - The admin count is read outside the transaction, so two admins demoting each other at once can leave the group with no admin.

**`DELETE /api/groups/:groupId/members/:memberId`** (`members/[memberId]/route.ts:147-236`)
- **Check order:**
  1. 401
  2. 404 `User not found`
  3. 403 `Only admins can remove members`
  4. 404 `Member not found`
  5. 400 `Use the leave action to remove yourself from the group.`
  6. 400 `The last member cannot be removed from the group.` (unreachable in practice)
  7. 400 `A member can only be removed after all of their balances in this group are settled.`
  8. 400 `Promote another member to admin before removing this admin.` (unreachable in practice)
- **The balance check is pairwise** and ignores `simplifyDebts` (see the trap in section 7).
- **200:** `{ message: "Member removed successfully" }`.
- **Side effects:**
  - Activity `MEMBER_REMOVED` with `{memberId}`.
  - Then, in parallel: `MEMBER_REMOVED` to `user:<memberId>` (with groupId) and to `group:<gid>`, plus `invalidateGroupCaches` and `invalidateUserCaches(memberId)`.
  - The removed member's own `group:<gid>:<memberId>` key is **not** cleared.
  - A guest's User row is kept.

**`GET /api/groups/:groupId/members/:memberId/balances`** (`members/[memberId]/balances/route.ts`)
- **Check order:**
  1. 401
  2. 404 `User not found`
  3. 403 `You are not a member of this group`
  4. 404 `Member not found in this group`
- **200:** `{ balances: Array<{ userId, name, amount }> }`.
  - From that member's point of view: `amount > 0` means the counterparty owes the member.
  - Raw floats, pairwise, current members only, `|amount| > 0.01`.
  - `name` is the name, else the email, else `""`.
- Not cached.
- Use it to explain why a leave or removal is blocked, and for the guest settle-up sheet.

**`POST /api/groups/:groupId/leave`** (`leave/route.ts`)
- No body.
- **Check order:**
  1. 401
  2. 404 `User not found`
  3. **404** `You are not a member of this group`
  4. 400 `You can only leave after all your balances in this group are settled.` (pairwise check)
  5. 400 `You are the last member. Delete the group instead of leaving it.`
  6. 400 `Promote another member to admin before leaving the group.`
- Guests count as members. A sole real admin with only guests left gets error 6.
- **200:** `{ message: "You left the group successfully" }`.
- **Side effects:** Activity `MEMBER_LEFT` (no metadata), then `MEMBER_LEFT` to `user:<you>` (with groupId) and to `group:<gid>`.
- **Clears no cache.** For up to 120 s, your group list still shows the group and the detail still returns 200 from cache. On mobile, remove the group locally.

**`POST /api/groups/:groupId/parse`** (`parse/route.ts:276-369`)
- **Body:** `{ message: string }`, non-blank. No length limit.
- **Check order:**
  1. **500 for malformed JSON, even without auth**, because the body is parsed in parallel with the auth check.
  2. 401
  3. 400 `Message is required`
  4. 404 `Group not found`
  5. **400 `{ "error": "Could not detect an amount. Please include a number, like 'paid 500 for dinner'." }`**, only on the regex fallback.
  6. 500 `Something went wrong parsing the message`
- **No membership check.** Any signed-in user can parse any group's text.
- **What is sent to Gemini:** each member's name (or the local part of their email) and their userId.
- **200:** `{ suggestion: { amount, description, paidByUserId, splitMode: "equal"|"custom", activeSplitMembers: string[], customSplits: Record<userId, number> } }`.
  - The AI path is tried first. It requires `amount > 0`, and filters ids to current members.
  - The regex fallback takes the first number in the text, which can be 0.
  - `customSplits` is **not** checked to add up to `amount`.
  - `activeSplitMembers` defaults to every member, guests included.
- No writes and no rate limit. The suggestion is a draft: validate it and let the user edit it before `POST /api/expenses`.

#### D. Expenses

**`POST /api/expenses`** (`src/app/api/expenses/route.ts`). The web uses this route for group **and** individual expenses, and mobile should too.

Common checks:
1. 401
2. 500 for malformed JSON
3. 400 `Missing required fields`. Returned when `amount` or `description` is falsy, **including `amount: 0`**.
4. 404 `User not found`

`category`:
- Optional. It is upper-cased and matched against the expense categories; unknown values and income categories become `OTHER`.
- If omitted, it is **inferred from the description** by keyword (`src/lib/expense-categories.ts`).

`transactionDate`: optional; defaults to now.

*Group branch* (truthy `groupId`), via `groupExpenseService.create` (`src/lib/group-expense-service.ts:85-192`):
- Errors, in order:
  1. 403 `You are not a member of this group` (also for a missing group)
  2. 400 with raw TypeError text when `description` is not a string
  3. 400 `Amount must be greater than 0` (must be finite and > 0)
  4. 400 `Description is required` (blank after trimming)
  5. 400 `Payer must be a member of this group` (`paidById` defaults to you; guests may pay)
  6. When `splits` is non-empty:
     - 400 `All split users must be members of this group`
     - 400 `Split amounts must equal the total expense amount` (more than 0.1 off)
- **Not checked:** negative, NaN or duplicate split rows.
- **No `splits`** means an equal split, `amount / n`, unrounded, across **all current members, guests included**.
- **Archived groups are not blocked.**
- **Any other `Error` after these checks gives 400 with its raw message.** That includes Prisma errors from a bad `transactionDate`, and a Redis publish failure **after the commit**.
- **201:** `ExpenseRow`, with no payer or splits.
- **Side effects:**
  - One transaction writes the Expense, its splits, and an Activity `EXPENSE_ADDED` with `{amount, description, category, splitUserIds, paidById}`.
  - Then `invalidateGroupCaches` (awaited), then `EXPENSE_ADDED` on `group:<gid>`.

*Individual branch* (`groupId` null, `""` or omitted). Validation is in `src/lib/solo-participants.ts:19-84`.
- `description` is **not trimmed**, so `"   "` passes. `paidById` defaults to you.
- Errors, in order:
  1. 400 `Splits are required for individual payments`
  2. 400 `Every split must name a participant`
  3. 400 `Split amounts must be valid, non-negative numbers` (0 is allowed)
  4. 400 `A participant can only appear once per payment`
  5. **403 `You must be part of an individual payment you create or edit`** (you must be the payer or a split user)
  6. 400 `One or more participants no longer exist`
  7. 400 `You can only include guests you created` (also excludes group guests)
  8. 400 `Split amounts must equal the total expense amount`
- Any registered user may be included; no friendship is required.
- **`amount` itself is never validated here:**
  - the string `"0"` with a zero split creates a ₹0 expense;
  - a non-numeric string becomes NaN and passes the tolerance check;
  - `"100abc"` is stored as 100.
- **201:** `ExpenseRow` with `groupId: null`.
- **Side effects:**
  - One transaction writes the Expense, its splits, and an Activity `EXPENSE_ADDED` (`groupId: null`, same metadata).
  - Then, for `[you, ...split users]`: `EXPENSE_ADDED` on `user:<id>` and `invalidateUserCaches(id)`.
  - **A payer who is neither you nor in `splits` gets no event and no cache clear.**
- Any other error gives 500 `Something went wrong`.

What the web sends for an individual payment (`src/components/ui/SoloExpenseModal.tsx:120-130`):
- `{ amount, description, category, groupId: null, transactionDate: "YYYY-MM-DD", splits: [{ userId: counterpartyId, amount }] }`.
- That means "they owe me the full amount". For a 50/50 split, put both people in `splits`.

**`PUT /api/expenses/:expenseId`** (`expenses/[expenseId]/route.ts:103-305`)
- **Body:** `{ amount, description, paidById?, splits?, category?, transactionDate? }`. Any `groupId` sent is ignored: an expense cannot move between groups.
- **Check order:**
  1. 401
  2. 500 `Server error` for malformed JSON
  3. 400 `Missing required fields`
  4. 404 `Expense not found` (checked before membership)
  5. 401 `Unauthorized` (no user row)
  6. **Group expense:** 403 `Forbidden` if you are not a member. **Any member can edit any expense.**
  7. **Individual expense:** 403 `Forbidden` if you are not the *stored* payer or a *stored* split user.
  8. **Group expense:** 400 `Payer must be a member of this group`. The payer is `paidById`, else the stored payer, so editing an expense whose payer has left fails unless you send a new payer.
  9. **Individual expense:** the *new* payer and splits run through the same checks as on create (403 or 400), followed by the 0.1 sum check.
  10. **Group expense with custom splits:**
      - The sum uses raw `+`, so **string amounts concatenate and fail**.
      - A `null` row gives 500.
      - 400 `All split users must be members of this group`; old splits naming people who have left cannot be sent back.
      - 400 for the sum.
  11. **Group expense with no splits:** equal split across current members.
- **`category` omitted means it is re-inferred from the description and overwrites the saved one. Always send it.**
- `transactionDate` is changed only when truthy.
- **200:** `ExpenseRow`.
- **Side effects:**
  - One transaction: update the expense, delete and recreate its splits, write an Activity **`EXPENSE_EDITED`** with `{description, amount, category}`.
  - Group expense: `invalidateGroupCaches`, then **`EXPENSE_UPDATED`** on `group:<gid>`.
  - Individual expense: `EXPENSE_UPDATED` and `invalidateUserCaches` for the new payer and split users. **People removed by the edit get no event and no cache clear.**
- No row versioning, so the last write wins. A concurrent delete makes this return 500.

**`DELETE /api/expenses/:expenseId`** (`expenses/[expenseId]/route.ts:10-101`)
- **Check order:**
  1. 401
  2. 404 `Expense not found`
  3. 401 `Unauthorized` (no user row)
  4. 403 `Forbidden` (group: not a member; individual: not the stored payer or a split user)
  5. 500 `Server error`
- **200:** `{ message: "Expense deleted successfully" }`.
- **Side effects:**
  - The Activity `EXPENSE_DELETED` (`{description, amount}`) is written **before and outside** the delete; the row survives the delete.
  - The splits cascade.
  - Group expense: `invalidateGroupCaches`, then `EXPENSE_DELETED` on `group:<gid>`.
  - Individual expense: `EXPENSE_DELETED` and `invalidateUserCaches` for the stored payer and split users.
- Any member can delete any group expense. There is no `GET /api/expenses/:id`.

**`GET /api/groups/:groupId/expenses`** (`group-expense-service.ts:39-83`)
- **200:** `GroupExpenseListItem[]`: Expense fields, `payer: {id, name, email}`, and `splits[]` with `user: {id, name, email}`.
- Sorted by **`createdAt`** desc. Not cached; no pagination.
- **No `isPlaceholder` field.**
- **Errors:** 401, 404, 403, 500.

**`POST /api/groups/:groupId/expenses`: avoid.** It uses the same service as the group branch above, but:
- it **drops `transactionDate`**;
- it has no `Missing required fields` pre-check, so a missing description returns raw TypeError text;
- **every** Error becomes a 400 carrying its raw message;
- it **does not invalidate caches**, so detail, list, analytics, activities and summaries stay stale for up to the TTL after its own event.

#### E. Settlements and solo guests

**`POST /api/settlements`** (`src/app/api/settlements/route.ts`)
- **Body:** `{ amount: number; payerId: string; receiverId: string; groupId?: string | null }`.
- **Common checks:**
  1. 401
  2. 500 for malformed JSON
  3. 400 `Missing required fields` (any of the three falsy, including amount 0)
  4. 404
- If `payerId` equals your id it is used as is. `receiverId` is never rewritten.

*Group branch* (truthy `groupId`), via `src/lib/group-settlement-service.ts:70-153`:
- Errors:
  - 403 `You are not a member of this group`
  - 400 `Amount must be greater than 0`
  - 400 `Payer and receiver are required`
  - 400 `Payer and receiver must be different users`
  - 400 `Payer and receiver must both be members of this group`
- **You don't have to be the payer or the receiver.** There is no check against the outstanding debt (overpaying flips the direction), and archived groups are not blocked.
- **201:** `GroupSettlement`, with `payer` and `receiver` as `{id, name, email}`.
- **Side effects:**
  - Activity `SETTLEMENT_ADDED`. Message: `... recorded a payment of Rs <amount> from X to Y`. Metadata `{amount, payerId, receiverId}`.
  - Then `invalidateGroupCaches`, then `SETTLEMENT_ADDED` on `group:<gid>`.
- Any later Error, including a Redis failure after commit, gives 400 with its raw message.

*Individual branch*, via `solo-participants.ts:89-121`:
- Errors:
  - 400 `Amount must be greater than 0`
  - 400 `Payer and receiver are required`
  - 400 `Payer and receiver must be different users`
  - **403** `You must be part of an individual payment you create or edit` (you must be the payer or the receiver)
  - 400 `One or more participants no longer exist`
  - 400 `You can only include guests you created`
- **201:** `SoloSettlement`, with `payer` and `receiver` as `{id, name}` only; **no email**.
- **Side effects:**
  - Activity `SETTLEMENT_ADDED`. Message: `<payer.name> paid ₹<amount> to <receiver.name>`, which prints `null` when a name is missing.
  - Then `SETTLEMENT_ADDED` and `invalidateUserCaches` for both people.
- Other errors give 500.

**Settlements can't be changed.** No route edits or deletes one; fix a mistake by recording the reverse payment.

**`GET /api/groups/:groupId/settlements`**
- **200:** `GroupSettlement[]`, sorted by `createdAt` desc. Not cached.
- **Errors:** 401, 404, 403, 500.

**`POST /api/groups/:groupId/settlements`: avoid.**
- Body `{ amount, payerId, receiverId }`, with the same service checks as above.
- **It does not invalidate caches.** The web's guest settle-up uses this route (`groups/[groupId]/page.tsx:932`), so its refetch can read data that is up to 120 s stale.
- Mobile should use `POST /api/settlements` with `groupId` instead.

**`GET /api/solo/guests`**
- **200:** `{ guests: Array<{ id, name }> }`: your solo guests, oldest first. There is no `isPlaceholder` field; they are all guests.
- **Errors:** 401, 404, 500.

**`POST /api/solo/guests`**
- **Body:** `{ name }`, trimmed, at most 60 UTF-16 code units.
- **Errors:**
  - 400 `A name is required` (also for malformed JSON or a non-string)
  - 400 `Name must be 60 characters or fewer`
- **201:** `{ guest: { id, name } }`.
- No de-duplication, no Activity, no event, no cache clear. There is no rename or delete endpoint.

#### F. Personal finance

These routes publish no realtime events. Write routes turn **any** Error into a 400 carrying `error.message`; that includes JSON SyntaxErrors, TypeErrors and Prisma errors.

**Row shapes in personal lists**
- `PersonalTransaction` (an own row): `{ id, description, category, type, amount, transactionDate, createdAt, updatedAt, ownerId }`.
- `DerivedGroupTransaction`: **read-only**, built from your share of a group expense (`personal-transaction-service.ts:105-118`). Fields: `{ id: "group-split:<ExpenseSplit.id>", description, category, type: "EXPENSE", amount (your share), transactionDate, source: "group", groupId, groupName, editable: false }`.
  - Derived rows include archived groups and groups you have left. They never include individual payments.
  - They have no expense id; link to the group with `groupId`.
  - PUT or DELETE on a `group-split:` id returns 404.

**`GET /api/personal/transactions`**
- **Query:**
  - `month`, `year`: parsed leniently with `parseInt`. The month filter applies only when **both** are given and non-zero. `month=13` rolls over into January.
  - `type`: `"INCOME"` or `"EXPENSE"`, exact case.
  - `includeGroup`: only `false` turns it off. Derived rows are never included when `type=INCOME`.
- **200:** own rows sorted by `transactionDate` desc, then `createdAt` desc. Once derived rows are merged in, the list is re-sorted by `transactionDate` only.
- **No pagination.** Leaving out `month`/`year` returns your entire history.
- Not cached. **Errors:** 401, 404, 500.

**`POST /api/personal/transactions`**
- **Body:** `{ amount, description, category?, type?, transactionDate? }`.
- **Errors:**
  1. 401
  2. 404
  3. 400 with SyntaxError text for malformed JSON
  4. 400 with raw TypeError text when `description` is not a string
  5. 400 `Amount must be greater than 0` (finite and > 0)
  6. 400 `Description is required`
  7. 400 `Transaction date is invalid`
- **Field rules:**
  - Any `type` other than `INCOME`/`EXPENSE` (exact case) silently becomes `EXPENSE`.
  - `category` is normalised against the list for that type; unknown or wrong-type values become `OTHER`/`OTHER_INCOME`. If omitted, it is inferred.
- **201:** `PersonalTransaction`.
- **Side effects:** clears `personal:summary:<uid>:*`, `personal:insights:<uid>:*` and `analytics:overview:<uid>`.

**`PUT /api/personal/transactions/:transactionId`**
- **Body:** the same fields as POST. **This is not a partial update**: `amount` and `description` are always required.
- Missing or invalid `type` keeps the old type. A falsy `transactionDate` keeps the old date.
- **Leaving out `category` re-infers it and overwrites the stored value.**
- **Check order:**
  1. 401
  2. 404
  3. 400 for malformed JSON
  4. 404 `Transaction not found` (also when the row belongs to someone else, or the id is `group-split:`)
  5. validation, as for POST
- **200:** `PersonalTransaction`. Clears the same caches as POST. The last write wins.

**`DELETE /api/personal/transactions/:transactionId?transactionDate=<date>`**
- **200:** `{ message: "Transaction deleted successfully" }`.
- **Errors:** 401; 404 `User not found`; 404 `Transaction not found`; 400 with raw Prisma text (for example two deletes racing).
- **Cache invalidation runs only when `transactionDate` is present and non-empty.** Without it, the deleted row stays visible for up to 120 s in the summary, 180 s in the overview and **3 h in insights**. Always send it, as the web does.

**`POST /api/personal/transactions/batch`**
- **Body:** `{ expenses: PersonalTransactionInput[] }`. Each item follows the POST rules. There is no limit on array size.
- **Errors:**
  1. **400 for malformed JSON, even without auth**, because the body is parsed before the auth check
  2. 401
  3. 400 `expenses array required`
  4. 404
  5. 400 with the **first** failing item's message
- **201:** `{ transactions: PersonalTransaction[] }`, in the order sent.
- **Not atomic.** It is `Promise.all` over separate creates, so a 400 can leave the valid items already saved, and retrying duplicates them. Validate every item on the client first, and never blindly resend the whole batch.

**`GET /api/personal/summary?month&year[&includeGroup=false]`**
- `month` and `year` **each default on their own** to the server's current UTC month or year. **`month=0` turns every "monthly" figure into a lifetime figure**, so never send 0.
- **200:** `PersonalSummary`:
  - `totals.income` and `totals.expense`, each `{ lifetimeAmount, lifetimeCount, monthlyAmount, monthlyCount }`. The expense side includes group split shares when `includeGroup` is on.
  - `totals.net`: `{ lifetimeAmount, monthlyAmount }`.
  - `totals.savingsRate`: a **fraction**, which can be negative; 0 when there is no monthly income.
  - `totals.month`, `totals.year`.
  - `expenseByCategory` and `incomeByCategory`: `[{ category, amount, count, label }]` for the month only, sorted by amount desc. `label` is English. `incomeByCategory` is not merged, so legacy mixed-case rows can produce duplicate categories.
  - `monthlySummary`: always 6 entries, **oldest first**, ending at the target month: `[{ month: "YYYY-MM", income, expense, net }]`.
  - `recentTransactions`: the 8 most recent of **all time** (not filtered by month), own and derived rows merged.
- No rounding anywhere.
- **Cache:** `personal:summary:<uid>:<year|all>:<month|all>:<g1|g0>`, 120 s.

**`GET /api/personal/insights?month&year`**
- There is no `includeGroup` parameter; group shares are **always** included.
- **200:** `{ summary: string, insights: Array<{ text, tone: "positive"|"neutral"|"watch" }>, empty: boolean }`, with at most 4 insights in English.
  - `empty: true` means nothing was recorded that month, and no AI call was made.
  - `empty: false` with `insights: []` means the AI failed. The route still returns 200, doesn't cache the result, and a retry tries again.
- **Cache:** 3 h, only when there are insights. Group mutations **don't** clear it.
- Slow, because it waits on Gemini.

**`POST /api/personal/parse`** (saves nothing)
- **Body:** `{ text: string }`. No length limit; the web caps typed input at 3000 characters.
- **Errors:**
  1. **500 for malformed JSON, even without auth**
  2. 401
  3. 400 `Text is required`
  4. **422 `Nothing detected. Try speaking more clearly.`**
  5. 500 for a non-string `text` or an AI failure
- **200:** `{ expenses: Array<{ description, amount (> 0), category (normalised), type, transactionDate: string }> }`.
  - `transactionDate` is meant to be `YYYY-MM-DD` but is not validated.
  - "today" and "yesterday" are **UTC** dates, so an IST user between midnight and 05:29 gets yesterday.
- Next step: let the user review and edit the items, then send them to `/batch`.

#### G. Analytics and activity

**`GET /api/analytics/overview`**
- **200:** `AnalyticsOverview`.
  - `personal`: `{ thisMonthAmount, thisMonthCount, lifetimeAmount, lifetimeCount, incomeMonthly, netMonthly, savingsRate, topCategories (at most 3, with label), recentTransactions (at most 5 own rows) }`.
    - Computed for the server's current UTC month **without group split shares**. `/api/personal/summary` includes them by default, so the two "spent this month" numbers differ for anyone in a group.
  - `groups`: `{ totalPaid, totalOwed, netBalance, expenseCount, topGroups (at most 3), recentExpenses (at most 5), recentActivity (at most 5) }`.
- **Cache:** `analytics:overview:<uid>`, 180 s. **Errors:** 401, 404, 500.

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
  - `recentActivity`: those 8 expenses plus your 8 latest group settlements, merged and sorted by `createdAt` desc. Each is `{ type: "EXPENSE", ... }` or `{ type: "SETTLEMENT", id, amount, createdAt, group, payer: {id, name, email}, receiver: {id, name, email} }`.
- Individual payments are not counted anywhere here.
- **Cache:** 180 s.

**`GET /api/activities`** (`src/app/api/activities/route.ts`)
- **200:** up to 30 rows, newest first, de-duplicated: `{ id, type, message, metadata, createdAt, userId (the actor), groupId|null, user: { name, email }, group: { name } | null }`.
- **Sources:**
  - The 30 latest activities from groups you are in **now**. Archived groups are included; groups you left are not.
  - From **the 50 latest `groupId = null` activities across the whole platform**, the ones where you are the actor, or appear in `metadata.splitUserIds`, `payerId` or `receiverId`. **As usage grows, your individual activity drops out.**
  - Individual `EXPENSE_EDITED` and `EXPENSE_DELETED` rows have no participant metadata, so only the actor sees them.
- **`type` values and their `metadata`:**

  | type | metadata |
  |---|---|
  | `EXPENSE_ADDED` | `{ amount, description, category, splitUserIds, paidById }`. Legacy rows: `{ amount, description }` only. |
  | `EXPENSE_EDITED` | `{ description, amount, category }`. Legacy rows: no `category`. |
  | `EXPENSE_DELETED` | `{ description, amount }` |
  | `SETTLEMENT_ADDED` | `{ amount, payerId, receiverId }` |
  | `MEMBER_ADDED` | `{ addedUserEmails }` or `{ placeholderNames }`. Legacy rows: `{ addedUserEmail }` or `{ placeholderName, placeholderId }`. |
  | `MEMBER_REMOVED` | `{ memberId }` (a userId) |
  | `MEMBER_ROLE_UPDATED` | `{ memberId, role }` |
  | `MEMBER_LEFT` | `null` |
  | `GROUP_RENAMED` | `{ oldName, newName }` |
  | `GROUP_ARCHIVED` | `null` |
  | `GROUP_SIMPLIFICATION_UPDATED` | `{ simplifyDebts }` |

  There is no `GROUP_CREATED` type.
- `message` is pre-built **English** text containing names, or emails when a name is null. Currency in it is inconsistent: `Rs` from groups, `₹` from individual payments. To localise, build text from `type` and `metadata`, and fall back to `message`.
- **Cache:** `activities:<uid>`, 60 s.

---

## 3. Realtime

### 3.1 Stream: `GET /api/events` (`src/app/api/events/route.ts`, `src/lib/realtime.ts`)

**Request and responses**
- **Auth:** the bearer header only; a query-string token is not supported.
- **Responses:**
  - 200: `Content-Type: text/event-stream`, `Cache-Control: no-cache, no-transform`.
  - 401 `{"message":"Unauthorized"}`.
  - 404 `{"message":"User not found"}`.
  - 500: Next.js's default body.
  - **A hang with no headers** if Redis is unreachable.

**Wire format**
- Each message is `event: <name>\ndata: <one-line JSON>\n\n`.
- There are no `id:` lines, `retry:` lines or comments.
- Only three event names exist; **nothing is ever sent on the default `message` event**:
  - `connected`: `{"ok":true}`. Sent once, **after** SUBSCRIBE finishes. Treat this, not the HTTP 200, as "subscribed".
  - `update`: a `RealtimeUpdatePayload`.
  - `ping`: `{"timestamp": ISO}` every 15 s. The first one arrives about 15 s after connecting.

**Channels**
- The stream subscribes to `user:<you>` plus `group:<id>` for every group you belong to **when it connects**. That set is fixed for the life of the connection.
- Groups you create or join afterwards stay silent until you reconnect.
- Groups you leave or are removed from keep sending until you reconnect.

**Lifecycle**
- No replay: events published while you are disconnected are lost.
- Auth is checked only at connect, so a stream outlives its access token, logout and session revocation.
- No `maxDuration` is exported, so expect the platform to end the stream periodically.

**Cost**
- Each connect runs 2 Prisma reads.
- Each open stream holds one dedicated Redis connection.

**React Native client**
- Use an SSE library that can send headers and register named events (for example `react-native-sse`), or `expo/fetch` streaming with a small parser: split on `\n\n` and read the `event: ` / `data: ` lines.
- **Status handling:**
  - 401: refresh the token, then open a new connection. Headers are fixed per connection.
  - 404: sign out.
  - 5xx, or a response that isn't `text/event-stream`: back off.
- **Watchdogs:**
  - abort if `connected` hasn't arrived within about 10 s (this catches the Redis hang);
  - reconnect if no bytes arrive for about 40 s.
- **Backoff:** exponential with jitter, about 1 s up to 30 s.
- **When to open and close:**
  - Close the stream when the app is backgrounded and on logout.
  - Reopen it when the app becomes active or the network comes back.
- **After every `connected`:** invalidate every query on screen, because missed events are not replayed.
- **Coalescing:** batch invalidations for about 300-500 ms. Some routes publish in parallel with cache invalidation, and member events arrive twice (see below).

### 3.2 Events

**Payload shapes** (`realtime.ts:4-9,122-145`)
- On a group channel: `{ "type", "groupId", "timestamp" }`.
- On a user channel: `{ "type", "userId", "timestamp" }`. `userId` is the **recipient**, not the actor. Three event types also add `groupId`, as the table shows.
- Payloads carry no entity ids or amounts: refetch.
- **Your own mutations echo back to you.**

| `type` | Channel / payload | Fired by | Server cache cleared | Mobile should invalidate |
|---|---|---|---|---|
| `EXPENSE_ADDED` | `group:<gid>` `{type, groupId}` | `POST /api/expenses` with a group | `invalidateGroupCaches`, awaited before the publish | `["group",gid]`, `["groups"]`, `["analytics"]`, `["activities"]`, `["personal"]` |
| `EXPENSE_ADDED` | `group:<gid>` | `POST /api/groups/:id/expenses` | **none** | same as above |
| `EXPENSE_ADDED` | `user:<uid>` `{type, userId}`, sent to you and each split user (**not** a payer who is neither) | `POST /api/expenses`, individual | `invalidateUserCaches`, in parallel | `["group","solo-transactions"]`, `["groups"]`, `["analytics"]`, `["activities"]`, `["friends"]` |
| `EXPENSE_UPDATED` | `group:<gid>` | `PUT /api/expenses/:id`, group (stored as Activity `EXPENSE_EDITED`) | group caches, before the publish | like group `EXPENSE_ADDED` |
| `EXPENSE_UPDATED` | `user:<uid>`, sent to the new payer and new split users only | `PUT /api/expenses/:id`, individual | user caches, in parallel | like individual `EXPENSE_ADDED` |
| `EXPENSE_DELETED` | `group:<gid>` | `DELETE /api/expenses/:id`, group | group caches, before the publish | like group `EXPENSE_ADDED` |
| `EXPENSE_DELETED` | `user:<uid>`, sent to the stored payer and split users | `DELETE /api/expenses/:id`, individual | user caches, in parallel | like individual `EXPENSE_ADDED` |
| `SETTLEMENT_ADDED` | `group:<gid>` | `POST /api/settlements` with a group | group caches, before the publish | `["group",gid]`, `["groups"]`, `["analytics"]`, `["activities"]`, the member balances |
| `SETTLEMENT_ADDED` | `group:<gid>` | `POST /api/groups/:id/settlements` | **none** | same as above |
| `SETTLEMENT_ADDED` | `user:<uid>`, sent to the payer and the receiver | `POST /api/settlements`, individual | user caches, in parallel | `["group","solo-transactions"]`, `["groups"]`, `["analytics"]`, `["activities"]` |
| `GROUP_UPDATED` | `group:<gid>`. Fires even when nothing changed. | `PUT /api/groups/:id` | group caches, in parallel | `["group",gid]`, `["groups"]`, `["activities"]`, `["analytics"]` |
| `MEMBER_ADDED` | `user:<added>` `{type, userId}`, **no groupId**; plus `group:<gid>` | `POST .../members` | group caches, in parallel | `["groups"]`, `["group",gid]`, `["friends"]`, `["activities"]`. **On the user channel, reconnect SSE.** |
| `MEMBER_ADDED` | `group:<gid>` only | `POST .../members/placeholder` | group caches, in parallel | `["group",gid]`, `["groups"]`, `["activities"]` |
| `MEMBER_ROLE_UPDATED` | `user:<target>` `{type, userId, groupId}`; plus `group:<gid>`. Not sent when the role is unchanged. | `PATCH .../members/:memberId` | group caches, in parallel | `["group",gid]`, `["activities"]` |
| `MEMBER_REMOVED` | `user:<target>` with groupId; plus `group:<gid>` | `DELETE .../members/:memberId` | group caches plus the target's user caches (but not the target's detail key) | Others: `["group",gid]`, `["groups"]`, `["friends"]`, `["activities"]`. **If `userId` is you:** drop `["group",gid]`, leave that screen, invalidate `["groups"]`, `["analytics"]`, `["personal"]`, reconnect SSE. |
| `MEMBER_LEFT` | `user:<self>` with groupId; plus `group:<gid>` | `POST .../leave` | **none** | same as `MEMBER_REMOVED` |

**Mutations that publish nothing:**
- `POST /api/groups` (create)
- `DELETE /api/groups/:id`
- `PUT /api/me`
- every personal-transaction route
- `POST /api/solo/guests`
- the Telegram and WhatsApp bots. They clear caches but publish nothing.
- auth routes

Because of these, refetch on app focus.

**Mobile mapping compared with the web**
- **How the web reacts** (`src/hooks/useRealtimeInvalidation.ts`):
  - It ignores `type`.
  - When the payload has `groupId`, it invalidates `["group",gid]`, `["groups"]`, `["analytics"]` and `["activities"]`.
  - Otherwise it invalidates `["groups"]`, `["analytics"]` and `["activities"]`.
- **What the web misses**, which mobile should add:
  - `["group","solo-transactions"]` on user-only events;
  - `["friends"]` on member and individual-payment events;
  - `["personal"]` on expense events (summaries include group shares);
  - an SSE reconnect on `MEMBER_ADDED` and after creating a group.

### 3.3 Server cache keys (`src/lib/cache-invalidation.ts`)

| Key | Written by | TTL | Cleared by |
|---|---|---|---|
| `groups:<uid>:active` / `:archived` | `GET /api/groups` | 120 s | user, group |
| `group:<gid>:<uid>` | `GET /api/groups/:gid` | 120 s | group (current members only) |
| `group:solo-transactions:<uid>` | `GET /api/groups/solo-transactions` | 300 s | user, group |
| `analytics:overview:<uid>` | overview | 180 s | user, group, personal |
| `analytics:groups:<uid>` | group analytics | 180 s | user, group |
| `activities:<uid>` | activities | 60 s | user, group |
| `friends:<uid>` | friends | 300 s | user, group |
| `personal:summary:<uid>:<y>:<m>:<g>` | summary | 120 s | user, group, personal (pattern) |
| `personal:insights:<uid>:<y>:<m>` | insights | 3 h | personal only |

What each helper clears:
- **user** = `invalidateUserCaches`.
- **group** = `invalidateGroupCaches`: for each **current** member, that member's `group:<gid>:<uid>` key plus everything `invalidateUserCaches` clears.
- **personal** = `invalidatePersonalCaches`.
- All of them swallow errors. Pattern deletes use Redis `KEYS`.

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
- `["userLookup", email]` for `/api/users/find`; no caching needed

**What to invalidate after each mutation** (one helper; the web invalidates inconsistently):

| Mutation | Invalidate |
|---|---|
| Create group | `["groups"]`; then reconnect SSE |
| Update group | `["group",gid]`, `["groups"]`, `["activities"]` |
| Archive group | `["group",gid]`, `["groups"]` (both archived states) |
| Delete group, leave group | Remove `["group",gid]`; invalidate `["groups"]`, `["analytics"]`, `["activities"]`, `["friends"]`, `["personal"]`; reconnect SSE. The server list cache can stay stale for up to 120 s after leaving, so also remove the group locally. |
| Add members or guests | `["group",gid]`, `["groups"]`, `["friends"]`, `["activities"]` |
| Change role | `["group",gid]`, `["activities"]` |
| Remove member | `["group",gid]`, `["groups"]`, `["friends"]`, `["activities"]` |
| Group expense create, edit, delete | `["group",gid]`, `["groups"]`, `["analytics"]`, `["activities"]`, `["personal"]` |
| Individual expense create, edit, delete | `["group","solo-transactions"]`, `["groups"]`, `["analytics"]`, `["activities"]`, `["friends"]` |
| Group settlement | `["group",gid]`, `["group",gid,"balances"]`, `["groups"]`, `["analytics"]`, `["activities"]` |
| Individual settlement | `["group","solo-transactions"]`, `["groups"]`, `["analytics"]`, `["activities"]` |
| Create solo guest | `["soloGuests"]` |
| Personal create, edit, delete, batch | `["personal"]`, `["analytics","overview"]` |
| `PUT /api/me` | `["me"]`; update the local auth user |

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
  - Group cards: name, "Total spent", a balance badge (`|x| ≤ 0.01` shows Settled), up to 4 initials avatars plus "+N".
  - A collapsible "Spending Overview" that loads `["analytics","groups"]` and draws category bars.
- **Activity segment:** each row shows `message`, `group?.name ?? "Individual Payment"`, the date, and `metadata.amount`.
- **People segment:**
  - Built on the client: every group's `debts` summed per person; anyone with `|amount| ≤ 0.01` is dropped.
  - Each person gets chips:
    - "Individual · settle": opens "Record Payment", which sends `POST /api/settlements` with `groupId: null`. The payer is them when amount > 0, otherwise you.
    - "{group} · go": opens that group.
  - When the list is empty: "All settled up" and "Invite a new friend".

**Create group** [`/create-group`]
- A name field and a Trip/Home/Lunch/Other type picker. The type is UI only.

**Group detail** [`/groups/[groupId]`]
- **Header** in the primary colour: back, name, 3 initials, "N members". For real groups only: "+ add member" and settings.
- **Balances strip:** one chip per debt with `|amount| > 0.01`. Emerald means they owe you, rose means you owe them. Each chip has **Settle**.
- **"Who Owes Whom"** (collapsed): the `groupDebts` entries that don't involve you.
- **"Insights"** (collapsed), all computed on the client:
  - Group Total
  - My Share (sum of your splits, and its %)
  - I Paid, plus "₹X settled"
  - Net (sum of `debts`)
  - Top 5 categories
- **Feed:** expenses and settlements merged and sorted newest first by `transactionDate || createdAt`.
  - A settlement is a centred pill.
  - An expense card has a category icon tinted emerald (you paid), orange (you owe) or slate (not involved). It shows "You paid" or "Paid by X", the total, and on the right "+₹lent", "Settled" or "−₹share". Tapping it expands the split chips.
  - Edit and delete are shown to everyone; the server enforces permissions.
- **Chat bar** (real groups only): "+" opens the add-expense sheet; a mic; a text input that calls `POST .../parse` and pre-fills the sheet.
- **Add/edit expense sheet:**
  - Amount, description, date (local `YYYY-MM-DD`), category chips.
  - "Who paid?" chips. Omit `paidById` when it is you.
  - **Equal** split: member chips. **Custom** split: a ₹ input per person; the total must be within 0.1 of the amount.
  - When editing, treat saved splits as equal if every split is within 0.1 of `amount/n`.
  - The web sends unrounded `amount/n`. **Mobile should send 2-dp splits that add up exactly.**
  - Update optimistically, then refetch.
- **Settle:**
  - If they owe you: "Record Payment", pre-filled.
  - If you owe them: the UPI sheet. A guest, or someone with no UPI ID, gets a manual sheet instead (plus the toast "This user hasn't set up their UPI ID yet." for a non-guest).
  - Manual settle sends `POST /api/settlements`, with `groupId: null` in the solo group.
- **Add Member sheet:**
  - Friends (`["friends"]`) minus current members, multi-select, plus a typed email. Sends `POST .../members {emails}`.
  - Admins also get "Add Guests (no account)": queue names (max 60 characters), then `POST .../placeholder {names}`.
- **Settings sheet:**
  - Name and a "Simplify Payments" toggle (`PUT`).
  - A member list with You / Guest / role badges.
    - Admins can promote a member who is not an admin and **not a guest**.
    - Admins can remove others, after a confirmation that says balances must be settled.
  - Archive, "Delete Entire Group" and Leave are shown to everyone; the server rejects non-admins for the first two.
- **Manage Guest sheet** (admin taps remove on a guest):
  - Loads that guest's balances.
  - "Mark settled" records the settlement. Use `POST /api/settlements` with `groupId`, not the old route.
  - "Remove Guest" is enabled only once the guest's balances are empty.

**Individual Payments**
- The same detail screen with `isSolo`: no add-member, settings or chat bar. Settlements use `groupId: null`.

**Individual payment sheet** (SoloExpenseModal)
- Pick a friend chip or a solo-guest chip (amber), add a guest (`POST /api/solo/guests`), or type an email (`/api/users/find`; on 404 show "User not found by that email").
- Save with `POST /api/expenses` and `groupId: null`.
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
- **Delete:** a confirmation, then DELETE with `?transactionDate=`.
- **Floating menu:** voice note, paste message, add transaction.

**Transactions** [`/dashboard/personal/transactions`]
- Month stepper, an ALL/INCOME/EXPENSE filter, the include-group switch, and a count header.

**Transaction sheet**
- An Expense/Income toggle; switching resets the category to `OTHER` or `OTHER_INCOME`.
- Amount (decimal keypad), local date, description (infers the category when it loses focus), a category grid.
- Saves with `POST` or `PUT`.

**Paste / share / voice**
- Text, from a paste, the share sheet or speech (`en-IN`, on device), goes to `POST /api/personal/parse`.
- Then an editable preview: amber marks uncertain rows (category OTHER or amount 0).
- Then `POST /batch`.
- Typed input is capped at 3000 characters on the web.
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
  - `generateUpiLink` (`pa`, `pn`, `am`, `cu=INR`, `tn`) exists in `src/lib/upi.ts` but is unused; Phase 10 plans to use it.
  - Declare an Android 11+ `<queries>` entry for the `upi` scheme.
- **Before leaving the app:** save a pending payment to AsyncStorage: `{amount, payerId, receiverId, receiverName, groupId, groupName, savedAt}`, **no UPI ID**.
- **On return** (`AppState` becomes active, anywhere in the app; entries older than 10 minutes are dropped): ask "Did you pay ₹X to {name}?"
  - Yes: `POST /api/settlements`, then confetti.
  - No: clear the entry.

**Static pages**
- About, Privacy and Terms are hard-coded English. Link to the web pages.
- The bot-linking pages accept only the cookie session; open them in the system browser.

---

## 6. i18n and theme

### 6.1 Translations (`src/locales/{en,hi,or}.json`, `src/contexts/LanguageContext.tsx`)

**Files**
- Plain nested JSON with camelCase keys in dotted namespaces.
- Leaf key counts: `en` 384, `hi` 384, `or` 383. `or` is missing `personal.categoryEntries`.
- Namespace sizes: `app` 2, `nav` 4, `common` 26, `auth` 11, `about` 12, `dashboard` 16, `groups` 41, `createGroup` 12, `groupDetail` 103, `personal` 42, `personalModal` 19, `soloExpenseModal` 16, `voiceModal` 23, `messageModal` 18, `profile` 28, `header` 1, `categories` 10.

**How `t(key, vars)` works**
- It looks the key up in the current language, then in English, then returns the key itself.
- Interpolation uses single braces, `{var}`, with the regex `/\{(\w+)\}/g`. A missing variable is left as the literal `{var}`.
- There is no pluralisation.
- If you use i18next, set `interpolation: { prefix: "{", suffix: "}" }`. Otherwise port the resolver, which is about 30 lines.
- The default language is `en`, stored on the device (`localStorage["language"]` on the web). The device locale is not detected.

**Coverage gaps**
- These namespaces exist but the web **never uses** them: `groupDetail`, `groups`, `soloExpenseModal`, `about`, `categories`.
- These screens are hard-coded in English on the web: the Groups tab, group detail, the individual-payment sheet, the UPI sheet, the payment confirmation, login, and the toasts on `/me`.
- Category labels come from the English constants in `src/lib/*-categories.ts`. The `categories` namespace has `utilities` where the code has `bills`, and has no income categories. Add keys for every `ExpenseCategory` and `IncomeCategory`.
- Month names are an English array.
- Speech recognition is fixed to `en-IN`.
- **Server text is English:** error messages, Activity `message`, category `label`, AI insights and parse descriptions. Localise from enums and metadata where you can.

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
- **Orange:** "you owe" in the Groups list badges and group-detail rows only. Native may standardise on rose (open question).
- **Amber:** guests, uncertain AI rows, UPI hints.
- **Slate:** neutral or settled.
- **`primary`** (follows the accent): buttons, active tabs, the floating button, headers, the active nav tab, category icons, spending bars.
- **Web bug:** "You are owed" uses `text-primary` (`dashboard/groups/page.tsx:164`), so it turns red in the rose and sunset themes. Use emerald.

**Type and shape**
- Radius base 12 px; cards about 32 px; sheets about 40 px at the top.
- Font: Inter. Numbers are `font-black`; labels are tiny upper-case with wide tracking (9-10 px).

---

## 7. Gotchas for the mobile client

### Corrections between the source reports (verified against the code)

1. **Error key.** Not every error uses `{message}`: the parse regex-fallback 400 uses `{error}` (`parse/route.ts:323-330`).
2. **Realtime publish has no try/catch** (`realtime.ts:122-145`); only the cache helpers swallow errors. A Redis error after commit gives 400 or 500, as described in section 1.8.
3. **Parse sends no full emails to Gemini.** It sends the member's name, or the local part of their email, plus their userId (`parse/route.ts:213-219`). It does return member userIds to any signed-in caller.
4. **Guest promotion and admin-only buttons.** "Guests can't be promoted" and "archive/delete for everyone" describe the **web UI**. The server allows promoting a guest, and rejects archive and delete from non-admins.

### Auth

5. Refresh on 401 once, with one refresh in flight at a time. Refresh proactively when less than 60 s remains.
6. Treat 404 `User not found` from `GET /api/me` (and 401 from expense PUT/DELETE) as signed out. Elsewhere the same text can mean a looked-up user is missing.
7. Every Google sign-in overwrites the user's name with their Google name.

### Requests

8. Send numbers, not strings.
9. Send `transactionDate` as local `YYYY-MM-DD`.
10. Always send `month` and `year`.
11. **Always send `category`** on expense PUT and personal PUT, or it is re-inferred.
12. Personal PUT is a full replace, so send `amount`, `description`, `category` and `type`.
13. Send `?transactionDate=` on personal DELETE, or caches stay stale for up to 3 h.
14. Use `POST /api/expenses` and `POST /api/settlements` (with `groupId`). **Avoid** the `/api/groups/:id/expenses` and `/settlements` POSTs: they skip cache invalidation, drop the date and return raw error text.
15. Validate on the client everything the server misses:
    - amount > 0 and finite in every branch;
    - no negative, NaN or duplicate splits;
    - splits add up to the amount;
    - names non-blank, with sensible length limits;
    - no adding yourself by email;
    - don't offer guests the ADMIN role.
16. Don't auto-retry POSTs. After a timeout or 5xx, refetch before retrying. Batch create is not atomic.

### Money

17. Round to 2 decimals for display, and treat `|x| <= 0.01` as settled.
18. Some balances come back rounded and some raw (section 2.2).
19. `savingsRate` is a fraction.
20. `analytics.groups.netBalance` ignores settlements: don't label it a balance.
21. Overview personal totals leave out group shares, the summary includes them by default, and insights always include them.

### Groups

22. `:memberId` is a userId.
23. **A group that doesn't exist returns 403.**
24. `members` in the list is an array of initials strings, not objects.
25. List and member order is undefined; sort on the client.
26. Group detail returns every expense with no pagination. Render with a virtualised list.
27. **Simplified-debts trap.**
    - Leave and remove use **pairwise** balances, but the UI shows simplified transfers when `simplifyDebts` is on.
    - Example: A pays 10 for B, B pays 10 for C, then C settles 10 with A. The simplified view shows zero, yet B is blocked from leaving.
    - Use the member-balances endpoint to explain the block.
28. A member who left or was removed can still get a 200 from cache for up to 120 s. Use the user-channel event to know you've been removed, not a 403.
29. Group delete has no balance guard and no event, and is irreversible on live data. Ask for a strong confirmation.

### Guests and individual payments

30. Never show `@splitkaro.local` emails.
31. Guests have no UPI ID, so settling with a guest is always manual.
32. Individual payments may include only your own solo guests, and you must stay a participant on every create and edit.
33. The "Individual Payments" entry disappears from the group list once everything is settled; keep a route to `/api/groups/solo-transactions`.
34. Settlement shapes differ: individual settlements have no `email`.

### Realtime and cache

35. Listen for the named events (`update`, `connected`, `ping`), not `message`.
36. After every reconnect, refetch everything on screen.
37. Reconnect after creating a group, after `MEMBER_ADDED` on the user channel, and after leaving or being removed.
38. Individual-payment events have no `groupId`; map them to `["group","solo-transactions"]` yourself.
39. Personal data and bot-created transactions emit no events. Refetch on app focus.

### Platform

40. The access token is opaque: use `accessTokenExpiresAt`.
41. Keep UI preferences on the device (AsyncStorage): language, theme, accent, the include-group toggle, and the pending payment. Store tokens in `expo-secure-store`.
42. UPI IDs are PII: don't log them, and mask them in lists.
43. Replace the web's `alert()` calls with in-app UI.
44. The web shows "SplitSmart AI" on `/login` and `/about`. Use "SplitKaro AI" everywhere.

---

## 8. Open questions

These were found by reading the code and have **not been verified at runtime**. Before fixing one, reproduce it against the local test DB. The phase that owns each question is in PHASES.md.

**Q1.** Live-data rollout: the `MobileSession` migration (20261016000000_add_mobile_sessions, additive) is not on Supabase. Until it is deployed, sign-in and refresh against production return 500. Does Vercel Preview share the production DATABASE_URL? `build:vercel` runs `prisma migrate deploy` on every deployment, so pushing this branch could migrate live data. Who decides when it ships?

**Q2. Resolved in Phase 1:** dev login now needs `ALLOW_DEV_LOGIN=1` and a local `DATABASE_URL` host on both web and mobile, and no longer renames existing users. The seed script refuses non-local DB and Redis hosts. Original question: Dev login is enabled whenever NODE_ENV is not production. A local `next dev` on the default .env (live Supabase) lets anyone who can reach it sign in as any email with the default password 'password', creates missing users, and renames existing users to their email local part. Should dev login also need an explicit opt-in env flag, and should seed-test-users.mjs refuse non-local DB hosts?

**Q3.** POST /api/groups/:groupId/parse has no membership check, no length cap and no rate limit. It sends member names (or email local parts) to Gemini and returns member userIds to any signed-in caller. Malformed JSON gives 500 before the auth check. Should this be fixed before the app ships?

**Q4.** Membership exits and the cache. POST /leave clears no cache, and GET /api/groups/:groupId serves the cache before checking membership. Removal never clears the removed member's `group:<gid>:<uid>` key. A member who left or was removed can read full detail, including UPI IDs, for up to 120 s. Fix both before launch?

**Q5.** POST /api/groups/:groupId/expenses and /settlements publish events but never invalidate caches. The web's guest settle-up uses the settlements route today. Fix server-side, or deprecate the routes and switch the web to POST /api/settlements? Mobile will avoid them either way.

**Q6.** Realtime publish runs after the DB commit with no try/catch or timeout. A Redis error turns a saved write into a 400/500, and a Redis outage hangs mutations, cached GETs and /api/events. Nothing is idempotent. Add bounded timeouts and fail-open publishing (like rate-limit.ts), and an idempotency key for POSTs?

**Q7.** With simplifyDebts on, leave and remove-member still use pairwise balances, so a member can be blocked while the simplified view shows them settled. Should ensureUserCanExitGroup use net balances when simplifyDebts is true?

**Q8.** Group delete has no unsettled-balance guard and publishes no event. It may also fail with an FK error when guests have splits or settlements: ExpenseSplit and Settlement user FKs are ON DELETE RESTRICT while guest users cascade from Group. Not verified at runtime. Should mobile hide delete until the queued guard ships, and should a group event be published?

**Q9.** Server-side permission gaps. Guests can be promoted to ADMIN. Adding by email is open to any member and ignores archived groups (guest adds are admin-only and archive-aware). Archived groups still accept expenses and settlements. Are these intended?

**Q10.** Validation gaps the client must cover. Group splits allow NaN, negative and duplicate users. The individual-payment `amount` is never validated: string '0' makes a ₹0 expense, and a non-numeric string may persist NaN (unverified). PUT re-infers category when it is omitted. Whitespace-only group names save as ''. There are no length caps. Fix server-side before launch, or rely on mobile-only guards?

**Q11.** Individual-payment fan-out. POST misses the payer when the payer is neither the caller nor in splits. PUT misses participants it removed. Neither gets an event or a cache clear. Fix?

**Q12.** /api/activities only scans the 50 most recent platform-wide solo activities, so a user's individual-payment history drops out as usage grows. Individual EXPENSE_EDITED and EXPENSE_DELETED rows carry no participant metadata. Should the activity query filter by participant server-side?

**Q13.** Personal-finance gaps. DELETE clears caches only when ?transactionDate= is sent. Batch create is not atomic and has no idempotency. Insights are not cleared by group mutations. Write routes return raw Prisma or TypeError text as 400. None of these needs a migration. Fix before launch?

**Q14.** Inconsistent totals. Overview personal totals exclude group splits, /api/personal/summary includes them by default, and insights always include them. analytics.groups.netBalance ignores settlements. Which numbers should mobile show, and should the server align them?

**Q15.** Month buckets, the summary's default month and the parser's 'today' all use the server's UTC clock. That is wrong for IST users near midnight and at month boundaries. Should the API accept a client timezone or local date?

**Q16.** Every Google sign-in overwrites a name set through PUT /api/me. PUT /api/me also clears no cache, so group-mates see a stale UPI ID or name for up to 120 to 300 s. Intended?

**Q17.** Activity `message` is server-built English, with inconsistent currency (Rs vs ₹) and a literal 'null' when a name is missing. Live data also holds legacy metadata shapes (addedUserEmail, placeholderName/placeholderId, EXPENSE_ADDED without splitUserIds). Should the server add structured actor/target fields so mobile can localise?

**Q18.** Live solo expenses that include group guests, other users' guests or duplicate split users will now reject PUT edits under the new solo-participants validation. Should we size this with a read-only count on a Supabase snapshot or replica before deploying?

**Q19.** Realtime transport. Should the server add `id:`/`retry:` fields and entity ids to payloads, and subscribe to new groups without a reconnect? Is /api/events without maxDuration intended, and is the Redis connection limit sized for one subscriber per open web or mobile stream? Does any developer's local .env point REDIS_URL at production Redis?

**Q20.** No endpoint paginates (group detail returns every expense, the transactions list without a month returns all history). Acceptable for launch, or should cursor pagination be added (additive and non-breaking) before Phase 6?

**Q21.** Should preferences (language, theme, accent, include-group toggle) stay device-local, which needs no DB change, or sync to the account, which needs an additive migration on live data?

**Q22.** Android UPI: keep the web's bare `upi://pay`, or use the existing but unused generateUpiLink with pa/pn/am/cu/tn pre-filled, as PHASES.md Phase 10 plans?

**Q23.** Translations: should native translate the screens the web hard-codes in English (groups, group detail, individual payment, UPI sheet, payment confirmation) using the unused groupDetail/groups/soloExpenseModal keys, which may have drifted from the UI? The `categories` namespace also has `utilities` instead of `bills` and no income categories.

**Q24.** Colours: fix the web inconsistencies in native ('You are owed' in emerald instead of text-primary; 'you owe' always rose instead of orange in two places), or match the web exactly?

**Q25.** Bot linking (/link-telegram, /link-whatsapp) accepts only the cookie session. Open these links in the system browser, or add bearer-capable API routes later?

**Q26.** Replay protection for mobile Google sign-in. A Google ID token stays valid for about an hour, and the server accepts it from anyone who presents it. Google recommends a nonce: the server issues a single-use value (Redis, short TTL), the app passes it to Credential Manager (the native module already supports this), and the server requires the token's `nonce` claim to match, then deletes it. The cost is that new mobile sign-ins fail while Redis is down. Add it before launch (Phase 3), and should it fail closed?

**Q27.** Web Google sign-in (NextAuth `jwt` callback in `src/lib/auth.ts`) links accounts by email without checking `email_verified`; the mobile route requires it. Google also says email is only authoritative for `@gmail.com` addresses or when `hd` is set, and recommends keying users on `sub`. Align the web check (Phase 3), and is email-based linking acceptable long term?
