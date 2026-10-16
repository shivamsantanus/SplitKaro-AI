# SplitKaro Native App — Phase Plan

Android + iOS app in React Native (Expo), built on the existing Next.js API.
**One phase per chat.** Start a new chat with:

> Read `docs/native-app/PHASES.md` and do Phase N.

At the end of each phase, update the status table and that phase's **Handoff** notes, so the next chat starts with the full picture.

| Phase | Scope | Status |
|---|---|---|
| 0 | Backend token auth for mobile | ✅ Done (2026-10-16) |
| 1 | App shell, auth flow (dev login), API client | ⬜ Next |
| 2 | Google sign-in (+ Sign in with Apple for iOS) | ⬜ |
| 3 | Backend hardening I: security & privacy (also fixes the live web app) | ⬜ |
| 4 | Backend hardening II: correctness & validation | ⬜ |
| 5 | Shared foundations: types, i18n, theme, UI primitives | ⬜ |
| 6 | Groups (read): dashboard, groups list, group detail | ⬜ |
| 7 | Money (write): expenses, splits, settle up, individual payments | ⬜ |
| 8 | Personal finance, activity, friends, profile | ⬜ |
| 9 | Realtime (SSE) + push notifications + deep links | ⬜ |
| 10 | Native features: UPI intents, share sheet, voice, biometrics | ⬜ |
| 11 | Release: store builds, privacy, production backend rollout | ⬜ |

Phases 3–4 are backend-only and independent of the app phases. Phase 3 addresses suspected privacy leaks in the **live web app**, so consider running it before Phase 2. `Q<n>` references point to `API_CONTRACT.md` §8 Open questions.

---

## Rules for every phase

### Live data — read first
- The Supabase DB in `expense-ai/.env` holds **live user data**. Never run migrations, seed scripts, `db push` or test writes against it.
- `npm run build:vercel` = `prisma migrate deploy && next build`, and `vercel.json` uses it for **every** deployment, including previews. **Before pushing any branch that contains a migration**, check whether the Vercel *Preview* environment has its own `DATABASE_URL`. If Preview shares the production DB, a branch push migrates live data. Fix that first: give Preview its own DB, or only run `migrate deploy` when `VERCEL_ENV=production`. That is a user decision, not something to change silently.
- Keep native-app work on a feature branch. Don't merge to `main` until the user decides to ship, because a deploy from `main` applies pending migrations to live data.

### Local test database
Postgres 17 is installed locally. Use a throwaway cluster:

```bash
initdb -D <scratch>/pgdata -U postgres --auth=trust -E UTF8
pg_ctl -D <scratch>/pgdata -o "-p 55432" -l <scratch>/pg.log -w start
psql -h localhost -p 55432 -U postgres -c "create database splitkaro_test"
cd expense-ai
export DATABASE_URL=postgresql://postgres@localhost:55432/splitkaro_test DIRECT_URL=$DATABASE_URL
npx prisma migrate deploy && node scripts/seed-test-users.mjs
npx next dev --experimental-https -p 3100        # same shell, so the env overrides .env
node scripts/e2e-mobile-auth.mjs                  # 44 checks; aborts if the server is on another DB
```

- Process env beats `.env`.
- **Redis:** `.env` `REDIS_URL` is a **cloud Redis Labs instance, probably shared with production**, and this machine has no local Redis, Docker or WSL. Every test shell must override `REDIS_URL=redis://127.0.0.1:<port>` and point it at a local stand-in.
  - Until `scripts/dev-redis.mjs` exists (Phase 1, first step), the auth e2e can run with `REDIS_URL` pointed at a dead port. The rate limiter fails open in about 0.5 s, and `/api/me` doesn't use the cache.
  - Routes that read or write the cache hang without a real stand-in.
- **Outbound services:** also override `WHATSAPP_ACCESS_TOKEN`, `TELEGRAM_BOT_TOKEN` and `GEMINI_API_KEY` with dummies, so tests never send anything.
- The seed script only deletes cache keys for the fixed test-user and test-group ids. It refuses non-local DB hosts, but it does **not** check the Redis host.
- The local cluster runs in IST while Prisma stores UTC, so use `now() at time zone 'utc'` in manual SQL.
- Stop the cluster when done: `pg_ctl -D <scratch>/pgdata stop`.

### Conventions
- **Backend** (`expense-ai/`): follow `expense-ai/CLAUDE.md`. Auth in routes is `getAuthSession()` from `@/lib/session` (cookie or bearer), never `getServerSession` directly. Error bodies are `{ message }`, matching every existing route.
- **Mobile** (`mobile/`): follow `mobile/AGENTS.md`.
  - Expo SDK **58**. Read the versioned docs (`https://docs.expo.dev/versions/v58.0.0/`) before touching any Expo API, rather than relying on memory.
  - Add packages with `npx expo install`.
  - Never hand-edit `ios/` or `android/`.
- **Done means:** typecheck + lint clean in every touched project, the phase's acceptance checks run and reported honestly, and the e2e auth script still at 44/44 if backend auth was touched.
- **API reference:** `docs/native-app/API_CONTRACT.md` (endpoint shapes, realtime events, query keys, screens, i18n/theme notes) and `docs/native-app/api-types.ts` (draft TS types). Trust the code over these files if they disagree, and fix the doc.

---

## Phase 0 — Backend token auth ✅

**Handoff:**
- **Routes:**
  - `POST /api/mobile/auth/google` `{ idToken, platform?, deviceName? }`
  - `POST /api/mobile/auth/dev` `{ email, password }` (non-production only)
  - `POST /api/mobile/auth/refresh` `{ refreshToken }`
  - `POST /api/mobile/auth/logout` `{ refreshToken }` → 204
  - `DELETE /api/mobile/auth/sessions` (bearer or cookie) → `{ revoked }`, which signs out all devices
- **Token response:** `{ accessToken, accessTokenExpiresAt, refreshToken, refreshTokenExpiresAt, user: { id, email, name } }`.
- **Token rules:**
  - The access token lasts 15 min and is sent as `Authorization: Bearer <token>` on every existing `/api/**` route.
  - The refresh token is opaque to the client. Its format is `<sessionId>.<secret>`, but don't parse it.
  - The refresh token lasts 30 days, sliding, with an absolute cap of 180 days. It rotates on every refresh.
  - Retrying with the previous token within **5 min** returns the same successor, which covers lost responses and parallel refreshes.
  - Presenting *any* older token from the session after that, however many rotations back, revokes the session (reuse/theft detection).
  - A forged token carrying a real session id gets 401 but revokes nothing.
  - `/logout` with any token the session ever issued signs it out.
- **Client obligations (Phase 1):**
  - Store tokens in secure storage.
  - Refresh proactively before expiry, and on a 401 retry once after a refresh.
  - Run at most one refresh at a time (single flight).
  - On a network error or 5xx from `/refresh`, keep the tokens and retry later **with the same refresh token**. Sign out locally only on a 401 from `/refresh`.
  - On logout, call `/logout`, then clear storage even if the call fails.
- **Secret rotation:** rotating `NEXTAUTH_SECRET` invalidates access tokens and web sessions, but not mobile refresh sessions, because those use per-session keys. To force every app install to sign in again, run `DELETE FROM "MobileSession"`.
- **Files:**
  - `src/lib/mobile-auth-service.ts`, `src/lib/session.ts`, `src/lib/rate-limit.ts`
  - `src/app/api/mobile/auth/**`
  - `MobileSession` model + migration `20261016000000_add_mobile_sessions` (additive only: one new table)
  - `GOOGLE_MOBILE_CLIENT_IDS` in `.env.example`
  - `scripts/e2e-mobile-auth.mjs`: 44 checks
- **Review history:** two adversarial review rounds (29 agents). All confirmed findings were fixed. The rejected ones (refuted claims) included email-based linking on *web* Google sign-in, which predates this work and was left unchanged.
- **The migration is not applied to Supabase.** It will apply on the first deploy that runs `migrate deploy` (see the rules above).
- **Not exercised at runtime yet:**
  - production-mode rejection of dev sessions
  - a Google key-fetch outage (should give 503)
  - real Google ID tokens (Phase 2)

---

## Phase 1 — App shell, auth flow, API client

**Goal:** a running app on an Android emulator or device. The user signs in with dev login, sees their profile from `/api/me`, survives app restarts and token expiry, and can sign out.

**Starting point:** `mobile/` is the unmodified `create-expo-app` SDK 58 default template (expo-router, TypeScript), with `npm install` already done. The template's example screens, `LICENSE` and README boilerplate are still there.

**Decisions to ask the user up front:**
1. App display name, and the bundle id / package name (e.g. `com.splitkaro.app`). These are hard to change after store submission.
2. The URL scheme (e.g. `splitkaro`).

**Scope:**
- **First, add `expense-ai/scripts/dev-redis.mjs`.** This is a tiny in-memory RESP2 server (no dependencies) so tests never touch the cloud Redis. Commands: GET, SET (with EX), SETEX, DEL, KEYS, EXPIRE, TTL, INCR, MULTI/EXEC, PUBLISH, SUBSCRIBE/UNSUBSCRIBE, and `+OK` for `CLIENT`/`SELECT`, the node-redis v5 handshake. Also give `seed-test-users.mjs` a Redis-host guard to match its DB-host guard. Then update the recipe above to use them.
- **Q2: make the dev login safe to expose on the LAN.** Right now any `next dev` with the default `.env` lets anyone who can reach it sign in as **any live user** with the dev password, and renames existing users. That covers both the web dev login and `/api/mobile/auth/dev`. Before running the dev server on the LAN for a phone:
  - require an explicit opt-in such as `ALLOW_DEV_LOGIN=1`;
  - refuse dev login when `DATABASE_URL` isn't a local host;
  - ~~add the same host guard to `scripts/seed-test-users.mjs`~~. Done in `4e22b54` (seed and `mint-test-session.mjs`); reuse that check for the dev login.

  Ask the user before changing the web dev-login behaviour, because `TEST_USERS.md` documents it.
- Remove template demo code. Set `app.json` identity (name, slug, scheme, bundle id/package, splash and icon placeholders).
- Config: `EXPO_PUBLIC_API_URL`. A phone can't trust the Next dev server's self-signed HTTPS cert, so for device testing run `next dev` over plain HTTP on the LAN IP, or use a tunnel. Document the choice in the mobile README.
- TanStack Query provider with the web app's defaults (`staleTime` 30s, `gcTime` 5 min, `retry` 1). Refetch on app focus via `AppState`, and use `NetInfo`-aware online status if that's in the SDK docs.
- Token storage with `expo-secure-store`.
- API client (one module):
  - adds the bearer header and parses `{ message }` errors into a typed error
  - single-flight refresh, with one shared in-flight promise
  - proactive refresh when under 60 s remains
  - on 401, refresh once and retry
  - on refresh failure, sign out
- Auth state:
  - an auth context exposing `status: loading | signedOut | signedIn`
  - Expo Router protected route groups (check the SDK 58 docs for the current protected-routes API)
  - keep the splash screen up until stored tokens are read
- Screens: dev login (email + password; hide it in production builds), a home placeholder showing `/api/me`, and sign out.

**Acceptance (run against the local test DB server):**
- login → kill the app → reopen → still signed in
- the access token expires: wait 15 min or shorten it locally, then a request transparently refreshes
- 3 parallel requests at expiry trigger exactly 1 refresh call
- a revoked session (`DELETE /api/mobile/auth/sessions` from another device) → next refresh → back at login
- airplane mode: a clear error, no crash, no sign-out
- logout while offline still clears local state
- `npx tsc --noEmit` and `npx expo lint` clean

**Out of scope:** Google sign-in, real screens, theming beyond basics.

---

## Phase 2 — Google sign-in (+ Sign in with Apple)

**Goal:** real Google sign-in on Android and iOS dev builds.

**Needs from the user:** access to the Google Cloud project that owns `GOOGLE_CLIENT_ID`, an Expo account for EAS, and an Apple Developer account for the iOS build.

**Scope:**
- Create an EAS project and a `development` build profile. A dev build is required because Expo Go lacks the native module.
- `@react-native-google-signin/google-signin` with its config plugin. Use the web client ID as `webClientId`, so the ID token audience is `GOOGLE_CLIENT_ID`, which the server already accepts.
- Create Android OAuth clients with the debug and EAS signing SHA-1s, and an iOS client. Add any extra audiences to the server's `GOOGLE_MOBILE_CLIENT_IDS`.
- **App Store rule 4.8:** an iOS app offering Google login must also offer Sign in with Apple. Ask the user first:
  - Ship Apple sign-in, which needs a backend `POST /api/mobile/auth/apple` that verifies Apple's identity token against Apple's JWKS. Apple can hide the user's email (private relay), so account linking by email won't always match an existing web account. Decide how to handle that.
  - Or confirm Android-first, and defer iOS until this is decided.
- Error states: cancelled, no Play Services, network, and 503 from the server.

**Acceptance:**
- A real Google account signs in on an Android dev build. The same email used on the web lands on the same user id.
- An unverified or wrong-audience token gets 401.
- Re-run the e2e auth script if the backend changed.

---

## Phase 3 — Backend hardening I: security & privacy

**Goal:** close the access-control and privacy gaps found while mapping the API. They affect the live web app today, not just mobile.

**Method:** for each item, **reproduce it first** against the local test DB, with a script or curl added to `expense-ai/scripts/` where useful. Then fix it in the route or service, and re-run to show the fix. If a claim doesn't reproduce, record that and move on. No schema changes are expected; if one becomes necessary, stop and ask.

**Scope:**
- **Q4:** a member who left or was removed can still read group detail, including UPI IDs, from cache. `GET /api/groups/:id` serves the cache before checking membership, and leave/remove don't clear the departed member's cache key.
- **Q3:** `POST /api/groups/:id/parse` has no membership check, length cap or rate limit. It returns member user ids and sends member names to Gemini. Malformed JSON gives 500 before the auth check.
- **Q9:** guests can be promoted to admin. Adding by email is open to any member and ignores archived groups. Archived groups still accept expenses and settlements. Ask the user which of these are intended.
- **Q16:** `PUT /api/me` doesn't clear caches, so a changed UPI ID or name stays stale for group-mates. Google sign-in overwrites a user-chosen name (decision for the user).
- Malformed JSON and wrong field types return 500, and some routes return raw Prisma or JS error text as 400. Return clean 400 `{ message }` errors without internals. UPI IDs and emails must never appear in error text or logs.

**Acceptance:** every confirmed item has a before/after reproduction, the web app still works in the browser for those flows, typecheck and lint are clean, and the e2e auth script passes 44/44.

---

## Phase 4 — Backend hardening II: correctness & validation

**Goal:** server-side invariants the app can rely on, so mobile doesn't duplicate business rules. Use the same method as Phase 3: reproduce first, then fix.

**Scope:**
- **Q10, validation:**
  - group splits accept NaN, negative and duplicate users;
  - the individual-payment `amount` isn't validated (`"0"` makes a ₹0 expense);
  - whitespace-only names are accepted;
  - there are no length caps;
  - PUT re-infers the category when it's omitted.
- **Q6:** a Redis error or outage after the DB commit turns a saved write into 400/500, or hangs it. Make publish and cache calls fail open with bounded timeouts, the way `rate-limit.ts` does. Add idempotency keys for create POSTs (Redis-backed, no migration), so a mobile retry can't duplicate an expense.
- **Q5:** `POST /api/groups/:id/expenses` and `/settlements` don't invalidate caches.
- **Q11:** individual-payment fan-out misses the payer, and misses removed participants on PUT.
- **Q7:** with `simplifyDebts` on, leaving or removing a member uses pairwise balances.
- **Q8:** the group delete guard. This is already queued (see memory: unsettled-balance guard). Also a possible FK failure when guests have splits, and no event is published.
- **Q12:** the activities query only scans the 50 most recent platform-wide solo rows.
- **Q13:** the personal-finance gaps (cache clears, batch not atomic).

**Acceptance:** same as Phase 3, plus the web's add/edit/settle flows were checked in the browser against the local DB.

---

## Phase 5 — Shared foundations

**Goal:** everything screens need, so Phases 6–8 are pure screen work.

**Decisions to ask up front:**
- **Q23:** should the screens the web hard-codes in English be translated in the app? There is also category-key drift.
- **Q24:** fix the web's colour inconsistencies, or match the web exactly?

**Scope:**
- **API types:** move `docs/native-app/api-types.ts` into `mobile/src/api/types.ts`. Verify each type against the actual route code, and correct both the type and the doc.
- **Query hooks:** create a `mobile/src/hooks/queries/` layout, and reuse the web app's query keys where it makes sense. Mutations invalidate through one helper, mirroring `cache-invalidation.ts`.
- **i18n:**
  - Load the same locale files as the web (`expense-ai/src/locales/`). Ask the user: copy them with a sync script, or move them into a shared package.
  - Language context with the same API as the web's `LanguageContext`.
  - No hardcoded user-facing strings.
- **Theme:**
  - light/dark plus the accent theme
  - **semantic greens** (money, income, success) must not follow the accent; see the web's theme rules
  - spacing and typography tokens
- **UI primitives:** Screen, Text, Button, Input, Card, ListItem, AmountText (INR formatting, port `currency.ts`), Avatar, EmptyState, ErrorState, Skeleton, BottomSheet if the SDK docs recommend one.

**Acceptance:** a hidden dev "kitchen sink" screen renders every primitive in light and dark mode and in both languages. Typecheck and lint clean.

---

## Phase 6 — Groups (read)

**Decision to ask up front:** **Q20**, pagination. No endpoint paginates today, and group detail returns every expense. Adding cursor pagination is additive and non-breaking.

**Scope:**
- Tab navigation.
- Dashboard overview: balances, totals, recent activity.
- Groups list.
- Group detail: members, balances with the simplified-debt toggle, expenses list with pagination if the API supports it, settlements.
- The virtual "Individual Payments" group.
- Pull to refresh, empty, loading and error states.

**Acceptance:**
- With seeded test users, numbers match the web app exactly for every group.
- A group with many members and expenses scrolls smoothly (use `FlatList`/`FlashList`, not `ScrollView` maps).

---

## Phase 7 — Money (write)

**Scope:**
- Create a group, add members and guests (placeholders), leave a group.
- Add, edit and delete expenses:
  - equal and custom splits
  - categories, expense vs income
  - rounding: splits must sum exactly to the amount
- Settle up. At first, show the UPI ID copy flow, same as the PWA; native intents come in Phase 10.
- Send the idempotency key from Phase 4 on every create, so retries can't duplicate entries.
- Read `API_CONTRACT.md` §1.5 (dates): send `transactionDate` as a local `YYYY-MM-DD` and display it in UTC.
- Individual payments with guest recipients.
- Natural-language parse (`/parse` endpoints) as a draft that the user edits before saving.

**Acceptance:**
- Every mutation is reflected on the web app and vice versa.
- Validation errors from the server display inline.
- Double-tapping save doesn't create duplicates.
- Zero, negative and huge amounts are rejected cleanly.
- Two devices editing the same group concurrently end up consistent.

---

## Phase 8 — Personal finance, activity, friends, profile

**Decisions to ask up front:**
- **Q14:** which totals are correct? Overview, summary and insights disagree.
- **Q15:** server UTC month buckets are wrong for IST around midnight. Should the server accept the client's local date?
- **Q17:** activity messages are server-built English. Should the server add structured fields so the app can localise them?
- **Q21:** should preferences stay on the device, or sync to the account (an additive migration)?
- **Q25:** bot linking accepts only the cookie session. Use the system browser, or add a bearer route?

**Scope:**
- Personal transactions CRUD, including batch.
- Summary and insights screens (charts: check the SDK-compatible options in the docs).
- Activity feed, friends list, user search.
- Profile: name, UPI ID (PII: never log it, mask it in lists), language switch, theme, sign out, and "sign out of all devices".

**Acceptance:** parity with the web for these screens, and PII never shows up in logs.

---

## Phase 9 — Realtime, push, deep links

**Decision to ask up front:** **Q19**, the realtime transport. Should the server add `id:`/`retry:` fields and entity ids, and subscribe to new groups without a reconnect? Is the Redis connection limit sized for one subscriber per open stream? Read `API_CONTRACT.md` §3 first.

**Backend (local test DB only):**
- `DeviceToken` model (userId, Expo push token, platform, timestamps; cascade on user delete) and its migration.
- Register and unregister routes.
- Send Expo push notifications next to the existing `publishUserEvent`/`publishGroupEvent` calls. Never block the request on push delivery.
- Prune invalid tokens based on Expo receipts.

**App:**
- A foreground SSE client for `/api/events` with the bearer header. React Native has no native `EventSource`, so use `expo/fetch` streaming or a library; check the docs.
- Reconnect with backoff, and close the stream when the app is backgrounded.
- On events, invalidate the same queries as the web.
- Push permission flow, and register the token after login. Unregister it on logout.
- Deep links (`<scheme>://groups/<id>`) from notifications.

**Acceptance:**
- An expense added on the web appears on a foregrounded phone within seconds.
- A backgrounded phone gets a push, and tapping it opens the right group.
- Logout stops pushes to that device.

---

## Phase 10 — Native features

**Decision to ask up front:** **Q22**, the UPI link. Should Android use `generateUpiLink` with pre-filled params (it exists in `upi.ts` but is unused), or a bare `upi://pay`?

**Scope:**
- **UPI on Android:** `upi://pay?pa=…&pn=…&am=…&cu=INR&tn=…` with `Linking`, with a fallback to the copy flow.
- **UPI on iOS:** keep the bare app schemes plus the copy flow, and declare `LSApplicationQueriesSchemes`.
- **Share sheet:** import shared text into the parse flow.
- **Voice input:** speech recognition, reusing the parse endpoint.
- **Biometric app lock:** optional, set from the profile screen.
- **Receipt photo:** optional; ask the user.

**Acceptance:** each feature works on a real Android device. The iOS behaviour is verified on a device or simulator where possible, and any gap is reported.

---

## Phase 11 — Release

**Scope:**
- Store assets: generate icons and splash from the existing PWA assets in `expense-ai/assets`.
- Store listing copy.
- Privacy policy, Play Data Safety and Apple privacy labels. UPI IDs and email are personal data.
- Crash reporting: ask the user which service.
- EAS production profiles, then submit to TestFlight and the Play internal track.
- An OTA update channel policy.

**Production backend rollout (with the user, step by step):**
1. Back up Supabase, or confirm point-in-time recovery is available.
2. Confirm Preview deployments can't touch the production DB.
3. Review every pending migration's SQL. They should all be additive.
   - **Q18:** the solo-participant validation is already live (shipped to production via `main` in `4e22b54`, 2026-10-16, with the WhatsApp webhook signature check). Existing solo expenses with a group guest, another user's guest or a duplicate participant can't be edited. If users report it, size the impact with a read-only count on a Supabase snapshot or replica.
4. Deploy at a low-traffic time, and check the `/api/mobile/auth/*` routes before the app goes live.

**API compatibility rule from here on:** old app versions stay installed for months, so never remove or rename response fields. Add new ones, or introduce `/api/v1/*`.
