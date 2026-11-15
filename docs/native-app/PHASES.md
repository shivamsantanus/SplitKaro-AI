# SplitKaro Native App — Phase Plan

Android + iOS app in React Native (Expo), built on the existing Next.js API.
**One phase per chat.** Start a new chat with:

> Read `docs/native-app/PHASES.md` and do Phase N.

At the end of each phase, update the status table and that phase's **Handoff** notes, so the next chat starts with the full picture.

| Phase | Scope | Status |
|---|---|---|
| 0 | Backend token auth for mobile | ✅ Done (2026-10-16) |
| 1 | App shell, auth flow (dev login), API client | ✅ Done (2026-10-17) |
| 2 | Google sign-in, Android (iOS + Sign in with Apple deferred) | ✅ Done (2026-10-17): code and backend tests; the real-account check moved to 2A |
| 2A | Accounts & credentials, guided one at a time: Google OAuth clients, Expo/EAS, real Google sign-in | ✅ Done (2026-10-18) |
| 2B | Remaining accounts, guided: Google Cloud Owner check, Play Console, Apple Developer, Firebase (FCM), crash reporting. Checklist: `ACCOUNTS.md` | ✅ Done for now (2026-10-18): Owner check done; Play, Apple, Firebase, crash reporting deferred by choice (free tier). Apple re-deferred at the start of Phase 6 (2026-10-22): revisit before Phase 9/11; Firebase before Phase 9, Play and crash reporting before Phase 11 |
| 3 | Backend hardening I: security & privacy (also fixes the live web app) | ✅ Done (2026-10-18) on this branch only; the live site gets it when the branch ships. Live-data audit SQL is waiting for the user |
| 4 | Backend hardening II: correctness & validation | ✅ Done (2026-10-21) on this branch only, like Phase 3. Live-data audit SQL is waiting for the user |
| 5 | Shared foundations: types, i18n, theme, UI primitives | ✅ Done (2026-10-21) |
| 6 | Groups (read): dashboard, groups list, group detail | ✅ Done (2026-10-22), plus cursor pagination (Q20) on the backend, this branch only |
| 7 | Money (write): expenses, splits, settle up, individual payments | ✅ Done (2026-10-24), with the Q29/Q31/Q33 permission rules and the `createdById` migration on the backend, this branch only |
| 8 | Personal finance, activity, friends, profile | ✅ Done (2026-10-24), plus the group admin tools Phase 7 left out; one additive backend change (overview `month`/`year`, Q15), this branch only |
| 9 | Realtime (SSE) + push notifications + deep links | ✅ Done (2026-10-25), Android: Firebase (FCM) set up; one additive migration (`DeviceToken`, `PushTicket`), this branch only. iOS push waits for Apple |
| 10 | Native features: UPI intents, share sheet, voice, biometrics | ✅ Done (2026-10-25), Android: pre-filled UPI link (Q22), text share into Paste a Message, voice for both AI parsers, optional app lock; no backend change. Receipt photo skipped by choice; iOS unverified (no Mac/Apple account) |
| 11 | Release: store builds, privacy, production backend rollout | ✅ Done (2026-11-14): backend live on production (three additive migrations), account deletion, shared Redis subscriber, EAS preview/production profiles, OTA, Sentry, store and privacy docs; preview APK checked against production. Store submission waits for the paid accounts |
| 12 | App redesign: several design directions, pick one, apply it; move "Simplify payments" into group settings | ✅ Done (2026-11-15): "B + Ledger" applied to the app, reviewed by the user on the Redmi (release build, local server), plus the phone-review changes (panels folded, Toggle, People, two decimals, New group people picker); mobile only. TalkBack, Odia and the minor screens carried over |
| 13 | Web redesign: the app's final Phase 12 look and behaviour applied to the web app, web mockups (phone and large screens) first | ⬜ Next (added 2026-11-15) |

Phases 3–4 are backend-only and independent of the app phases. Phase 3 addresses suspected privacy leaks in the **live web app**, so consider running it before Phase 2. `Q<n>` references point to `API_CONTRACT.md` §8 Open questions.

> **Found in Phase 1, fixed 2026-10-17 (live web app):** email lookups matched `_` and `%` as wildcards, so a Google sign-in could land on someone else's account. Shipped in `6ea9735`. The optional read-only audit for past takeovers is the first item of Phase 3.

---

## Rules for every phase

### Live data — read first
- The Supabase DB in `expense-ai/.env` holds **live user data**. Never run migrations, seed scripts, `db push` or test writes against it.
- `npm run build:vercel` = `prisma migrate deploy && next build`, and `vercel.json` uses it for **every** deployment, including previews. **Before pushing any branch that contains a migration**, check whether the Vercel *Preview* environment has its own `DATABASE_URL`. If Preview shares the production DB, a branch push migrates live data. Fix that first: give Preview its own DB, or only run `migrate deploy` when `VERCEL_ENV=production`. That is a user decision, not something to change silently.
- **Shipped on 2026-11-14 (Phase 11):** `main` now holds the native-app backend and the three Phase 0–9 migrations are live. From here on, keep working on `feature/native-app` locally and ship by fast-forwarding `main` and pushing, with the user's OK, after the suites pass. A push to `main` deploys to production and applies any pending migration to live data, so review every new migration (additive only), back up first (Supabase is on the Free plan: `pg_dump`, see `RELEASE.md` §3), and follow the runbook. Preview deployments no longer have the database variables.

### Local test database
Postgres 17 is installed locally. Use a throwaway cluster:

```bash
initdb -D <scratch>/pgdata -U postgres --auth=trust -E UTF8
pg_ctl -D <scratch>/pgdata -o "-p 55432" -l <scratch>/pg.log -w start
psql -h localhost -p 55432 -U postgres -c "create database splitkaro_test"
cd expense-ai
node scripts/dev-redis.mjs --chaos                # separate terminal: in-memory Redis on 127.0.0.1:6399 (--chaos enables DEVCTL fault injection)
export DATABASE_URL=postgresql://postgres@localhost:55432/splitkaro_test
export DIRECT_URL=$DATABASE_URL REDIS_URL=redis://127.0.0.1:6399 ALLOW_DEV_LOGIN=1 \
  WHATSAPP_ACCESS_TOKEN=dummy TELEGRAM_BOT_TOKEN=dummy GEMINI_API_KEY=dummy \
  REALTIME_REVALIDATE_MS=3000 WHATSAPP_APP_SECRET=e2e-wa-app-secret E2E_SERVER_LOG=<file next dev writes to>   EXPO_PUSH_API_URL=http://127.0.0.1:3199 PUSH_RECEIPT_DELAY_MS=0 PUSH_RECEIPT_INTERVAL_S=1
npx prisma migrate deploy && node scripts/seed-test-users.mjs
npx next dev -H 0.0.0.0 -p 3100                   # same shell, so the env overrides .env
node scripts/e2e-mobile-auth.mjs                  # 45 checks, against http://localhost:3100
node scripts/e2e-security.mjs                     # Phase 3 security suite (532 checks since Phase 4); set E2E_SERVER_LOG to next dev's stdout file
node scripts/e2e-correctness.mjs                  # Phase 4 correctness suite (every area except resilience)
node scripts/e2e-correctness.mjs resilience       # Redis chaos checks; needs dev-redis --chaos, disrupts Redis, run alone
```

`REALTIME_REVALIDATE_MS` shortens the SSE re-check interval for the realtime checks; the server honours it only outside production with a local DB. Since Phase 9, `EXPO_PUSH_API_URL` sends pushes to the mock that the `push` area starts on port 3199 (`E2E_EXPO_MOCK_PORT`), and the two `PUSH_RECEIPT_*` variables make receipts checkable at once; same local-only guard. **For a real push to a phone, start the server without these three**, or pushes go to the mock (or to nothing). `WHATSAPP_APP_SECRET` lets the bots checks sign webhook payloads. Both must be set in the server's shell and the test shell.

Keep the two `export` lines separate: in one line, `DIRECT_URL=$DATABASE_URL` expands before `DATABASE_URL` is set, and `prisma migrate deploy` uses `DIRECT_URL`.

**Google sign-in e2e (since Phase 2).** `scripts/e2e-google-auth.mjs` signs its own ID tokens, so the server must answer Google's key-set fetch from a local file. Start `next dev` with the mock preloaded instead of the plain command above:

```bash
export MOCK_GOOGLE_JWKS_FILE=<scratch>/google-jwks.json          # in both shells
NODE_OPTIONS="--import file:///D:/SplitKaro%20AI/expense-ai/scripts/mock-google-jwks.mjs" \
  npx next dev -H 0.0.0.0 -p 3100
node scripts/e2e-mobile-auth.mjs                  # still 45 checks; the mock doesn't affect it
node scripts/e2e-google-auth.mjs                  # 72 checks since Phase 3 (nonce); +1 with GOOGLE_MOBILE_CLIENT_IDS set in both shells
```

- `--import` takes a `file:///` URL, which also encodes the space in `SplitKaro AI` (a quoted `--require` path breaks when Next re-serializes `NODE_OPTIONS`). Set `NODE_OPTIONS` on the `next dev` line only, not with `export`.
- The mock only activates with `NODE_ENV` not production **and** a local `DATABASE_URL` in the shell; otherwise it prints `NOT active`. It intercepts only `https://www.googleapis.com/oauth2/v3/certs`.
- While it is active, **real** Google tokens fail (the server only knows the test keys). For a real sign-in from the app (Phase 2A), start `next dev` without it.
- The Google e2e first walks the key-fetch failure modes (outage, timeout, HTTP 500, bad JSON, malformed set), each expecting 503. jose caches keys for 10 minutes with a 30 s cooldown, so a back-to-back run may wait 31 s once; that is expected.
- It deletes only the users and sessions it created, but never run the two e2e scripts at the same time: `e2e-mobile-auth.mjs` deletes every `MobileSession`.

- Process env beats `.env`. The server and the e2e script both read `DEV_LOGIN_PASSWORD` from `.env`; if you override it, override it in both shells.
- **Plain HTTP on purpose:** a phone or emulator can't trust `--experimental-https`'s self-signed cert. The same server serves the app (`http://10.0.2.2:3100` from the emulator) and the e2e script. If you run `--experimental-https` instead (for the browser web app), set `E2E_BASE_URL=https://localhost:3100`.
- **One `next dev` per checkout:** Next 16 holds a lock in `.next/dev`, so a second server in `expense-ai/` exits at once. Stop the running one first.
- **Dev login** needs `ALLOW_DEV_LOGIN=1` and a local `DATABASE_URL` host (see `expense-ai/TEST_USERS.md`). With either missing, the e2e script aborts with a message saying so.
- **Redis:** `.env` `REDIS_URL` is a **cloud Redis Labs instance, probably shared with production**, and this machine has no local Redis, Docker or WSL. Every test shell must set `REDIS_URL=redis://127.0.0.1:6399` and run `scripts/dev-redis.mjs` (no dependencies, loopback only, data lives in memory until it exits).
- **Outbound services:** the dummy `WHATSAPP_ACCESS_TOKEN`, `TELEGRAM_BOT_TOKEN` and `GEMINI_API_KEY` above keep tests from sending anything.
- The seed script only deletes cache keys for the fixed test-user and test-group ids. It refuses non-local DB and Redis hosts. `-- --no-cache-flush` skips the flush.
- The e2e script deletes **every** `MobileSession` row in the test DB, so any app signed in to the same server is signed out by it.
- The local cluster runs in IST while Prisma stores UTC, so use `now() at time zone 'utc'` in manual SQL.
- Stop the cluster when done: `pg_ctl -D <scratch>/pgdata stop`.
- **Give every `next dev` restart a new log file** (Phase 9). Killing only the server's child leaves the `npx` wrapper holding the old file handle; its last write lands past the new server's data and fills the gap with NULs, so the log-reading checks (bots, security) fail. Kill the whole tree (`taskkill /T`) and use a fresh `E2E_SERVER_LOG`.

### Conventions
- **Backend** (`expense-ai/`): follow `expense-ai/CLAUDE.md`. Auth in routes is `getAuthSession()` from `@/lib/session` (cookie or bearer), never `getServerSession` directly. Error bodies are `{ message }`, matching every existing route.
- **Mobile** (`mobile/`): follow `mobile/AGENTS.md`.
  - Expo SDK **58**. Read the versioned docs (`https://docs.expo.dev/versions/v58.0.0/`) before touching any Expo API, rather than relying on memory.
  - Add packages with `npx expo install`.
  - Never hand-edit `ios/` or `android/`.
- **Done means:** typecheck + lint clean in every touched project, the phase's acceptance checks run and reported honestly, both e2e auth scripts passing (45/45 and 72/72 since Phase 3) if backend auth was touched, and `node scripts/e2e-security.mjs` plus `node scripts/e2e-correctness.mjs` passing if any API route was touched (`resilience` too if Redis access was touched).
- **Accounts and consoles** (Google Cloud, Expo, Apple, Play Console): never assume they exist. Build everything that doesn't need them, then set each one up with the user in a guided phase, one account at a time (see Phase 2A).
- **API reference:** `docs/native-app/API_CONTRACT.md` (endpoint shapes, realtime events, query keys, screens, i18n/theme notes) and `docs/native-app/api-types.ts` (draft TS types). Trust the code over these files if they disagree, and fix the doc.

---

## Phase 0 — Backend token auth ✅

**Handoff:**
- **Routes:**
  - `POST /api/mobile/auth/google` `{ idToken, platform?, deviceName? }`
  - `POST /api/mobile/auth/dev` `{ email, password }` (non-production only; since Phase 1 also needs `ALLOW_DEV_LOGIN=1` and a local DB)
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
  - On logout, clear local state, and call `/logout` whether or not that call succeeds. (Phase 1 clears first, then calls, so sign-out is instant and works offline.)
- **Secret rotation:** rotating `NEXTAUTH_SECRET` invalidates access tokens and web sessions, but not mobile refresh sessions, because those use per-session keys. To force every app install to sign in again, run `DELETE FROM "MobileSession"`.
- **Files:**
  - `src/lib/mobile-auth-service.ts`, `src/lib/session.ts`, `src/lib/rate-limit.ts`
  - `src/app/api/mobile/auth/**`
  - `MobileSession` model + migration `20261016000000_add_mobile_sessions` (additive only: one new table)
  - `GOOGLE_MOBILE_CLIENT_IDS` in `.env.example`
  - `scripts/e2e-mobile-auth.mjs`: 44 checks (45 since Phase 1)
- **Review history:** two adversarial review rounds (29 agents). All confirmed findings were fixed. The rejected ones (refuted claims) included email-based linking on *web* Google sign-in, which predates this work and was left unchanged.
- **The migration is not applied to Supabase.** It will apply on the first deploy that runs `migrate deploy` (see the rules above).
- **Not exercised at runtime yet:**
  - production-mode rejection of dev sessions
  - a Google key-fetch outage (should give 503)
  - real Google ID tokens (Phase 2)

---

## Phase 1 — App shell, auth flow, API client ✅

**Goal:** a running app on an Android emulator or device. The user signs in with dev login, sees their profile from `/api/me`, survives app restarts and token expiry, and can sign out.

**Starting point:** `mobile/` is the unmodified `create-expo-app` SDK 58 default template (expo-router, TypeScript), with `npm install` already done. The template's example screens, `LICENSE` and README boilerplate are still there.

**Decisions to ask the user up front:**
1. App display name, and the bundle id / package name (e.g. `com.splitkaro.app`). These are hard to change after store submission.
2. The URL scheme (e.g. `splitkaro`).

**Scope:**
- **First, add `expense-ai/scripts/dev-redis.mjs`.** This is a tiny in-memory RESP2 server (no dependencies) so tests never touch the cloud Redis. Commands: GET, SET (with EX), SETEX, DEL, KEYS, EXPIRE, TTL, INCR, MULTI/EXEC, PUBLISH, SUBSCRIBE/UNSUBSCRIBE, and `+OK` for `CLIENT`/`SELECT`, the node-redis v5 handshake. Also give `seed-test-users.mjs` a Redis-host guard to match its DB-host guard. Then update the recipe above to use them.
- **Q2: make the dev login safe to expose on the LAN.** ✅ Done in Phase 1 (see Handoff). Before it, any `next dev` with the default `.env` let anyone who could reach it sign in as **any live user** with the dev password, and renamed existing users. That covers both the web dev login and `/api/mobile/auth/dev`. Before running the dev server on the LAN for a phone:
  - require an explicit opt-in such as `ALLOW_DEV_LOGIN=1`;
  - refuse dev login when `DATABASE_URL` isn't a local host;
  - ~~add the same host guard to `scripts/seed-test-users.mjs`~~. Done in `4e22b54` (seed and `mint-test-session.mjs`); reuse that check for the dev login.

  Ask the user before changing the web dev-login behaviour, because `TEST_USERS.md` documents it.
- Remove template demo code. Set `app.json` identity (name, slug, scheme, bundle id/package, splash and icon placeholders).
- Config: `EXPO_PUBLIC_API_URL`. A phone can't trust the Next dev server's self-signed HTTPS cert, so for device testing run `next dev` over plain HTTP on the LAN IP, or use a tunnel. Document the choice in the mobile README. (Phase 1 chose plain HTTP and ruled out public tunnels, which would put dev login on the internet.)
- TanStack Query provider with the web app's defaults (`staleTime` 30s, `gcTime` 5 min, `retry` 1). Refetch on app focus via `AppState`, and use `NetInfo`-aware online status if that's in the SDK docs.
- Token storage with `expo-secure-store`.
- API client (one module):
  - adds the bearer header and parses `{ message }` errors into a typed error
  - single-flight refresh, with one shared in-flight promise
  - proactive refresh when under 60 s remains
  - on 401, refresh once and retry
  - on refresh failure, sign out (as built: only a 401 from `/refresh` signs out; a network error, 5xx or other status keeps the tokens, per the Phase 0 obligations)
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
- `npm run typecheck` (`tsc --noEmit` after regenerating typed routes) and `npx expo lint` clean

**Out of scope:** Google sign-in, real screens, theming beyond basics.

**Handoff:**
- **Decisions (user, 2026-10-16):** display name **SplitKaro AI**, bundle id / package **`com.splitkaro.app`**, URL scheme **`splitkaroai`**. Dev-login guards apply to web and mobile, and dev login no longer renames users.
- **Backend changes** (`expense-ai/`):
  - `src/lib/auth.ts`: `isDevCredentialsEnabled` = not production **and** `ALLOW_DEV_LOGIN=1` **and** a local `DATABASE_URL`. Prisma connects to a `?host=` query parameter, so that must be local too.
  - Dev login only names a user when it creates one, and two parallel first logins share one row.
  - Web cookies now carry `provider`, and `mint-test-session.mjs` tags its cookies `dev-credentials` too. Wherever dev login is off, a `dev-credentials` cookie is rejected: routes answer 401, and the browser's cookie is cleared on its next `/api/auth/session` call. Verified by booting a server without `ALLOW_DEV_LOGIN`: tagged cookie 401, Google and untagged cookies 200. Cookies minted before this have no tag and can't be told apart.
  - `/login` is now a server `page.tsx` that passes `devLoginEnabled` to `LoginClient.tsx`, so the dev box shows only when the provider is registered.
  - `scripts/dev-redis.mjs`: in-memory RESP2 stand-in (GET, SET EX/PX/NX/XX/KEEPTTL, SETEX, DEL, EXISTS, KEYS, EXPIRE, TTL, INCR, DBSIZE, MULTI/EXEC/DISCARD, PUBLISH, SUBSCRIBE/UNSUBSCRIBE, PING, ECHO, QUIT, RESET, FLUSHALL, FLUSHDB, plus `+OK` for CLIENT/SELECT/AUTH). RESP arrays only (no inline commands, so a web page can't drive it), loopback only.
  - `seed-test-users.mjs` and `mint-test-session.mjs`: `?host=`-aware DB guard. The seed also refuses a non-local `REDIS_URL` before any write; `--no-cache-flush` skips the flush.
  - `e2e-mobile-auth.mjs`: **45 checks** (new: dev login keeps an existing user's name). It aborts clearly if dev login is off, and uses its own rate-limit bucket per run, so back-to-back runs pass.
  - `.env.example`, `TEST_USERS.md` and `API_CONTRACT.md` (§1.1, §2.2-A, Q2) are updated.
- **App** (`mobile/`, see `mobile/README.md` for setup and an architecture map):
  - Template demo code, web support (`react-native-web`, `react-dom`, the `web` block), `expo-image`, `expo-web-browser`, `ios.icon`, `LICENSE`, `scripts/reset-project.js` and the `reset-project`/`web` npm scripts are removed. Added: `expo-secure-store` (with its config plugin), `expo-network` and `@tanstack/react-query`. Dev dependencies `eslint@^9` and `eslint-config-expo` were added with `eslint.config.js` (generated by `expo lint`), plus an `npm run typecheck` script.
  - `android.allowBackup` is false, because a restored SecureStore ciphertext can't be decrypted.
  - `src/api/client.ts` is the one API client: bearer header, `ApiError` / `NetworkError` / `SessionEndedError`, 15 s timeout via `AbortSignal`, `credentials: 'omit'`. It also does single-flight refresh, proactive refresh under 60 s (clock skew corrected from the `Date` header), and refresh-once-and-retry on 401.
  - Sign-out happens only on a 401 from `/refresh`, or a 404 `User not found` from a call that opts in (see below). Any other refresh failure keeps the tokens. A generation counter stops any refresh or retry from crossing a sign-out or sign-in, and SecureStore writes are serialized.
  - `signOutIfUserMissing` is opt-in per call (used by `/api/me`), because other routes reuse the text "User not found".
  - `src/auth/auth-context.tsx` exposes `status` (`loading` until stored tokens are read). `src/app/_layout.tsx` keeps the splash up while `loading` and uses `Stack.Protected` with `redirectTo`. Groups: `(auth)/login`, `(app)/index`.
  - `src/query/query-client.ts`: web defaults; no retry on 4xx or a session end; mutations don't retry. Focus comes from `AppState`, online status from `expo-network` (only type `NONE` counts as offline). The `["me"]` query is in `src/hooks/queries/use-me.ts`.
  - Strings live in `src/constants/strings.ts` (Phase 5 moves them to the locale files). Theme is the basic light/dark palette in `src/constants/theme.ts`.
  - Dev builds show a diagnostics card: expire or corrupt the access token in memory, and fire 3 parallel `/api/me`.
- **Acceptance**, run on the `Pixel_6_API_34` emulator in Expo Go 58.0.4 against the local test server. Server-side counts come from the `next dev` request log and the `MobileSession` table.
  - Login, kill, reopen: still signed in, and the server saw only `GET /api/me`. After a restart the stored rotated refresh token was used (the session hash rotated).
  - Expiry, proactive path: expire locally plus 3 parallel requests gave **exactly 1** `/refresh` and 3 × 200.
  - Expiry, reactive path: a corrupted token gave 3 × 401, **1** `/refresh` and 3 × 200.
  - Natural expiry: signed in, backgrounded for 16 minutes until the real access token expired, then foregrounded. The AppState focus refetch did exactly 1 `/refresh` (200) and then `GET /api/me` 200, with no sign-out.
  - Revoke-all from a second "device" (curl): the old access token still works (as specified), and the next refresh got 401, so the app went back to login and stayed there after a cold start.
  - Airplane mode: an offline banner, clear "Can't reach the server" errors, no crash and no sign-out, including during an expired-token refresh and on a cold start while offline. After reconnecting, the kept refresh token rotated normally.
  - Logout offline: login screen at once, and still after a cold start. The server session survives until it expires, as documented. Logout online calls `/logout` (204) and deletes the row.
  - `npm run typecheck`, `CI=1 npx expo lint --max-warnings 0` and `npx expo-doctor` (20/20) are clean. Backend `tsc` and eslint on the touched files are clean, and e2e is 45/45 twice back to back.
  - Reviewed by a 4-lens adversarial review workflow: 11 confirmed findings, 10 fixed in this phase. The 11th, the live-app email-wildcard bug, was fixed separately on `main` (`6ea9735`) and merged back.
- **Not verified:**
  - The real splash screen: Expo Go and dev builds show the app icon, so check it in a release build (Phase 11).
  - iOS: there is no Mac here.
  - A physical phone on the LAN (Windows Firewall rule). Expo Go on a physical device may still be SDK 57 in the Play Store, and Phase 2 needs a dev build anyway.
- **Leftovers / notes for later phases:**
  - Icons and splash images are still template placeholders; the splash background is brand green (Phase 11).
  - A logout that fails offline leaves the server session alive until it expires. Retrying a pending logout once back online is optional polish.
  - Rotate `NEXTAUTH_SECRET` in any local `.env` that ever ran dev login, especially if it was ever the same as production's. Untagged dev cookies minted before Phase 1 can't be rejected any other way.
  - The test server must not run on a public tunnel; see `mobile/README.md`.

---

## Phase 2 — Google sign-in (Android) ✅

**Goal (as planned):** real Google sign-in on Android and iOS dev builds, an EAS `development` profile, Android OAuth clients, and the error states (cancelled, no Play services, network, 503).

**Decisions (user, 2026-10-17):**
- **Android-first.** iOS (Google on iOS plus Sign in with Apple, App Store rule 4.8) waits until the user decides how to handle Apple's private-relay emails. Until then iOS shows "Sign-in on iPhone is coming soon".
- **Accounts get their own guided phase (2A).** Claude walks the user through creating each missing account one at a time, then the credentials go in. So the real-account acceptance moved to Phase 2A.
- Dev builds: local `npx expo run:android` first, with an EAS `development` profile prepared.

**Changed from the plan:** not `@react-native-google-signin/google-signin`. Its free version runs on Google's legacy Sign-In SDK, which Google removed from `play-services-auth` 22.0.0 (2026-08-26) and calls "no longer supported" since Sept 2026. Its Credential Manager version is paid. Research compared `react-native-nitro-google-signin` with our own module, and an independent judge picked our own: first-party code only, real error codes, no C++ build, nothing cached at rest. Details in `mobile/README.md` §5.

**Handoff:**
- **App** (`mobile/`):
  - `modules/google-credential/`: a local Expo module (Kotlin, Android only, autolinked from `modules/`).
    - Calls Credential Manager's "Sign in with Google" button flow (`GetSignInWithGoogleOption`, web client as `serverClientId`) and returns only the ID token.
    - Errors carry explicit `ERR_*` codes, so they survive R8. A Kotlin in-flight guard covers double taps.
    - `OnNewIntent` cancels a pending request, because a launcher relaunch (MainActivity is `singleTask`) destroys the chooser, which on Android ≤13 never reports back.
    - `signOutAsync` clears the credential state.
    - Pins: `androidx.credentials` 1.6.0, and `googleid` **strictly 1.2.0** (1.2.1 has Kotlin 2.4 metadata, which RN 0.88's Kotlin 2.2 can't read).
  - `src/auth/google-sign-in.ts`:
    - loads the module with `requireOptionalNativeModule`, so Expo Go and older builds show a "needs a dev build" state instead of crashing;
    - support states;
    - an offline pre-check via TanStack's `onlineManager`;
    - maps codes to reasons. A user cancel resolves `null`, which the UI shows as nothing.
  - `src/api/client.ts`: `signInWithGoogleIdToken`. It shares `completeSignIn` with dev login, so the generation counter, storage queue and revoke-on-storage-failure behave the same.
  - `src/auth/auth-context.tsx`: `signInWithGoogle()` returns `'signedIn' | 'cancelled'`. Sign-out also clears Google's remembered account.
  - `login.tsx`: the Google button, with dev login below it in dev builds only, sharing one lock.
  - `error-message.ts`: `googleSignInErrorMessage`. Dev builds append the native code.
  - `config.ts`: `GOOGLE_WEB_CLIENT_ID`, validated. `strings.ts` holds the new copy.
  - `components/button.tsx` now has an explicit `accessibilityLabel`. Without it, Android kept announcing "busy" after loading ended.
  - `plugins/with-local-debug-keystore.js` signs local builds with `%USERPROFILE%\.android\splitkaro-debug.keystore`, not the public RN template key.
    - It fails the prebuild if the key is missing, and refuses a key inside the project.
    - It is idempotent, and skips EAS builds.
    - This PC's key has SHA-1 **`9D:05:27:7C:08:F4:AD:3E:89:EA:2F:EA:92:DB:53:26:6A:30:FB:23`**, verified on the built APK with `apksigner`.
  - `plugins/with-windows-cmake-object-path.js` sets `expo.android.cmakeObjectPathMax=0` on Windows. Without it, the C++ codegen fails with "Filename longer than 260 characters".
  - Other app changes:
    - added `expo-dev-client`; bumped `expo` to 58.0.14 and `expo-router` to 58.0.23;
    - prebuild changed the `android`/`ios` npm scripts to `expo run:*`;
    - `eas.json` has a `development` profile (no `projectId` yet; that comes in 2A);
    - `.env.example` gained `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID`, and `.gitignore` gained `*.keystore`;
    - `README.md` was rewritten (dev-build workflow, Google setup, error table).
- **Backend** (`expense-ai/`, no route or schema change, no migration):
  - `src/lib/users.ts`:
    - `upsertSignedInUser` survives parallel first sign-ins (the unique-email race used to give the losers 500).
    - `findUserByEmail` prefers the exact lowercase row over a legacy mixed-case duplicate. Picking the duplicate made the email rewrite hit the unique index (500 on every attempt).
    - Both are shared with **web** Google sign-in. They reach the live app only when this branch merges, unless the user wants them cherry-picked to `main` sooner.
  - `scripts/mock-google-jwks.mjs`: a dev-only preload that answers the JWKS fetch from a file. It is guarded by non-production and a local `DATABASE_URL`, and the private key stays in the test process.
  - `scripts/e2e-google-auth.mjs`: 46 checks (47 with `GOOGLE_MOBILE_CLIENT_IDS`). It covers key-fetch failure modes → 503, claims, alg/kid attacks, wildcard emails, duplicate rows, races, body validation and rate limit. Recipe: "Local test database" above.
- **This PC's setup** (done):
  - JDK 17 via `JAVA_HOME` (Android Studio's JBR is 25);
  - SDK `platforms;android-37.0`, `build-tools;37.0.0`, `ndk;27.1.12297006`;
  - AVD **`Pixel_6_API_36_Play`** (Android 16, Play services 25.08). Boot it with `emulator -avd Pixel_6_API_36_Play -no-audio -dns-server 8.8.8.8,1.1.1.1`;
  - the private debug keystore.

  The old `Pixel_6_API_34` (`google_apis`) has Play services 23.18, which can't serve Sign in with Google, so don't use it for Google tests.
- **Acceptance run** (2026-10-17):
  - Backend:
    - Google e2e 46/46 and 47/47; mobile e2e 45/45; `tsc` and eslint clean.
    - Race, before/after, at function level: old code failed in 9 of 10 rounds (P2002); fixed code 0 of 10. The dev server staggers requests, so the e2e race check passes either way: it's a regression guard only.
    - Duplicate rows, before/after through the route: 500, then 200.
  - App, on `Pixel_6_API_36_Play` with a dev build:
    - Google's "Choose an account — to continue to SplitKaro AI" chooser opens.
    - Backing out is silent. Play services reports a real cancel as `[16] Cancelled by user.`, which the first version misread as "reauth failed". Found on device and fixed.
    - Home, then the launcher icon, mid-flow: logcat shows "Cancellation invoked from the client", and the button unlocks.
    - Airplane mode: "Couldn't reach Google", with 0 Credential Manager calls.
    - Double tap: exactly 1 credential request.
    - Dev login and sign-out regression: `/logout` 204, the session row deleted, and `ClearCredentialStateOperation` succeeded.
    - On the old API 34 image the request fails as `ERR_NO_CREDENTIAL`, and the error mapping showed the right message.
  - `npm run typecheck`, `CI=1 npx expo lint --max-warnings 0` and `npx expo-doctor` (20/20) are clean.
  - Reviewed by a 5-lens adversarial workflow (50 agents): 13 confirmed findings, all fixed.
- **Not verified** (needs Phase 2A or later):
  - A real Google account signing in, and "same email as the web lands on the same user id" with a real token. The e2e covers this with test-signed tokens.
  - A real wrong-audience token.
  - The app's UI for a server 401/503 and for misconfiguration (`ERR_DEVELOPER_CONFIG` / `ERR_ACCOUNT_REAUTH_FAILED`). These need a Google account on the device.
  - Android ≤13 (the Play-services fallback path, which the relaunch fix mainly targets): no API ≤33 Play image was tested.
  - A minified (R8) release build, to confirm `error.code` survives.
  - EAS builds.
- **Leftovers / notes:**
  - The repo-root `.gitignore` ignores every `package-lock.json`, so EAS installs `mobile/` without a lockfile. Decide in 2A.
  - `npm audit` reports 27 advisories, all transitive in Expo/RN tooling. Only `--force` (breaking) fixes them; left alone.
  - Google's sign-in button branding (the "G" logo and guidelines) is for Phase 5/11.
  - Q26 (server nonce) and Q27 (web sign-in skips `email_verified`) are Phase 3 decisions.
  - The debug keystore is per PC. Another machine needs its own key and its own Android OAuth client.

---

## Phase 2A — Accounts & credentials (guided, one account at a time)

**Goal:** finish Phase 2's real-account acceptance by setting up the external accounts with the user.

**Progress (2026-10-17, done in the Phase 2 chat at the user's request):**
- ✅ **Step 1, Google Cloud.**
  - The website's OAuth project is **Split-Karo** (number `701058166095`, ID `split-karo-491319`), with web client `701058166095-pv52…`.
  - Android client "SplitKaro Android" was created there for `com.splitkaro.app` with SHA-1 `9D:05:…:FB:23`.
  - A first attempt landed in another project (`94765799379`, a Firebase one) and was deleted. The user can open Split-Karo with their own Google account. The git history suggests Anurag set up Google login (`441d9db`).
- ✅ **Step 2, real sign-in**, on the user's **physical phone**: Redmi 9 (M2004J19C), Android 12 / MIUI, Play services 26.32. Run over USB with `adb reverse tcp:8081 tcp:8081` and `adb reverse tcp:3100 tcp:3100`, and `EXPO_PUBLIC_API_URL=http://localhost:3100` in `.env.local`. The server ran without the JWKS mock.
  - `shivamtrialss@gmail.com` was pre-inserted as a "website" user. A real Google sign-in returned 200 and landed on **that same user id**; still one row, and the name became the Google name (Q16).
  - Session row: `google` / `android` / `M2004J19C`.
  - Force-stop and cold start: still signed in (only `GET /api/me 200`, no new sign-in).
  - Sign out: `/logout` 204 and the credential state cleared. Signing in again gave 200, with one session row left.
- ⚠️ **Opening the dev build from the launcher icon crashes on this phone.** The crash is `IllegalArgumentException: Activity client record must not be null`, in framework code only. Cause: expo-dev-launcher's `DevLauncherController` (in `src/debug`, so dev builds only) restarts MainActivity with `CLEAR_TASK` right after launch, and Android 12/MIUI trips over it. The Android 16 emulator didn't crash. Workarounds while testing: reopen from Recents, or `adb shell am start -a android.intent.action.VIEW -d "exp+splitkaro-ai://?__expo_url=http%3A%2F%2Flocalhost%3A8081"`. **Phase 11:** confirm a release build opens from the icon on this phone.
- Note: `expo run:android --device <serial>` builds only that device's ABI. The emulator APK (x86_64) won't install on the phone (`INSTALL_FAILED_NO_MATCHING_ABIS`), so rebuild per device type. On MIUI the install can drop the USB connection mid-way; `adb install -r` the APK again.
- ✅ **Step 2 error states with the real account** (2026-10-17):
  - Server stopped: "Can't reach the server at http://localhost:3100…".
  - JWKS mock serving `{"outage":true}`: server 503, then "Google sign-in is temporarily unavailable…".
  - **Unregistered signing key** (the same APK re-signed with a throwaway key via `apksigner`): on Android 12 this is **`ERR_ACCOUNT_REAUTH_FAILED`** ("16: Account reauth failed", not `ERR_DEVELOPER_CONFIG`). The dev hint pointed at the SHA-1, and no request reached the server.
- ✅ **Step 3, wrong-audience real token.** An OAuth Playground `id_token` for the same verified email (aud `407408718192.apps.googleusercontent.com`) got 401 `Invalid Google sign-in token`, and no user row was created or changed. Uninstalling the app leaves its server session until it expires (expected; noted in Phase 1).
- ✅ **Step 4, Expo/EAS** (2026-10-18):
  - The Expo CLI is logged in as `luckythesinner`. The project **`splitkaro-ai`** is owned by **`luckythesinners-team`** (the user's choice) with projectId `ef9d6f71-9fcb-4d0f-a50f-2dadeeb35551`; `app.json` has `owner` and `extra.eas.projectId`.
  - `mobile/package-lock.json` is now tracked (a `!mobile/package-lock.json` exception in the root `.gitignore`; `expense-ai/package-lock.json` was already tracked).
  - **eas-cli on Windows ignores nested `.gitignore` files**: it compares backslash paths against forward-slash prefixes. A build from this PC would have uploaded `mobile/.env.local`, `expense-ai/certificates/localhost-key.pem`, generated `android/` and the web app. A root **`.easignore`** (which replaces all `.gitignore`s for EAS) now uploads only `mobile/` sources: 1.5 MB, checked with `eas build:inspect --stage archive` and against eas-cli's own `Ignore` class with Windows paths. Re-check after editing it.
  - The first `eas build -p android --profile development` created the EAS keystore, then hit a transient 503; the retry built in about 20 min. The APK is universal (arm64, armv7, x86, x86_64). **EAS keystore SHA-1 `DE:0E:AA:84:21:BB:7D:28:62:29:C6:2C:96:5F:18:D9:2C:E6:2A:54`**, registered as "SplitKaro Android (EAS)" in Split-Karo. `eas credentials` is interactive-only, so the SHA-1 was read from the APK with `apksigner verify --print-certs`.
  - MIUI kept cancelling `adb install` for the 270 MB APK (`INSTALL_FAILED_USER_RESTRICTED`), so it was `adb push`ed to `/sdcard/Download` and installed from File Manager.
  - Real Google sign-in from the EAS build returned 200 and landed on the same user id; `/api/me` 200; no crashes.
- Split-Karo now has three OAuth clients: the web client `701058166095-pv52…`, "SplitKaro Android" (this PC's debug key) and "SplitKaro Android (EAS)".
- **Phase 2A is done.** Still open for later: the Apple Developer account (with the iOS decision), the Play Console and the Play App Signing SHA-1 (Phase 11), and a release build opened from the icon on MIUI (Phase 11).

**How to run it:** take one account at a time.
- First ask whether the account exists.
- Then guide the user through the console step by step. The user does the clicks and types their own passwords; Claude never handles them.
- Add the resulting IDs and verify, before moving on to the next account.
- Client IDs and SHA-1s aren't secrets. Client secrets and tokens don't go into chat.

**Steps:**
1. **Google Cloud**, in the project that owns the web `GOOGLE_CLIENT_ID` (the live NextAuth client):
   - Confirm the user can open Google Auth Platform > Clients and sees that web client (compare the ID with `expense-ai/.env`).
   - Create client > **Android**: package `com.splitkaro.app`, SHA-1 `9D:05:27:7C:08:F4:AD:3E:89:EA:2F:EA:92:DB:53:26:6A:30:FB:23` (this PC's private debug key). **Never** register the public RN key `5E:8F:16:…:F6:25`.
   - Leave Audience and publishing status alone: `openid`/`email`/`profile` are exempt from Testing limits and verification.
   - Don't put the Android client ID anywhere (not in `GOOGLE_MOBILE_CLIENT_IDS`).
2. **Real sign-in** on `Pixel_6_API_36_Play`:
   - Run the server recipe **without** the JWKS mock.
   - Before signing in, insert a `User` row with the account's email into the test DB, to stand in for the web account.
   - The user signs in through the chooser ("Add another account" if the device has none).
   - Check that `/api/me` returns the inserted id.
   - Then check:
     - kill and reopen: still signed in;
     - sign out, then sign in again: the chooser shows;
     - server stopped: "Can't reach the server";
     - server restarted with the mock serving `{"outage":true}`: "temporarily unavailable".
   - Misconfiguration: build once with an unregistered key (`SPLITKARO_DEBUG_KEYSTORE=<another key>`, `npx expo prebuild --clean`, run). Record which code Android 16 returns.
3. **Wrong-audience real token:** OAuth 2.0 Playground with scope `openid email`. Copy the `id_token` (its aud is `407408718192.apps.googleusercontent.com`) and POST it to `/api/mobile/auth/google`: expect 401 `Invalid Google sign-in token`. Revoke the Playground's access afterwards.
4. **Expo account + EAS:**
   - Create a free Expo account if none exists, then `npx eas-cli@latest login`.
   - Before the first build:
     - decide on tracking `mobile/package-lock.json`;
     - check what EAS would upload from this monorepo (it archives from the git root); add a `.easignore` if `expense-ai/` would go up.
   - `npx eas-cli@latest init` (writes `extra.eas.projectId` and `owner`).
   - `npx eas-cli@latest build -p android --profile development`. EAS generates the keystore.
   - `npx eas-cli@latest credentials -p android` shows the SHA-1. Create a second Android OAuth client for it.
   - Install the APK, run `npx expo start`, and sign in.
5. **Optional:** a physical Android phone (USB debugging; Windows Firewall rules for ports 3100 and 8081).
6. **Not in 2A:** the Apple Developer account (with the iOS decision) and the Play Console (Phase 11).

**Acceptance:**
- A real Google account signs in on the local and the EAS dev builds.
- A pre-existing email lands on the same user id.
- The Playground token gets 401.
- The error states above are observed and recorded.
- Both e2e suites still pass.

---

## Phase 3 — Backend hardening I: security & privacy

**Goal:** close the access-control and privacy gaps found while mapping the API. They affect the live web app today, not just mobile.

**Method:** for each item, **reproduce it first** against the local test DB, with a script or curl added to `expense-ai/scripts/` where useful. Then fix it in the route or service, and re-run to show the fix. If a claim doesn't reproduce, record that and move on. No schema changes are expected; if one becomes necessary, stop and ask.

**Scope:**
- ✅ **Email lookups treated `_` and `%` as wildcards (live account-takeover risk).** Found in Phase 1. Fixed in `6ea9735` and shipped to production through `main` on 2026-10-17 (Vercel deploy succeeded).
  - Cause: Prisma compiles `email: { equals, mode: "insensitive" }` to a bare `ILIKE`. A Google sign-in as `a_rav@x.com` landed on `aarav@x.com`'s account and overwrote its email and name. The same lookup resolved the caller's session email in every route.
  - Fix: every case-insensitive email filter now goes through `emailMatches()` in `src/lib/users.ts`. It matches the exact lowercase address, or an escaped case-insensitive pattern for older mixed-case rows.
  - Verified before and after on local DBs, on `main` and on this branch after merging: 7 attack cases blocked; legitimate lookups, adding members and the caller's own routes unchanged; e2e 45/45. **Recheck the escaping if Prisma is upgraded.**
  - **Open follow-up (user decision):** the fix stops new takeovers but can't undo one that already happened. A **read-only** query on production (or a snapshot) can look for a user whose email, used as an `ILIKE` pattern, matches another user's email.
- **Q4:** a member who left or was removed can still read group detail, including UPI IDs, from cache. `GET /api/groups/:id` serves the cache before checking membership, and leave/remove don't clear the departed member's cache key.
- **Q3:** `POST /api/groups/:id/parse` has no membership check, length cap or rate limit. It returns member user ids and sends member names to Gemini. Malformed JSON gives 500 before the auth check.
- **Q9:** guests can be promoted to admin. Adding by email is open to any member and ignores archived groups. Archived groups still accept expenses and settlements. Ask the user which of these are intended.
- **Q16:** `PUT /api/me` doesn't clear caches, so a changed UPI ID or name stays stale for group-mates. Google sign-in overwrites a user-chosen name (decision for the user).
- Malformed JSON and wrong field types return 500, and some routes return raw Prisma or JS error text as 400. Return clean 400 `{ message }` errors without internals. UPI IDs and emails must never appear in error text or logs.
- **From Phase 2:**
  - **Q27:** web Google sign-in (NextAuth `jwt` callback) links by email without checking `email_verified`; the mobile route requires it.
  - **Q26:** a server-issued, single-use nonce for mobile Google sign-in (replay protection). The native module already accepts one; decide whether sign-in may fail closed while Redis is down.
  - Phase 2 fixed two `users.ts` bugs that also affect web sign-in (the first-sign-in race, and a legacy mixed-case duplicate row blocking sign-in). They are on this branch only. A **read-only** query sizes the duplicate case on live data: `select lower(email), count(*) from "User" where not "isPlaceholder" group by 1 having count(*) > 1`. Ask the user whether to cherry-pick the fix to `main`.

**Acceptance:** every confirmed item has a before/after reproduction, the web app still works in the browser for those flows, typecheck and lint are clean, and both e2e auth scripts pass.


**Decisions (user, 2026-10-18):**
- **Fixes stay on `feature/native-app`.** Nothing went to `main`, so the live site keeps these gaps until the branch ships (Phase 11).
- **Q9:** guests can't be admins, and adding by email is blocked on archived groups. Any member may still add by email, and archived groups still take expenses and settlements.
- **Q16:** a sign-in (web or mobile) never overwrites a non-blank stored name.
- **Q27:** web Google sign-in requires `email_verified === true`.
- **Q26:** mobile Google sign-in needs a server-issued single-use nonce, and fails closed (503) when Redis is down.
- **UPI IDs (found in the audit):** group detail shows another member's `upiId` only when the viewer currently owes them **and** they have acted in the group (created it, or have any Activity row in it). Guests are always `null`. Add-by-email takes at most 25 emails per request and is rate-limited.
- **Individual payments (found in the audit):** someone who didn't pay sees only the payer and their own share. No emails, and no co-participants in friends or the activity feed.
  - So only the payer edits an individual payment (403 for other participants). For a guest payer, the guest's owner acts as the payer.
- **Bot linking (found in the audit):** the link page now asks for confirmation, and only `POST /api/{telegram,whatsapp}/link` links. Before, opening a link minted for an attacker's chat linked the victim's account to it.
- **Live-data checks:** Claude wrote read-only SQL and the user runs it (below).

**Handoff:**
- **Method.** First a 7-agent read-only audit (about 60 findings). Then a repro suite was written and run against the **unfixed** code: 265 of its 462 checks failed, every one a genuine reproduction. Then 8 implementers with disjoint files, two adversarial review rounds (64 agents; 21 findings survived refutation, all fixed or listed below), and a docs pass.
- **Test suite:** `expense-ai/scripts/e2e-security.mjs` with modules in `scripts/e2e-security/`: cache, parse, permissions, identity, errors, privacy, linking. Run `node scripts/e2e-security.mjs [areas…]` in the recipe's shell.
  - Every run creates fresh users and groups tagged with a run id, and never touches the seeded fixtures. It aborts unless the server uses the local test DB, and refuses a non-local `REDIS_URL`.
  - Some checks read the dev server's stdout for leaked canaries. Point `E2E_SERVER_LOG` at the file `next dev` writes to; if the file can't be read, those checks fail.
- **Final results** (2026-10-18, fresh server):
  - `e2e-security.mjs` 523/523
  - `e2e-google-auth.mjs` 72/72 (the `GOOGLE_MOBILE_CLIENT_IDS` check is skipped unless that variable is set)
  - `e2e-mobile-auth.mjs` 45/45
  - `E2E_REDIS_DOWN=1 node scripts/e2e-google-auth.mjs` 2/2, with dev-redis stopped: the nonce is still issued, and sign-in returns 503 in about 2.5 s. With Redis down, `PUT /api/me` answered in 53 ms.
  - Backend `tsc` is clean, and every touched file has no new lint problems. `groups/[groupId]/page.tsx`, `VoiceExpenseModal.tsx` and `SoloExpenseModal.tsx` keep their earlier `any` errors.
  - In the app, `npm run typecheck` and `expo lint` are clean.
- **Backend changes** (`expense-ai/`; no schema change, no migration):
  - **New `src/lib/http.ts`:** `readJsonObject`/`invalidBody` (400 `Invalid request body`), `RequestError`, `errorResponse`, and `logRouteError`, which logs only an error's name and code.
    - Every route checks auth first, then parses the body.
    - Services throw `RequestError` for safe messages, and anything else becomes a logged 500 `Something went wrong`.
    - No raw Prisma, JS or Redis text reaches a response. Prisma uses `errorFormat: "minimal"`.
  - **Caches and membership (Q4):**
    - Group detail checks membership before the cache.
    - Leave, remove and group delete clear the departed users' keys (`invalidateGroupCaches(groupId, departedUserIds)`).
    - The SSE stream unsubscribes from a group on the user's own MEMBER_LEFT or MEMBER_REMOVED, re-reads memberships once after subscribing, and ends the stream if its Redis connection drops.
  - **Parse (Q3):**
    - membership is required;
    - 1000 / 3000 character caps;
    - a shared per-user bucket of 20/min and 300/day; a 429 carries `code` and `Retry-After`;
    - the AI gets opaque member handles, never emails or user ids;
    - `{ message }` everywhere.
    - Insights: 30 AI calls per hour per user. Month and year are validated (400).
  - **Identity:**
    - `upsertSignedInUser` keeps chosen names.
    - The jwt `update` path reads the name from the DB.
    - The web `signIn` callback refuses unverified Google emails (`/login?error=EmailNotVerified`).
    - `PUT /api/me` validates types and caps at 100 characters, then clears the caches that show the user to others and publishes `PROFILE_UPDATED`/`MEMBER_UPDATED`. That fan-out is bounded to 2 s.
    - `users/find` returns `{id, name}`, allows 20 lookups per minute per user, and refuses your own email.
  - **Privacy:**
    - `displayName()` replaces every `name || email` fallback in activity text and labels.
    - New MEMBER_ADDED metadata stores ids and names.
    - The activity feed drops user emails, strips legacy email metadata, and redacts emails outside quoted text in old messages.
    - The legacy group expense and settlement routes return no emails.
    - The solo detail, friends and the feed are trimmed for non-payers.
  - **Nonce (Q26):**
    - `POST /api/mobile/auth/google/nonce` returns a stateless HMAC-signed nonce (10 min; nothing stored on issue).
    - Sign-in checks it after the signature and claims, then marks it used with `SET NX`. Redis failure gives 503.
    - Mobile auth routes return `Invalid request body` for non-object bodies.
  - **Linking:**
    - `/start` stores the chat's display identity with the token.
    - The pages render a confirmation (`ChatLinkConfirm`), and the POST consumes the token atomically.
    - 409 if the chat belongs to another account; 410 if the token is used or expired.
    - The WhatsApp webhook guards against unexpected payload shapes.
    - Bot labels never fall back to email.
  - **Live-data audit:** `scripts/live-audit-phase3.sql`, a `READ ONLY` transaction that outputs ids and counts only. It checks:
    1. wildcard-email exposure;
    2. takeover pairs;
    3. overwritten rows;
    4. case-duplicate emails;
    5. guest admins and groups with no real admin.

    It was verified on crafted rows in the test DB.
- **App changes** (`mobile/`):
  - The app fetches a fresh nonce for every Google attempt and passes it to Credential Manager.
  - 429/503/expired map to the existing error strings.
  - `README.md` is updated.
  - **Old builds can't sign in with Google against this server** (401 `Invalid Google sign-in token`): the app must have the new JS. A dev client picks it up from Metro.
- **Web changes:**
  - The settle toast covers a hidden UPI ID.
  - Add-member errors list the failing addresses.
  - Parse modals show rate-limit and daily-limit messages.
  - Edit is hidden on individual payments you didn't pay.
  - A parsed suggestion always creates a new expense (it used to reuse a stale edit id and overwrite an old one).
  - The realtime hook also refreshes friends and individual payments.
  - New locale keys are in en, hi and or.
- **Docs:** `API_CONTRACT.md` and `api-types.ts` were rewritten against the code. §8: Q3, Q4, Q9, Q16, Q26 and Q27 are resolved.
- **Not verified:**
  - **Web flows in a real browser.** Web Google sign-in (the unverified-email refusal and name keeping) can't be driven over HTTP. Settle-up with hidden UPI IDs, bot linking, and the parse modals were checked only through the API.
  - **Google sign-in with the nonce on a phone.**
  - **The Gemini path**, because tests use a dummy key. The prompt's member handles were checked by reading the code.
  - **The WhatsApp webhook guard end to end**, because there is no `WHATSAPP_APP_SECRET` locally.
- **Open for the user:**
  - Run `scripts/live-audit-phase3.sql` in the Supabase SQL editor and decide on any follow-up:
    - restoring taken-over accounts;
    - merging duplicates;
    - promoting a real admin in groups that have none.
  - Web sessions created earlier for an unverified Google email stay valid until they expire. Only rotating `NEXTAUTH_SECRET` ends them, and that signs everyone out.
  - Names that Google sign-ins already overwrote can't be restored.
- **Left for Phase 4** (correctness, not security), plus notes:
  - Q9-3: the last-admin and last-member guards are check-then-act, so concurrent requests can race past them.
  - Group PUT/DELETE tell an existing group (403) from a missing one (404).
  - Batch isn't atomic on a DB failure, and has no size cap.
  - `transactionDate` has no range bound (an out-of-range date is a clean 500).
  - Solo DELETE stays open to any participant.
  - The solo POST fan-out misses a payer who isn't in the split (Q11).
  - The SSE stream checks auth only at connect.
  - `deleteUserCacheKeys` uses `KEYS`.
  - The bot parsers have no rate limit.
  - The email redaction in old activity messages is a quote heuristic: an email-shaped guest name shows as "Someone".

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
- **From Phase 3:** the items under "Left for Phase 4" in the Phase 3 handoff (admin-guard races, the group existence oracle, batch size cap, `transactionDate` range, solo DELETE rules, the Q11 payer fan-out, and the rest).

**Acceptance:** same as Phase 3, plus the web's add/edit/settle flows were checked in the browser against the local DB.

**Decisions (user, 2026-10-18):**
- **Group delete:** blocked with 409 `GROUP_UNSETTLED` while anyone in the ledger has a balance (members, guests and people who left).
- **Old routes** `POST /api/groups/:id/expenses` and `/settlements`: fixed in place. They share the main routes' services, validation, locks, cache clears, events and idempotency.
- **Individual payment DELETE:** payer only, the same rule as edit (a guest payer's owner acts as the payer).
- **Idempotency keys** on every create POST. If Redis is down, the write is saved without dedup (fail open).
- **Balances use the whole ledger**, including people who left. An expense that involves someone who left can't be edited or deleted (409 `EXPENSE_HAS_FORMER_MEMBER`).
- **Turning simplify off** is blocked (409 `FORMER_MEMBER_BALANCES`) while someone who left still has pairwise amounts.
- **Limits:** amount ≤ ₹10 crore, rounded to paise; descriptions ≤ 200; group and guest names ≤ 100; dates from 2000-01-01 to a year ahead; batch ≤ 100; splits ≤ 500; body ≤ 256 KB. Unknown categories still become OTHER.
- **Settling with people who left** (2026-10-21): any current member may record a payment to or from someone who left, up to that person's shown balance.
- **The configurable who-can-edit setting** stays a separate feature (it needs a schema change): any member still edits group expenses among current members.

**Handoff:**
- **Method:**
  - A 6-agent read-only audit, with live probes.
  - A tests-first suite written and run against the **unfixed** code: about 690 of its checks failed, each one a genuine reproduction.
  - 3 foundation agents, then 5 builders with disjoint files, then an integrator.
  - A browser check in headless Chrome.
  - Two adversarial review rounds (150 agents). 22 findings and then 9 survived refutation; all are fixed.
  - A docs pass.
- **Test suite:** `expense-ai/scripts/e2e-correctness.mjs` with modules in `scripts/e2e-correctness/`: validation, lifecycle, solo, personal, concurrency, realtime, bots, and resilience.
  - It reuses `scripts/e2e-security/lib.mjs`, so it has the same safety guards (local DB and local Redis only, fresh tagged data per run).
  - `resilience` runs only when named, against `dev-redis.mjs --chaos`.
  - The recipe above has the env vars it needs.
- **Final results (2026-10-21, fresh DB):** `e2e-correctness.mjs` 1481/1481; `resilience` 140/140; `e2e-security.mjs` 532/532; `e2e-mobile-auth.mjs` 45/45; `e2e-google-auth.mjs` 72/72; browser checks in headless Chrome 36/36 (add, edit, invalid input, settle, delete refused then allowed, payer-only Delete, double submit), 14/14 (settling with someone who left) and 19/19 (payment retry after a lost response or a reload, realtime reconnect). The browser scripts live in the session scratchpad, not the repo. Backend `tsc` is clean; eslint reports no new problems in any changed file versus HEAD.
- **Backend changes** (`expense-ai/`; no schema change, no migration):
  - **New `src/lib/validation.ts`:** `parseMoney`, `parseSplits`, `equalSplits`, `cleanText`, `parseTransactionDate`, `parseCategory`, `parseTransactionType`, `parseOptionalBoolean`, `readBoundedArray` and `LIMITS`. Every create and update route uses it.
    - Splits are reconciled so they sum exactly to the amount.
    - Leftover paise go to the payer.
    - A PUT keeps the stored category when `category` is omitted.
    - Unchanged legacy values (an old long description, a double-spaced group name, an old date) pass through untouched on PUT.
  - **New `src/lib/group-ledger.ts`:**
    - Row locks `lockGroupForUpdate`/`lockGroupForShare`, using parameterized `FOR UPDATE`/`FOR SHARE` with `SET LOCAL lock_timeout = '5s'`; a timeout gives 503 busy with `Retry-After`. Membership and settings changes take the exclusive lock; ledger writes take the shared one.
    - The full-ledger loader and the exit, delete and simplify-off guards.
  - **`debts.ts` works in integer paise**, so nets always sum to zero. A balance counts if it is at least ₹0.01: every blocking balance is shown and can be settled, and "settled" means exactly zero. Legacy half-paisa rows (12.125) round the same way on both sides.
  - **Group detail and list** now show rows for people who left, with `isFormerMember: true`.
  - **Exit rule:** with simplify on, the leaver's net must be zero; with it off, every pairwise amount must be zero. A refusal is still 400 with the same message, now with `code: "MEMBER_UNSETTLED"`.
  - **Group delete:**
    - runs in one locked transaction;
    - detaches guests that rows outside the group still reference;
    - deletes the group's expenses and settlements explicitly (the RESTRICT foreign keys made the cascade order fragile);
    - publishes the new `GROUP_DELETED` event.
  - **Non-members get 404 `Group not found`** on group PUT/DELETE, expense and settlement create, add member and add guest, whether or not the group exists. Group GET detail and parse stay 403.
  - **Race-proof guards:** the last-admin and last-member guards, role change, leave and remove re-read state under the lock and use `deleteMany`/`updateMany` counts. Concurrent requests give one 200 and one 404, never a 500.
  - **Expense PUT/DELETE** lock the expense row before reading it. The `EXPENSE_DELETED` activity is written in the same transaction (exactly one row on a race), and a PUT racing a DELETE gives 404.
  - **Settlements:** both routes share one service. Settling with people who left follows the rules in "Decisions"; capped races re-run under the exclusive lock.
  - **Redis (`src/lib/redis.ts`):**
    - `withRedis`/`redisFailOpen` bound every operation to 500 ms, with time spent while the server process itself is stalled not counted.
    - A 5 s breaker, no offline queue, and a client destroyed on timeout so a late command can't land.
    - Publishing and cache clears never fail a committed write.
    - Cached GETs and `/api/events` don't hang.
    - There are no `KEYS` calls left.
  - **New `src/lib/idempotency.ts`:** `Idempotency-Key` on all 10 create POSTs.
    - A replay returns the stored response with `Idempotent-Replayed: true`.
    - A request still in flight gets 409 `IDEMPOTENCY_IN_PROGRESS`; a reused key with a different body gets 422 `IDEMPOTENCY_KEY_REUSED`.
    - Responses are kept 24 h. If Redis is down the request fails open.
  - **Caches:**
    - Personal summary and insights keys carry a per-user generation counter (`personal:gen:<uid>`), bumped by personal and group mutations, so insights are cleared by group changes too.
    - Personal DELETE always clears caches.
    - Batch is atomic and capped at 100.
  - **Individual payments:**
    - Fan-out reaches the caller, the payer, and old and new participants (Q11).
    - Solo balances are summed in integer paise.
    - Activities are filtered by participant in the DB (a Prisma JSON path on `metadata.participantIds`, so there is no 50-row platform window). `participantIds` never appears in responses.
  - **SSE:**
    - Re-checks every 60 s: token expiry, the user, the `MobileSession` row (via a new additive `sid` claim in mobile access tokens), and memberships. On failure it sends `event: reauth` and closes.
    - Redis or DB trouble gives 200 with a reconnect-later frame instead of 500.
  - **Bots:**
    - They share the 20/min and 300/day AI budget, plus a 20/min per-chat limit.
    - Input is capped at 1000 characters.
    - Drafts are claimed atomically and restored if a save fails; redelivered updates are deduped.
    - Personal saves are atomic, and group saves go through the locked service.
    - All HTML is escaped, and dates are in IST.
    - `/cancel` and `/unlink` clear every draft.
  - **`http.ts`:** `RequestError` carries an optional `code`. The P2025 → 404 and P2028/P2024/P2034/lock-timeout → 503 backstops are added, plus the 256 KB body guard.
  - **`scripts/dev-redis.mjs`:** `--chaos` adds `DEVCTL HANG|DOWN|ERROR|RESET`, and `--port` sets the port.
  - **Live-data audit:** `scripts/live-audit-phase4.sql`, a READ ONLY transaction that outputs ids and counts only. It sizes:
    - bad or duplicate splits;
    - off-paise rows;
    - amounts, lengths and dates outside the new limits;
    - guests used outside their group;
    - groups with no real admin;
    - balances of people who left;
    - ownerless guest-paid payments;
    - old activity rows without participants.

    It was verified on crafted rows.
- **Web changes:**
  - The server's `{ message }` is shown for failed add/edit/settle/update/delete/leave/remove; localized strings cover the new 409s.
  - A double submit can't create two rows: `useSubmitGuard` keeps one `Idempotency-Key` per logical submission (per row in the guest panel) plus a synchronous guard. A UPI payment confirmation stores its key with the pending payment, so a retry after a reload reuses it.
  - Delete on individual payments is payer only.
  - Rows for people who left get a "(left)" marker, a Settle button prefilled with the allowed amount, and a note.
  - Balance filters use ₹0.005, matching the server.
  - `maxLength` and date min/max are set on inputs.
  - On `GROUP_DELETED`, the app navigates away from the deleted group.
  - The realtime hook catches up on every connect and recreates a closed EventSource with capped backoff.
  - New keys are in en, hi and or.
- **Docs:** `API_CONTRACT.md` (new §1.9 validation, §1.10 idempotency, §1.11 balances; §2, §3 and §7 updated) and `api-types.ts` were rewritten against the code. §8: Q5–Q8 and Q10–Q13 are resolved, and new open questions Q28–Q33 are added.
- **Changed Phase 3 checks:**
  - In `errors.mjs`, an expense POST to an unknown group now expects 403 or 404.
  - In `permissions.mjs`, a non-member adding to an archived group now expects 404 `Group not found`.
  - Both follow from the 404 oracle fix.
- **Not verified:**
  - **iOS and the mobile app:** no app code changed in this phase.
  - **The Gemini path**, because tests use a dummy key.
  - **Real Telegram/WhatsApp delivery**, because outbound calls use dummy tokens. Webhooks were driven locally and reply text was checked only in code.
  - **Prisma pool exhaustion under the 5 s lock limit**; only the timeout itself was tested.
  - **Vercel's `after()`** for idempotency follow-ups; it was exercised only under `next dev`.
- **Open for the user:**
  - Run `scripts/live-audit-phase4.sql` (and the still-pending `live-audit-phase3.sql`) in the Supabase SQL editor. They show how much live data the new rules touch: legacy rows the web can only resend unchanged, groups with balances of people who left, and so on.
  - Decide the new open questions in `API_CONTRACT.md` §8 (Q28–Q33).
- **Leftovers / notes:**
  - Idempotency isn't exactly-once: a crash between the DB commit and storing the response leaves a 120 s window. True exactly-once needs a unique column (a schema change).
  - Fail-open cache clears during a Redis outage can leave caches stale for up to their TTL (120–300 s, 3 h for insights).
  - The 5 s lock limit applies to each wait, not to the request: a writer queued behind another waiter can wait about 5 s per place in the queue before its 503 (Postgres hands the queue on when the waiter ahead times out).
  - The activity filter has no index (a GIN index or participant table needs a migration, Q32).
  - Old solo EDITED/DELETED activity rows without participants stay visible to their actor only.
  - Guest-paid solo payments with no owner can't be edited or deleted (Q30).
  - Hardcoded English strings in `PaymentConfirmModal` predate this phase (Phase 5 i18n).
  - **The mobile app (Phases 7–8) should:**
    - send an `Idempotency-Key` per logical create and reuse it on retry;
    - map the new codes;
    - treat a 404 after a retried DELETE as success;
    - handle `reauth` by refreshing tokens and reconnecting.

---

## Phase 5 — Shared foundations

**Goal:** everything screens need, so Phases 6–8 are pure screen work.

**Decisions to ask up front:**
- **Q23:** should the screens the web hard-codes in English be translated in the app? There is also category-key drift.
- **Q24:** fix the web's colour inconsistencies, or match the web exactly?

**Scope:**
- **API types:** replace Phase 1's minimal `mobile/src/api/types.ts` with `docs/native-app/api-types.ts`, keeping `AuthUser`, `AuthTokens` and `MeProfile` compatible with `src/api/client.ts`. Verify each type against the actual route code, and correct both the type and the doc.
- **Query hooks:** extend `mobile/src/hooks/queries/` (Phase 1 added `use-me.ts` with key `["me"]`), and reuse the web app's query keys where it makes sense. Mutations invalidate through one helper, mirroring `cache-invalidation.ts`.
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

**Decisions (user, 2026-10-21):**
- **Q23: translate everything.** Every user-visible string in the app goes through the locale files, including the screens the web hard-codes in English. Hindi and Odia were drafted by Claude: **have a native speaker review them** before release.
- **Q24: fix in the app only.** Owed to you is always emerald and what you owe is always rose, never the accent colour or orange. The web keeps its current colours.
- **Locales: copy with a sync script**, not a shared package. The web's files stay the source of truth: you only ever edit `expense-ai/src/locales/*.json`, and the app re-copies them.
- **Font: Inter**, as on the web.

**Handoff:**
- **Sharing with the rest of the repo** (`mobile/scripts/sync-shared.mjs`):
  - It copies `expense-ai/src/locales/{en,hi,or}.json` → `mobile/src/locales/web/`, and `docs/native-app/api-types.ts` → `mobile/src/api/types.ts` (with a "generated" banner). **Edit the sources, never the copies.**
  - `npm start`, `npm run android` and `npm run ios` run it first (`pre*` scripts); `npm run sync-shared` runs it by hand. `npm run typecheck` runs it with `--check` and fails on drift. `npx expo start` on its own skips it.
  - The copies are committed because EAS uploads only `mobile/` (see `.easignore`). Without the sources (an EAS build), the script keeps the committed copies.
  - The check also enforces the app-only overlay (`mobile/src/locales/app/{en,hi,or}.json`, namespace `mobile`): every key in all three languages, except `mobile.dev.*`, which is developer text and English only.
- **Web locale changes** (JSON only, no web code; the web doesn't use these namespaces yet, and web `tsc` is clean):
  - `categories` is now one key per enum in camelCase (`bills`, `otherIncome`, …, 19 keys); the unused `utilities` key is gone.
  - New `months.long.*` / `months.short.*` and `apiErrors.*` (every server error `code` and user-facing message, with field names).
  - `or` gained the missing `personal.categoryEntries`. All three files have 573 keys, and every `{placeholder}` matches English.
- **API types:** a background check of `docs/native-app/api-types.ts` against the route code (about 150 types) found only two wrong comments, both fixed along with `API_CONTRACT.md`. The solo detail `debts` are whole paise, not raw sums, and the group list `members` are the first 2 characters of the name, not initials.
- **App** (`mobile/`; `mobile/README.md` §8 has the map):
  - **i18n:** `src/i18n/` has `LanguageProvider`/`useLanguage()` with the web's API (`language`, `setLanguage`, `t`). Keys are typed (`TranslationKey`), so a missing key fails `tsc`. Lookup: current language, then English, then the key. `src/constants/strings.ts` is gone.
  - **Errors:** `src/api/error-message.ts` maps server errors to translations by `code`, then exact message (76 messages, each checked verbatim against `expense-ai/src`), then the §1.9 and limit patterns (with translated field names), then status. Raw server text is never shown. `errorMessage(error, t, { userLookup })` now takes `t`, and `ApiError` gained `code`.
    - "User not found" means the caller's account is gone (shown as "session ended"), except on the email lookup: pass `{ userLookup: true }` there to get "No one has signed up with that email yet".
    - Not mapped on purpose: bot-linking messages (Phase 8, Q25) and auth-internal 400s (`idToken is required` and the like), which fall back to generic text.
  - **Theme:** `src/theme/palette.ts` holds the web's surfaces, dark overrides and 6 accent ramps, plus the semantic colours; `src/theme/tokens.ts` holds spacing, radius and typography. `useTheme()` gives `colors`, `font`, `scheme`, `mode` (system/light/dark), `setMode`, `accent` and `setAccent`. The mode is applied with `Appearance.setColorScheme`, so native UI (sheets, the keyboard) follows it.
  - **Font:** Inter 400-900 as one family (`src/theme/fonts.ts`, expo-font `FontFamilyDefinition`), loaded at runtime. If it fails to load, text uses the system font. Devanagari and Odia fall back to the system fonts on Android, which looks right.
  - **Preferences:** language, theme mode and accent live in AsyncStorage (`src/preferences/preferences.ts`). They are read before the splash hides, and an unknown or unreadable value falls back to its default.
  - **Primitives** in `src/components/ui/`: Text, Screen, Button, Input (label, error, hint, code-point counter), Card, ListItem, AmountText (`tone="balance"`), Avatar (Indic-aware initials), Badge, Chip, Segmented, Banner, EmptyState, ErrorState, Skeleton (respects reduced motion) and Sheet (Expo UI's native `BottomSheet`, from the SDK 58 docs, hosting React Native content). The old `components/button.tsx`, `constants/theme.ts` and `hooks/use-theme.ts` are gone.
  - **Helpers:**
    - `src/lib/currency.ts`: lakh grouping by hand; `scripts/check-currency.mjs` shows it matches the web's Intl output on 400,035 values.
    - `src/lib/categories.ts`: enums to keys, plus category inference.
    - `src/lib/dates.ts`: `formatDate` (with `utc` for `transactionDate`), `localDateString` and `transactionDateBounds`.
  - **Queries:**
    - `src/query/query-keys.ts` uses the web's keys.
    - Hooks in `src/hooks/queries/` cover me, groups, group detail (`isGroupGone`), member balances, activities, friends, solo guests, overview, group analytics, and personal summary/transactions/insights.
    - `invalidateAfter(queryClient, mutation)` in `src/query/invalidate.ts` implements the §4 table. A removed group is dropped from the cache, not refetched.
  - **Idempotency:** `apiRequest(path, { idempotencyKey })` sends the header, and `newIdempotencyKey()` uses `expo-crypto`.
  - **Screens:** login and home use the primitives and `t()`. The dev-only `/kitchen-sink` (guarded by `__DEV__`, opened from the dev card) shows every primitive, with switches for mode, language and accent.
  - **Packages added:** `@react-native-async-storage/async-storage`, `expo-crypto` and `@expo-google-fonts/inter`. The first two are native, so **a new dev build is needed**; an older dev client fails on launch.
- **Acceptance run** (2026-10-21), on a fresh local dev build on `Pixel_6_API_36_Play` against the local test DB server:
  - The kitchen sink renders every primitive in English/light, Hindi/dark, Odia/light (rose accent) and English/dark.
  - Under the rose accent, owed amounts stay emerald while brand spots turn rose (Q24).
  - Amounts show lakh grouping (₹12,34,567.5, −₹9,99,99,999.99), and ₹0.004 shows as a neutral ₹0.
  - Avatar initials first showed a half letter for "प्रिया". That was fixed and rechecked on the device.
  - The sheet sizes to its content and rises above the keyboard. Taps and text reach JS inside it (the counter read 6/200), and it closes both by swipe and from code.
  - Language, mode and accent survived a JS reload and a force-stop.
  - Phase 1 regression: still signed in after a cold start, and expiring the token then firing 3 parallel `/api/me` gave 3 × ok with exactly 1 refresh.
  - `npm run typecheck` and `CI=1 npx expo lint --max-warnings 0` are clean; web `tsc` is clean.
  - No backend route or auth code changed, so the e2e suites were not rerun.
  - **Review:** one independent review of the diff found 5 defects, all fixed after the on-device run:
    - "User not found" was shown as an email-lookup miss everywhere;
    - 27 rule messages (last member, last admin, payer/receiver and so on) fell through to "try again";
    - pull-to-refresh could spin while offline;
    - an empty `error` hid the Input hint;
    - the native `maxLength` counted UTF-16 units, not code points.

    The fixes were re-checked with typecheck and lint only, not on the device.
- **Not verified:**
  - **iOS** (no Mac): fonts (iOS reads the weight from each Inter file, not the family definition), the sheet, and `Appearance` overrides.
  - **The Input counter on an uncontrolled field, on a device.** Only the controlled path was seen working; the uncontrolled path shares its code.
  - **Screen readers** (TalkBack) on the new primitives.
- **Leftovers / notes:**
  - **Hot reload is unreliable on this PC:** edits sometimes didn't reach the app, even after a cold start. Restarting Metro with `npx expo start --dev-client --clear` always worked.
  - `npx expo-doctor` now fails one check: `expo`, `expo-router`, `expo-font` and `@expo/ui` are one patch release behind (`expo` 58.0.16 etc.), all released after Phase 2. Run `npx expo install --fix` and rebuild at the start of Phase 6.
  - Category icons aren't chosen yet (the web uses its own icon names). Pick an icon set in Phase 6.
  - The reused web keys in `groupDetail`, `groups` and `soloExpenseModal` may have drifted from the web's UI. Check each one as its screen is built (Phases 6-8).
  - The hardcoded English in the web's `PaymentConfirmModal` (Phase 4 note) is still there. The app has its own strings; fix the web when someone touches it.

---

## Phase 6 — Groups (read) ✅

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

**Decisions (user, 2026-10-22):**
- **Q20: add cursor pagination** (backend, additive).
- **Apple Developer: keep deferring** (free tier). Revisit before Phase 9 (iOS push) or Phase 11.
- **Icons: `expo-symbols`** (already installed): SF Symbols on iOS, Material Symbols on Android. No new native module.
- **Commits:** Phase 5 was committed first (`808a6aa`), then Phase 6 as its own commit. Both are local only.

**Handoff:**
- **Backend** (`expense-ai/`; no schema change, no migration; the web is unchanged):
  - **New `src/lib/group-detail-service.ts`:** `getGroupDetail()` is the old `GET /api/groups/:id` body, moved without behaviour changes: same check order, the 403 before the cache, the same cache key and TTLs, the solo branch and the UPI rule. That route now calls it.
  - **`GET /api/groups/:id/summary`:** the detail without `expenses`/`settlements`, plus `stats` (`expenseCount`, `settlementCount`, `total`, `myShare`, `iPaid`, `settledOut`, `categories`). These are the web's Insights arithmetic over every expense: the same float sums in the same order.
  - **`GET /api/groups/:id/feed?limit=&cursor=`:** expenses and settlements merged, newest first by `transactionDate` (settlements: `createdAt`), ties by id desc.
    - Keyset cursor (base64url `{t,id}`); `limit` 1-100, default 30.
    - 400 `Invalid limit` / `Invalid cursor` (checked right after 401).
    - Each item is the detail row plus `kind`.
  - **Both read the same cached detail**, so the checks, invalidation and realtime rules needed nothing new. Paging saves payload and client memory, not DB work: balances still need the full ledger. Each page re-reads the cached detail (one Redis GET of the whole group).
  - **Tests:** new `feed` area in `scripts/e2e-correctness.mjs`, 83 checks:
    - page walks at 6 sizes, ties, insert between pages;
    - every bad limit/cursor form;
    - 401/403/former member/unknown group;
    - summary vs the web's arithmetic for 3 viewers;
    - empty group;
    - solo paging and the non-payer trim;
    - no emails.
  - Docs: `API_CONTRACT.md` §2.1, §2.2C, §4, §5 and Q20 (resolved); `api-types.ts` (`GroupStats`, `GroupSummaryResponse`, `GroupFeedPage`, `GroupFeedItem`, `SoloFeedItem`).
- **App** (`mobile/`; `mobile/README.md` §9 has the map):
  - **Navigation:**
    - `(app)/_layout.tsx` is a stack: `(tabs)`, `group/[groupId]` (on top, so the tab bar hides) and the dev kitchen sink.
    - `(tabs)/_layout.tsx` uses Expo Router **native tabs** (`expo-router/native-tabs`, SDK 58) with all labels shown: Home, Groups, Personal (placeholder until Phase 8) and Me (the old home: profile, sign out, dev diagnostics; testIDs now `me-*`).
    - Deep link: `splitkaroai://group/<id>`.
  - **Home:** greeting, month, Net Savings and Group Total cards, and Recent Activity (Personal/Groups) from `["analytics","overview"]`.
  - **Groups:**
    - balance card (sums the list shown, archived included when toggled, as the web does);
    - Show Archived;
    - group cards sorted by name, Individual Payments last;
    - collapsible Spending Overview, which loads analytics only when opened.
  - **Group detail:**
    - `useGroupSummary` + `useGroupFeed` (infinite, 30 a page, prefetch 1.5 screens ahead), rendered with **FlashList** (`@shopify/flash-list` 2.3.2, JS-only; added after the phone test, below);
    - members row, balances strip (with "(left)" markers), simplify switch, Who Owes Whom, Insights, and the feed (expense cards that expand to splits; settlement pills);
    - "Group not available" on 403/404;
    - a pull to refresh trims the feed to page 1 first.
  - **Simplify switch:** live for admins (PUT, then `invalidateAfter(groupUpdated)`). It is dimmed with a note for others, and a refusal (409 `FORMER_MEMBER_BALANCES`) shows the translated message.
  - **New pieces:** `components/ui/icon.tsx`, `components/category-icon.tsx`, `components/groups/{feed-items,group-summary}.tsx`, `hooks/use-pull-refresh.ts`, `lib/groups.ts` (`groupDisplayName`; the server's "Individual Payments" is English), `formatShortDate` in `lib/dates.ts`, and query keys `["group",id,"summary"|"feed"]` (under `["group",id]`, so every invalidation rule covers them).
  - **Strings:** 15 new `mobile.*` keys in en/hi/or (Hindi and Odia drafted by Claude; add them to the native-speaker review).
  - `npx expo install --fix` (Phase 5 leftover) bumped `expo` 58.0.17, `expo-router` 58.0.25, `@expo/ui` and others, and added the `expo-status-bar` plugin. `expo-doctor` is 20/20. A new local dev build was made.
- **Acceptance run** (2026-10-22, `Pixel_6_API_36_Play`, local test DB):
  - **Fixtures** (local DB only; script in the session scratchpad):
    - seeded users plus extra Goa/Flat expenses (custom splits, a guest payer, odd paise);
    - a **former member with an open balance** in Flat 402;
    - individual payments;
    - **Big Group (test)**: 40 members (10 guests), 1,500 expenses, 40 settlements.
  - **Numbers vs the web: 19/19.** The web text came from headless Chrome over CDP; the app text from `uiautomator dump`, with the Insights and Who Owes Whom sections expanded and the balance strip swiped. For aarav, diya, rohan and meera, every ₹ amount on Home, the Groups list and every group header (all groups, including Individual Payments and the 1,500-expense group) is identical both ways, ignoring grouping commas.
  - **Paging on device:** cursor pages loaded while scrolling (37-63 ms each from the cache). A pull to refresh with about 13 pages loaded made exactly 1 feed request and 1 summary request.
  - **Simplify:** admin on → off (PUT 200, DB confirmed, balances refetched); non-admin switch is inert (no PUT); 409 shows "Someone who left this group still has balances…" and the switch stays on.
  - **States:** "Group not available" for a non-member's deep link; the offline banner keeps the last data and clears on reconnect; light theme + Hindi checked visually.
  - **Checks:**
    - `npm run typecheck` and `CI=1 npx expo lint --max-warnings 0` are clean;
    - backend `tsc` and eslint on the changed files are clean;
    - `e2e-security.mjs` 532/532 and `e2e-correctness.mjs` 1564/1564 (1481 + 83 `feed`), run after the refactor.
    - The auth routes weren't touched, so the auth e2e suites weren't rerun.
  - **Review:** one independent review of the diff found no serious defects and 2 minor ones, both fixed: the feed's check-order comment in `api-types.ts`, and the Me tab's testIDs clashing with Home's.
- **Follow-up run on the user's phone** (2026-10-23, Redmi 9 M2004J19C, Android 12/MIUI; same fixtures on a rebuilt test DB):
  - **Numbers vs the web: 29/29.** Everything in the 19 above, plus Home's Groups activity view for all four users, the archived lists, and the archived Manali Trip group page.
  - **Scrolling (the acceptance item):**
    - Method: frame stats (`dumpsys gfxinfo`) with a production JS bundle; 60 flings through the 1,500-expense group, 3 trials per configuration.
    - The emulator couldn't judge it, but the phone could. **The committed FlatList was not smooth**, so the feed moved to **FlashList**.

    | Config (3 trials each) | Janky frames | Median | 95th pct | 99th pct |
    |---|---|---|---|---|
    | FlatList, stress flings (1,600 px in 150 ms) | 21-26% | 20-21 ms | 97-133 ms | 125-250 ms |
    | FlashList, stress flings | 8-15% | 15-17 ms | 44-61 ms | 57-113 ms |
    | FlashList, normal flicks (1,600 px in 400 ms) | 2-10% | 17-18 ms | 26-34 ms | 34-48 ms |
    | Phone's Settings app, normal flicks (baseline) | 8% | 16 ms | 34 ms | 38 ms |
    | Phone's Settings app, stress flings (baseline) | 0% | 6 ms | 8 ms | 9 ms |

    - At a normal flick speed the feed matches the phone's own Settings app. Only extreme flings still drop frames.
    - What it isn't: bare one-line rows give about 2% jank, so the list and paging aren't the cost. Removing the icons changed nothing measurable, and removing the card's clipping and ripple didn't help. The remaining cost is the card's general weight (about 13 native views per row).
    - If it matters later: flatten the expense card (fewer views and text blocks).
  - **Screen-reader labels:** an automated check of the accessibility tree found 0 unlabeled tappable elements on Home, Groups (Spending Overview open), the group header, the feed (expanded card), Personal and Me. It checks labels only; it isn't a TalkBack listening pass.
  - **Auth suites** rerun for completeness: `e2e-mobile-auth.mjs` 45/45, `e2e-google-auth.mjs` 72/72.
  - FlashList feed checked on the phone: order, tap-to-expand splits, colours (light theme), paging (16-18 pages fetched per stress run).
  - **Testing on this phone (MIUI), for future phases:**
    - adb taps and typing need **Developer options > "USB debugging (Security settings)"**, which needs a Mi account.
    - MIUI kills the app when you leave it, and ignores `svc power stayon`. Set Sleep to "Never" while testing, and set it back afterwards.
    - A local build won't install over the EAS build (signature mismatch); uninstall first.
    - The dev build still has to be opened by intent, not the launcher icon.
    - **Never type through adb without checking focus first.** Once, with the app killed in the background, a script's taps and typing (dev-login credentials included) went into the home screen's Google search box. It was cleared and nothing was submitted, but Google's suggestion service may have received the typed text. The scratchpad scripts now type only when `com.splitkaro.app` is in front and the focused field is `login-email` / `login-password` (secure).
- **Not verified:**
  - iOS (no Mac; Apple deferred): native tabs and SF Symbol names are type-checked only.
  - A real TalkBack listening pass (labels were checked automatically, above).
- **Leftovers / notes for later phases:**
  - **Phase 7:** Settle buttons on the balance chips, the add-expense bar, add member, settings, and edit/delete on expense cards are not built. The web shows edit/delete to everyone in real groups and payer-only in Individual Payments.
  - **Phase 8:** the Groups tab's **Activity** and **People** segments, and the Personal tab.
  - **Phase 9:** realtime should invalidate `["group",id]` (covers summary and feed). `GROUP_DELETED` already lands on "Group not available" after a refetch.
  - An app-foreground refetch of a group refetches every loaded feed page in sequence (TanStack's infinite refetch). It's fine at a few pages; if it matters, trim pages on background or use `maxPages`.
  - The web's groups page shows amounts with the browser's grouping (`₹432,135`); the app always uses lakh grouping (`₹4,32,135`). Same values.
  - The web shows a feed date in local time; the app shows a `transactionDate` in UTC (§1.5). They differ only for users west of UTC.
  - Q28 (size caps) now matters for feed cost: each page reads the whole cached group.
  - Hot reload stayed reliable this phase, with `npx expo start --dev-client --clear` after the rebuild.

---

## Phase 7 — Money (write) ✅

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

**Decisions (user, 2026-10-24, before Phase 7 started):**
- **Q33: only the person who added an expense may edit or delete it.** This is a fixed rule (not the configurable setting once considered) with no admin override (user, 2026-10-18). It applies to group expenses and individual payments, in the app and on the web.
- **Old rows:** expenses and payments saved before "added by" is tracked are treated as added by **the payer**.
- **Q29: a payment can be recorded only by its payer or its receiver**, never by a third member. Each debt is settled on its own.
- **Q31: add payment undo** (delete a settlement). Allowed for **the recorder, the payer or the receiver**. Balances are recomputed from the ledger, so deleting a payment restores the dues automatically.
- **Implementation consequences** (plan these at the start of Phase 7; confirm the open ones with the user):
  - **Schema:** nothing records who added an expense or a settlement today (Activity rows name the actor but don't reference the row). Needs an additive, nullable `createdById` on `Expense` and `Settlement`, plus its migration. Local test DB only (see the live-data rules); it reaches Supabase only when the branch ships.
  - Every create path sets it: both expense routes, both settlement routes, individual payments and the Telegram/WhatsApp bots.
  - **New route** `DELETE /api/settlements/:id`, with an Activity row, a realtime event and cache clears, mirroring expense delete. Decide: what happens when the settlement involves someone who has left, and whether deleting it may make a balance non-zero again that blocked an exit (it can't affect a past exit).
  - **Open: guests can't sign in.** Under payer-or-receiver, nobody could record a payment to or from a guest, which today is how admins clear a guest's balance ("Mark settled" in Manage Guest). Needs an exception, for example: admins (or any member) may record a payment for a guest, and the recorder may undo it.
  - **Open: old expenses paid by a guest.** "The payer" can't act. Needs a fallback: group admins, or the guest's owner for individual-payment guests (today's rule).
  - **Open: individual payments recorded by someone other than the payer.** Non-payers see only their own split, so a recorder who isn't the payer would edit without seeing the other shares. Keep payer-only edit for individual payments, or show the recorder the full split.
  - **Phase 4 rule to revisit:** "any current member may settle with someone who left" becomes "only the current member who is the payer or receiver".
  - **The web changes too:** hide Edit/Delete and Settle where the new rules forbid them; the server enforces them either way. The live site gets it only when the branch ships.

**Decisions (user, 2026-10-24, at the start of Phase 7):**
- **Guest payments:** guest ↔ member: the member side or a group admin records it. Guest ↔ guest: group admins only. For individual-payment guests, the guest's owner acts for the guest (today's rule).
- **Old guest-paid expenses** (no "added by", payer is a guest): group expense → any group admin; individual payment → the guest's owner. Legacy individual payments whose guest has no owner (Q30) stay locked.
- **Individual payments added by a non-payer:** Q33 applies strictly. Whoever added it edits and deletes it, and the server shows the recorder every share. Old rows: the payer (or a guest payer's owner), unchanged.
- **Undo with someone who left:** allowed. The recorder, payer or receiver who is still a current member may undo; the reopened balance shows on the "(left)" row and can be settled again. A past exit isn't affected.

**Handoff:**
- **Backend** (`expense-ai/`; **one additive migration**, this branch only):
  - **Migration `20261024044044_add_created_by`:** nullable `createdById` on `Expense` and `Settlement`, each with an index and an `ON DELETE SET NULL` foreign key to `User`. Nothing is backfilled: old rows stay NULL and follow the "added by the payer" rule. Applied only to the throwaway local test DB. It reaches Supabase when the branch ships (Phase 11 rollout).
  - **New `src/lib/entry-permissions.ts`:** the rules in one place.
    - Group expense: the adder (if still a member), else the payer (if a real current member), else any admin.
    - Individual payment: the adder, else the acting payer (payer or a guest payer's owner).
    - Recording a group payment: the payer or the receiver. With one guest side, the other side or an admin; between two guests, an admin.
    - Undo: the recorder, or anyone who could record it now.
  - Every create path sets `createdById`: both expense routes, both settlement routes, individual payments and settlements, and the Telegram/WhatsApp bots (through `groupExpenseService.create`).
  - **Expense PUT/DELETE** return 403 `EXPENSE_NOT_YOURS`. The old "Only the payer can edit/delete this payment" messages are gone.
  - **Group settlement create** returns 403 `SETTLEMENT_NOT_PARTY`. The guest lookup only counts this group's own guests (from the review), so it reveals nothing about ids elsewhere. This replaces Phase 4's "any member may settle with someone who left": now only the current member on the other side, or an admin for a removed guest.
  - **New `DELETE /api/settlements/:settlementId`** (`src/lib/settlement-undo-service.ts`):
    - Locks the group row FOR SHARE, then the payment row FOR UPDATE.
    - 404 `Payment not found` for a missing payment, a non-member or a solo non-party; 403 `SETTLEMENT_UNDO_FORBIDDEN`.
    - Writes one `SETTLEMENT_DELETED` activity, clears caches and publishes `SETTLEMENT_DELETED` (group, or each user).
  - **Read side:**
    - Group detail, summary and feed rows carry per-viewer `canManage` (expenses) and `canUndo` (settlements). Expense `payer` and settlement `payer`/`receiver` gained `isPlaceholder`.
    - Individual payments: the recorder now sees every split and gets `canManage`; solo settlements carry `canUndo: true`.
    - `createdById` is stripped from every detail, summary and feed row.
    - In the activity feed, the actor of an individual-payment row sees its full `splitUserIds`.
  - **Docs:** `API_CONTRACT.md` (§1.4 codes, §2.1, §2.2C/D/E, §3.2, §5, §7, §8 Q29/Q31/Q33 resolved, Q30 note) and `api-types.ts` (`canManage`, `canUndo`, the three codes, `DeleteSettlementResponse`).
- **Tests** (`expense-ai/scripts/`; rewritten by a delegated agent against the rules, not the code, then rerun by me):
  - Old-rule checks in `lifecycle`, `solo`, `concurrency` and `security/permissions` now assert the new refusals. The former-member cap and lock races are recorded by the current-member side. `BOTH_FORMER` is kept via two removed guests and an admin.
  - `bots` now asserts `createdById`.
  - **New area `ownership`** (180 checks): every create path stores the creator; the full expense rule with each legacy and fallback case (adder left, payer guest, account deleted, orphan guest locked); the recorder's solo full view versus a co-participant's trimmed view; the activity-feed rule; the guest settlement matrix on both routes; the undo matrix; balances restored after undo (simplify on and off, straight from cache); undo with a former member and capped re-settle, including an undo racing a capped payment; double undo, sequential and concurrent (exactly one activity); no `createdById` anywhere; realtime events.
- **Web** (`groups/[groupId]/page.tsx`): Edit/Delete are shown only when `canManage` is true (cached rows without it fall back to the old rule). Payment rows get an Undo button (`canUndo`) with a confirmation. New keys `groupDetail.undoPayment.*`, `groupDetail.errors.undoPayment*` and `apiErrors.{expenseNotYours,settlementNotParty,settlementUndoForbidden,paymentNotFound}` are in en/hi/or; `apiErrors.onlyPayerCan*` are removed. Settle on the web was already only on your own balances, and Manage Guest is admin-only, so both already fit Q29.
- **App** (`mobile/`; `mobile/README.md` §10 has the map):
  - **Routes:** `/new-group`, `/expense?groupId[&expenseId]` (group or individual, add or edit), `/settle?…` and `/group-members?groupId`. The Groups tab gained "Create Group" and "Individual Payment". The group screen has a members icon in the header and an "Add Expense" bar. Balance chips open Settle up; for admins, guest rows in Who Owes Whom do too. An expanded expense card shows Edit/Delete when `canManage` is true, and a payment pill is tappable to undo when `canUndo` is true, both behind native confirmations.
  - **Expense form:**
    - amount, description (200 cap), category (inferred until picked), date via `@expo/ui`'s drop-in `DateTimePicker` (no new native module), payer, and an equal or custom split;
    - equal splits are built in whole paise with the leftover on the payer, and custom splits must add up exactly;
    - the AI "Describe it" draft fills the form from `/parse`;
    - server 400s show under the field they name, and a payer/split refusal refetches the members;
    - the individual form picks a friend, a guest (created inline) or an email lookup, with "who paid" and "owes all" or "split equally". Rows with more than two people or an uneven split say to edit on the web.
  - **Settle:** prefilled amount, the receiver's UPI ID with Copy (`expo-clipboard`, marked sensitive) when you pay, and the former-member cap hint.
  - **Members:** list with Admin/Guest badges, add by email (any member), add a guest (admins), a guest's balances with per-row Mark settled (admins), and Leave.
  - **Idempotency:** one key per logical submission (`useSubmitKey`), reused on retry, replaced only after a success; after a 422 `KEY_REUSED` it is kept, so later taps can't duplicate. Every keyed create has a synchronous in-flight guard (from the review). A retried DELETE that gets 404 counts as done. Mutations start refetches without awaiting them, so forms close as soon as the server confirms.
  - **New package:** `expo-clipboard` (native), so **a new dev build is needed**. A `dangerGhost` Button variant was added. 36 new `mobile.*` keys in en/hi/or (Hindi and Odia drafted by Claude: add them to the native-speaker review).
- **Acceptance run** (2026-10-24, dev build on `Pixel_6_API_36_Play`, local test DB; the "web" side was the same API the web renders plus a headless-Chrome run of the web page):
  - **Every mutation is reflected both ways:**
    - app create, edit, delete, settle and undo were seen in diya's API view;
    - a payment and an undo done on the "web" showed in the app after a pull (live updates are Phase 9);
    - **headless Chrome, 10/10:** aarav sees Edit/Delete on his 2 expenses and Undo on the 2 payments he recorded; diya sees Edit only on hers and Undo only on the payment she received; her Undo click confirmed and removed the row on the server.
  - **Validation errors display inline:** ₹0 ("must be more than ₹0"), −50 ("valid number"), ₹1,000,000,000 ("too large"), a custom split that doesn't add up, and a real **server** refusal (a guest removed on another device while the form was open: "Everyone in the split must be a member of this group" under the split, then the list refreshed and a second Save worked).
  - **Double-tapping save doesn't duplicate:** two taps on Create Group made 1 group, and two taps on Save Expense made 1 expense (DB counts).
  - **Two devices, same group:** app and "web" edits interleaved and both ended on the same rows and balances. **But last write wins:** an edit form saved over a change the other device made after it opened (see Open).
  - Also checked: ₹1,000 split three ways is 333.34/333.33/333.33 (leftover on the payer); a custom 400/500/300 edit; delete; settle from a chip (prefilled, edited to ₹100); undo restores the dues; the UPI card with Copy → "Copied!"; individual payment to a new guest; the recorder-not-payer case (the payer sees no Edit, the recorder does); the AI draft (regex fallback with the dummy key) → saved; leave refused with balances, then leave succeeds; an admin's Mark settled for a guest's debt to someone else; a non-admin third party refused (403).
  - **Suites** (final, after all fixes): `e2e-correctness.mjs` **1759/1759** (1564 + 180 `ownership` + 15 new checks in the updated areas), `e2e-security.mjs` **532/532**; then, after the review's guest-lookup fix, `lifecycle` + `ownership` + `concurrency` **661/661** and `e2e-security.mjs` **532/532** again. Auth routes weren't touched, so the auth suites weren't rerun.
  - Backend `tsc` clean; eslint clean on every changed backend file, and the web group page has the same 66 pre-existing problems as HEAD. App `npm run typecheck` and `CI=1 npx expo lint --max-warnings 0` clean.
  - **Review:** one independent review of the whole diff found no auth, data-loss, lock or privacy bugs, and 6 low-severity items. Fixed: the double-submit hole on the simpler create screens, the key reset after `KEY_REUSED`, and the unscoped guest lookup. Left: see Open.
- **Follow-up run on the user's phone** (2026-10-24, Redmi 9 M2004J19C, Android 12/MIUI, new local dev build):
  - **Keyboard bug found and fixed:** RN 0.88 draws edge to edge, so on Android the window no longer shrinks for the keyboard. Save and the split chips stayed hidden behind the keyboard, and so did the guest-name field on the members screen. The expense, settle and members screens now use `KeyboardAvoidingView behavior="padding"` on both platforms, with `keyboardVerticalOffset={useHeaderHeight()}` (from `expo-router/react-navigation`). Rechecked on the phone: Save and the guest field sit above the keyboard. Any new form screen needs the same.
  - **Date picker** (`@expo/ui` drop-in): the native dialog opens with the right range; picking 20 Oct showed "20 Oct 2026" and saved as `2026-10-20 00:00` UTC. The dialog uses Android's default Material colours (pink), not the app accent: cosmetic, left for Phase 11 polish.
  - **Connection lost, then retry:** with the phone cut off from the server (`adb reverse --remove`), Save showed "Can't reach the server…" and kept the form. After reconnecting, Save made exactly **1** row.
  - **UPI copy:** pasting into an app field gave exactly `diya@okaxis`.
  - **Hindi + dark:** the Groups tab, group screen, expense form, settle and members screens have no clipping, and the money colours are right. Cosmetic: in dark mode the selected option of the shared `Segmented` primitive (Phase 5) is hard to tell from the unselected one. The phone was put back to English and System theme afterwards.
  - Category inference worked as you type ("Cab" → Transport).
  - Testing notes: MIUI needs about 1.5 s after a tap before a field has focus, so the scratchpad `ui.py` waits that long. Metro may come up on 8082 if 8081 is taken: `adb reverse` that port and open by intent.
- **Not verified:**
  - **iOS** (no Mac).
  - **A TalkBack pass** on the new screens.
  - **Hindi/Odia layouts** of the new screens: the keys exist, but they weren't looked at on the device.
  - **The real Gemini parse** (dummy key).
  - **The clipboard contents** (Android 10+ hides them from adb); only the "Copied!" state was seen.
- **Open for the user:**
  - **Lost updates on concurrent edits** (Phase 4: no row versioning). If two people edit the same expense, the later save silently overwrites the earlier one. A fix is an optional "expected version" on `PUT /api/expenses/:id` (409 when the row changed since the form opened); it's additive but changes the contract. Decide whether it's wanted, and when.
  - **The adder-left fallback** was chosen in this phase (not asked): when the person who added a group expense leaves, the payer (or, for a guest payer, any admin) can manage it, so it never becomes uneditable. Confirm or change.
- **Leftovers / notes for later phases:**
  - **Not built (group admin):** rename, archive, delete group, role change and remove member. Phase 7's scope was create/add/leave; put these in Phase 8 or a small follow-up.
  - "Expense vs income" in the Phase 7 scope: group expenses are always EXPENSE on the server; income lives in personal transactions (Phase 8).
  - From the review, low severity:
    - per-viewer flags can be cached stale for up to 120 s when a detail build races a role change or leave (UI only; the server re-checks every write);
    - the app treats any 404 `Payment not found` on undo as done (only reachable with a stale `canUndo`);
    - `groupSettlementService.create` maps only `payerId` from a legacy token id, not `receiverId` (pre-existing; current tokens use the DB id).
  - **Phase 9:** handle `SETTLEMENT_DELETED` like `SETTLEMENT_ADDED`.
  - **Driving the emulator over adb** (for future runs):
    - `input text` garbles digits on the number pad ("400" became "-400"), so use key events;
    - Back to hide the keyboard can close the screen if the keyboard is already closing;
    - Expo's floating dev-tools gear covers the header's right button (drag it away);
    - uiautomator dumps hang when the emulator wedges (restart it);
    - the scratchpad `ui.py` has `set`/`hidekb` helpers that handle all of these.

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

**Decisions (user, 2026-10-24, at the start of Phase 8):**
- **Q14: match the web, with clear labels.** The server totals stay as they are. Home's numbers are personal-only (as on the web), the Personal tab follows its include-group switch, and labels say what each number counts.
- **Q15: optional `month`/`year` on `GET /api/analytics/overview`** (additive; the cache key carries the month). The app sends its local month; the web is unchanged.
- **Q17: the app builds localised activity text** from `type` + `metadata`, falling back to the server's English `message` for legacy rows. No server change.
- **Q21: preferences stay on the device** (no migration).
- **Q25: bot links open in the system browser** for now. Revisit an in-app confirm screen with App Links in Phase 9.
- **Added to scope:** the group admin tools Phase 7 left out (rename, archive, delete group, make admin, remove member), as a group settings screen.
- **Phase 7's adder-left fallback is confirmed** (payer, then admins).
- **Lost-update "expected version" check: deferred** (user, 2026-10-24, after Phase 8). Last write wins for now; revisit after Phase 9's live updates.

**Handoff:**
- **Backend** (`expense-ai/`; no schema change, no migration; the web is unchanged):
  - **`GET /api/analytics/overview`** takes optional `month`/`year` (Q15), validated like the summary (400 `Invalid month or year` after 401/404), each defaulting to the server's.
    - Only the server's current month is cached, under the same `analytics:overview:<uid>` key, so every existing invalidation still covers it.
    - The cached value is now `{ period: "YYYY-M", overview }`. An entry for another month counts as a miss, so one written just before the server's month turns over can't be served as the new month (found in review). An entry in the old shape is also a miss.
    - Errors now go through `errorResponse`.
  - **Tests:** 16 new checks in `scripts/e2e-correctness/personal.mjs` (`overviewMonthChecks`): 401 before 400, five bad month/year forms, a past month computed uncached and leaving the current entry alone, the current month explicit and month-only hitting the same entry, the month-turnover miss, and the period in the entry.
  - **Docs:**
    - `API_CONTRACT.md`: §2.2G overview, the `SETTLEMENT_DELETED` activity row, and §8 Q14/Q15/Q17/Q21/Q25 resolved.
    - `api-types.ts`: the overview query, and the `SETTLEMENT_DELETED` activity variant, which Phase 7 wrote but never typed.
- **App** (`mobile/`; `mobile/README.md` §11 has the map; no new packages, so the Phase 7 dev build still works):
  - **Personal tab:**
    - Month stepper (can't pass the current month), and the include-group switch (device-local, `src/preferences/include-group.ts`).
    - Income, expense and net/savings cards, with a line saying whether group shares are included (Q14).
    - AI insights card (hidden when empty or failed, as on the web), 6-month trend bars (non-zero bars at least 4%), and expense and income category bars with translated labels.
    - Empty state, and the 8 most recent entries with edit/delete. Group-derived rows are read-only, with "View".
  - **`/transactions`:** month, All/Income/Expense, the switch, and a count.
  - **`/transaction`:** add or edit, Expense/Income (switching re-picks the category from the description), amount, description, date, category chips, server errors inline, and an idempotency key on create.
  - **`/personal-parse`:**
    - Paste (3000 cap) → parse → editable rows: type, description, amount, category, date.
    - Uncertain rows are tinted, `dateReplaced` rows carry a note, and row-level validation runs first.
    - One `/batch` save with one key. More than 100 parsed rows are cut to 100, with a banner.
  - **Groups tab segments:**
    - **Activity:** `src/lib/activity-text.ts` builds localised sentences from metadata (Q17). Names it can't resolve via `/api/friends`, and legacy rows, fall back to the server's English.
    - **People:** the web's per-person sums, with chips "individual · settle" (→ `/settle`) and "{group} · open". Below them, Friends with a name filter and "Add payment" (`/expense?friendId&friendName` preselects the friend).
  - **Me tab:**
    - Initials, inline name edit, and UPI edit with the web's regex (empty removes it), masked as `aa•••@okhdfc` outside the field (`src/lib/upi.ts`).
    - Email and member since; language, theme mode and the 6 accents; active groups.
    - Sign out, and **sign out of all devices** (`DELETE /api/mobile/auth/sessions`, then the local sign-out).
  - **Group admin tools (added to scope):**
    - `/group-settings` (gear in the group header): rename, archive/unarchive, delete with confirmation (409 `GROUP_UNSETTLED` shows the message and refreshes). Non-admins see it read-only.
    - The members screen gives admins "Make admin" (not for guests) and "Remove" (refusals shown).
  - **Home:** the overview sends the device's month (Q15); Net Savings says "Personal entries only" (Q14).
  - **Invalidation:**
    - `personalChanged` and the group rules now refresh `["personal","summary"]` and `["personal","transactions"]` instead of all of `["personal"]`. Insights are left to their 5-minute staleTime, because every refetch is an AI call (30/hour). Measured: a save made 1 insights request before, 0 after.
    - Rename also refreshes personal rows; archive also refreshes activities.
    - A 422 `IDEMPOTENCY_KEY_REUSED` now refetches what the save affects.
  - **Other:** Avatar initials skip punctuation ("Vikram (guest)" → "VG", was "V("). 46 new `mobile.*` keys in en/hi/or (Hindi and Odia drafted by Claude; add them to the native-speaker review). The unused `mobile.comingSoon` keys are gone.
- **Acceptance run** (2026-10-24, dev build on `Pixel_6_API_36_Play`, local test DB, fixtures for aarav across four months; the web side was headless Chrome on the same server):
  - **Parity with the web:**
    - Personal for October: ₹1,55,000 / ₹25,144.58 / +₹1,29,855.42 / 84%, the same in the app and on the web.
    - People: diya +₹1,466.67, rohan +₹700, meera +₹2,100 and Vikram +₹2,400, with the same per-group chips.
    - Transactions: 17 / 5 income / 12 expense, both sides.
  - **Personal CRUD:** add (category inferred "Cab" → Transport); a double tap made 1 row; edit (amount and type → income, category re-picked to Other income); delete through the confirmation (row gone).
  - **Paste flow:** the real route with the dummy key gives a clean "server error" message. A scratch preload served canned Gemini output (it isn't in the repo), and with it:
    - three rows appeared, including a replaced date with its note and an unknown category normalised;
    - a cleared amount gave "Amount is required." and saved nothing;
    - after the fix, a double tap made exactly 1 `/batch` request and 3 correct rows.
  - **Activity in Hindi:** new rows ("payment recorded", "added") were localised from metadata; seeded rows without metadata fell back to English.
  - **People and friends:** "Add payment" preselected diya; the individual payment then showed as an "individual · settle" chip, which opened Settle prefilled (diya pays you ₹300) and recorded it.
  - **Profile:** an invalid UPI is refused inline; a valid one is saved and shown masked; the name edit works; dark mode and the violet accent work. **PII:** the UPI ID appears in neither the server log, the Metro log nor logcat.
  - **Admin tools:**
    - rename (DB and a `GROUP_RENAMED` row);
    - archive and unarchive;
    - delete refused while unsettled (`GROUP_UNSETTLED` message); on a fresh settled group, removing a member and deleting the group both worked, back on Groups;
    - remove refused while unsettled (`MEMBER_UNSETTLED` message);
    - make admin (meera became ADMIN);
    - diya, as a non-admin, sees the read-only banner and no admin buttons.
  - **Sign out of all devices:** the confirmation, then 0 `MobileSession` rows for aarav, and the app is at login.
  - Odia Personal tab: no clipping.
  - **Suites** (final, fresh server): `e2e-correctness.mjs` **1775/1775** (1759 + 16 overview); `e2e-security.mjs` **532/532**. Auth code wasn't touched, so the auth suites weren't rerun.
  - **Checks:** app `npm run typecheck` and `CI=1 npx expo lint --max-warnings 0` clean; web `tsc` (sources) and eslint on the changed files clean.
  - **Review:** one independent review of the diff found no high-severity defects and 7 items. Fixed: the overview month-turnover cache, insights refetches on every save, refetch after `KEY_REUSED`, the rename/archive invalidation gaps, and the silent >100-row cut. Left: People follows the archived toggle (as the web does), and Home can show the old month for up to 60 s after local midnight on the 1st (it corrects itself).
- **Follow-up run on the user's phone** (2026-10-24, Redmi 9 M2004J19C, Android 12/MIUI, the existing Phase 7 dev build; same local server):
  - **Keyboard, every new form:** each was checked with the keyboard open, and in each the focused field and the save button stayed above the keyboard:
    - add transaction (scrolled to Save and saved: 1 row, category inferred Food);
    - paste message, both the text box and the review rows, including the last row's amount;
    - the UPI edit;
    - the group name in settings.
  - **Paste flow on the phone:** with the scratch Gemini mock, three rows were reviewed and "Add 3 Entries" was tapped with the keyboard open: exactly 3 rows were saved.
  - **Hindi on the phone:** Groups → People and the Me tab have no clipping, and avatars read "VG" for "Vikram (guest)". Two reused web strings read awkwardly: `groups.people.owesYou` ("आपका बकाया है") and the People subtitle `groups.owedDescription`. Both are for the native-speaker review.
  - Left as found: the phone is signed in as aarav on the dev build, in English and System theme. **The user should set MIUI Sleep back from "Never".**
- **Testing notes (this PC):**
  - **Don't start Metro with `CI=1`:** it disables file watching, so edits never reach the app. It cost a confused measurement this phase. Use `npx expo start --dev-client --clear`.
  - A corrupt `.next/dev` (from concurrent writes) made the dev server answer one API route with an HTML 404 and broke web `tsc`. Stop `next dev`, delete `.next/dev` and restart.
  - Git Bash rewrites `/dashboard/...` arguments into Windows paths; set `MSYS_NO_PATHCONV=1`. The headless-Chrome helper needs `node --env-file=.env` for `NEXTAUTH_SECRET`.
- **Not verified:**
  - iOS (no Mac).
  - A TalkBack pass on the new screens.
  - The real Gemini parse and insights (dummy key; insights never shows here).
  - The >100-row banner and the `KEY_REUSED` refetch: typecheck only.
- **Open for the user:**
  - Hindi/Odia review of the new strings. Activity sentences with "you" read "आप ने … आप को" where natural Hindi is "आपने … आपको".
- **Leftovers / notes:**
  - In the paste review, a row's selected category chip can sit off-screen in its horizontal row.
  - The uppercase `label` style's letter-spacing spreads Odia letters a little (Phase 5 primitive).
  - The dark `Segmented` contrast (Phase 7 note) is still there.
  - Personal rows are one unpaged month (no API paging).
  - **Phase 9:** realtime should also invalidate `["personal","summary"]`/`["personal","transactions"]` on group events, and handle `SETTLEMENT_DELETED`. The bots' https links (Q25) can open an in-app confirm screen once App Links exist.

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

**Decisions (user, 2026-10-24, at the start of Phase 9):**
- **Q19: small fix only.** Creating a group tells the creator's open stream at once. No `id:` lines and no replay: the app refetches what's on screen after every reconnect.
- **Redis is on the free plan (30 connections).** Keep one connection per open stream for now; the app closes its stream when backgrounded. Sharing one subscriber per server instance is a Phase 11 item.
- **Firebase (FCM) is set up in this chat**, guided one step at a time, after the push code is built. iOS push stays blocked until Apple is paid.
- **Push text is in the device's language, with details** ("Diya added Dinner, ₹1,200, in Goa Trip"). The phone registers its app language with its token, and the server writes the text from the web's locale files. UPI IDs and emails never appear. Events: an expense or payment that involves you is added, edited, deleted or undone; you're added to or removed from a group; a group is deleted. The person who did it gets no push.
- **Deep links stay on the custom scheme** (`splitkaroai://group/<id>`, as since Phase 6). Verified Android App Links need the Play signing key's SHA-256 in `assetlinks.json` on the live site, so they wait for Phase 11 (with Q25's in-app bot-link screen).

**Handoff:**
- **Backend** (`expense-ai/`; **one additive migration**, this branch only):
  - **Migration `20261024150441_add_device_tokens`:** two new tables. `DeviceToken` (token unique, platform, locale, user, and a **unique `mobileSessionId` with `ON DELETE CASCADE`**, so logout, sign out of all devices and reuse revocation delete the device's token). `PushTicket` (Expo ticket id → device token, for receipts). Applied only to the throwaway local DB; it reaches Supabase with the Phase 11 rollout.
  - **`PUT`/`DELETE /api/mobile/push-token`:** mobile bearer with `sid` only (a cookie gets 403). One row per token and per session: a token registered by another account moves to it, a new token for the session replaces the old one. Validation, races (P2002 retry) and a session deleted mid-insert (401) are covered.
  - **`src/lib/push-service.ts`:** builds per-recipient text from the web locale files (`push.*`, en/hi/or, drafted by Claude: add them to the native-speaker review) in each device's registered language, and sends through Expo's API **after the response** (`after()`), so a push never slows or fails a write. Who gets what is the table in `API_CONTRACT.md` §3.3. The actor is never notified, and only installs with an unexpired session are.
  - **Pruning:** `DeviceNotRegistered` tickets delete the token at once; receipts are checked after a later send, at most once a minute across instances (Redis key `push:receipts:checked`), and a ticket still unanswered after 2 h is dropped.
  - Push calls were added to: both expense create routes, expense PUT/DELETE (group: payer and split before **and** after an edit), the Telegram/WhatsApp group saves (via `notifyGroupExpenseCreated(expense, actorId)`), both settlement routes, settlement undo (`UndoneSettlement` now carries `amount`), add member, remove member, and group delete (the name is read inside the transaction).
  - **Q19:** `POST /api/groups` publishes `GROUP_CREATED` `{groupId}` on the creator's user channel; `realtime.ts` subscribes on it like `MEMBER_ADDED`.
  - **Test overrides** (local DB and non-production only): `EXPO_PUSH_API_URL`, `PUSH_RECEIPT_DELAY_MS`, `PUSH_RECEIPT_INTERVAL_S`; see the recipe above.
- **Tests:** new `push` area in `scripts/e2e-correctness.mjs` (54 checks) with a local Expo mock: registration (auth, cookie and no-`sid` refusals, 8 bad bodies, idempotency, token replacement and moves, 4 parallel registrations, unregister, logout and revoke-all cascades, two installs), delivery for every trigger with exact recipients and en/hi/or text, no PII, paths, expired sessions, leaving pushes nothing, both pruning paths, an Expo 500 and a hanging Expo (the write still answers in under 3 s), and `GROUP_CREATED` subscribing the stream within 800 ms.
- **App** (`mobile/`; `mobile/README.md` §12 realtime and §13 push):
  - **Realtime** (built by a delegated agent, reviewed by me): `src/realtime/` (an `expo/fetch` SSE parser, the event → query-key map with 400 ms coalescing, and a connection manager), and `openEventStream()` in `src/api/client.ts`. One stream at a time, only while signed in, active and online. 10 s connect and 40 s idle watchdogs, 1-30 s jittered backoff with the server's `retry:` as a floor, a reconnect 45 s before the access token expires, `reauth` handling, and everything on screen refetched after each `connected`. The dev diagnostics card shows the stream state.
  - **Push:** `src/notifications/push.ts`. Channel `activity`, one automatic permission ask per install (Android 13+), made only once the app is in front, registration with the app language, re-registration on language change, FCM rotation and daily, run one at a time. Taps open only whitelisted paths; the last tap is cleared on sign-in and sign-out. Foreground pushes show as a banner without sound. The Me tab has a Notifications card (on; off with Turn on; blocked with Open settings).
  - **Offline sign-out (from the review):** a logout that can't reach the server is kept in a SecureStore "pending revoke" list and retried at the next start and when the phone is back online. This also closes the Phase 1 leftover about offline logouts leaving the server session alive.
  - **New package:** `expo-notifications` (native: **a new dev build is needed**; Phase 9's is on the Redmi). `app.json`: the `expo-notifications` plugin (placeholder monochrome icon, brand green, default channel) and `android.googleServicesFile`. `google-services.json` is committed (public identifiers only, per Expo's docs). 7 new `mobile.notifications.*` keys in en/hi/or (Hindi and Odia drafted by Claude: add them to the review), plus `mobile.dev.realtime`.
- **Firebase** (guided, step by step): Firebase was added to `split-karo-491319` (Spark, free, no Analytics), the Android app `com.splitkaro.app` was registered, and its FCM V1 service-account key was uploaded to Expo. IDs are in `ACCOUNTS.md` §1. The user was asked to delete the downloaded key file.
- **Acceptance run** (2026-10-24/25, Redmi 9 M2004J19C, Android 12/MIUI, local dev build against the local test server **without** the push overrides, so pushes went through Expo and FCM for real):
  - **An expense added elsewhere appears on a foregrounded phone within seconds:** Diya added one over the API while Goa Trip was open; it was on screen about 5 s after the 201, measured with screen dumps that take 2-3 s each.
  - **A backgrounded phone gets a push:** "Goa Trip (test): diya added Dinner at Thalassa, ₹1,200" (channel `activity`, brand colour), and with the app process killed too ("Flat 402 (test): diya added Wifi bill, ₹600").
  - **Tapping it opens the right group:** with the app in the background, a tap from Home opened Goa Trip. **With the app killed (cold start), the dev build lands on Home**: the dev launcher restarts the activity and drops the notification. A **release build** (`--variant release`, installed temporarily) opened the group screen on a cold-start tap. Its data didn't load only because release builds block the test server's plain HTTP.
  - **Logout stops pushes:** after sign-out the user's session and token were gone, and an expense Diya added produced no notification in 15 s. **Offline sign-out:** with the server unreachable the token survived the sign-out; after reconnecting and restarting, the app's retried logout (204) deleted the session and token.
  - Before sign-out the Me tab showed "Notifications: On" and "Live updates: connected".
  - **Android 13+ permission, on the `Pixel_6_API_36_Play` emulator (Android 16), after the phone run:**
    - **Bug found and fixed:** Android 13+ reports a never-asked permission as "denied, can ask again", not "undetermined", so the first version never asked by itself: every Android 13+ user would have needed the Me tab to get pushes. The app now asks once per install (remembered in AsyncStorage). A second bug showed up right after: an ask made during start-up (the dev launcher restarts the activity) showed no dialog but used up that one ask. The ask now waits until the app is active, 1.5 s after the signed-in screens mount.
    - After clearing the app's data: signing in showed "Allow SplitKaro AI to send you notifications?" by itself; Allow → Me tab "On".
    - Don't allow → "Off" with Turn on; Turn on → the prompt again; Don't allow → "Blocked in your phone settings." (Android marks it user-fixed); Open settings → the app's settings page; enabling it there and pressing Back → "On".
    - The emulator can't fetch a push token (`AUTHENTICATION_FAILED` from Play services: no Google account on it), so registration there was checked on the phone only.
  - **Real Expo receipts:** a push to the phone at 05:16 UTC got a real ticket; a send at 05:34 fetched its receipt (`ok`), cleared the ticket and kept the token, with no Expo errors logged.
  - **Bug found on the phone and fixed:** `addPushTokenListener` fires on every token read, and the first version re-registered from it: about 14 PUTs a second (each also a call to Expo). It now compares with the last token; after a cold start there was exactly one registration.
  - **Suites** (final, fresh server): `e2e-correctness.mjs` **1829/1829** (1775 + 54 `push`), `resilience` **140/140**, `e2e-security.mjs` **532/532**, `e2e-mobile-auth.mjs` **45/45**. No auth route changed, so the Google suite wasn't rerun.
  - **Checks:** backend `tsc` and eslint on every changed file clean; app `npm run typecheck` and `CI=1 npx expo lint --max-warnings 0` clean (rerun after the permission fix).
  - **Review:** one independent review of the whole diff found no serious defects and 5 items, all fixed: offline sign-out leaving pushes on (above), a stale tap replayed after the next sign-in, no re-registration after the server pruned a token, out-of-order language registrations, and receipt checks starving behind unanswered tickets. The fixes were re-checked by typecheck, lint and the suites; the offline sign-out fix also on the phone.
- **Not verified:**
  - **iOS** (no Mac; APNs needs the Apple account).
  - **A cold-start tap in a release build against a real server** (the release check had no data). Recheck in Phase 11.
  - **A TalkBack pass** on the Notifications card.
- **Open for the user:**
  - Set MIUI Sleep back from "Never" if it was changed for testing.
  - Native-speaker review: the `push.*` web keys and the new `mobile.notifications.*` keys.
- **Leftovers / notes for later phases:**
  - **Phase 11:** check a cold-start tap in the release build; replace the placeholder notification icon; register App Links (`assetlinks.json` with the Play signing SHA-256) and decide the bot-link screen (Q25); share one Redis subscriber per server instance (free plan: 30 connections, one per open stream); `EXPO_ACCESS_TOKEN` only if Expo's enhanced push security is turned on.
  - Lost-update "expected version" check: **kept deferred** (user, 2026-10-25, end of Phase 9). Only the adder edits (Q33), and live updates show the other change within seconds; last write still wins. Revisit only if it causes a real problem.
  - With no sends, receipts aren't checked (no scheduler); stale tokens are caught at the next send's ticket instead.
  - Hot reload didn't replace the push module once on the phone (an old listener kept looping until a cold restart). After module-level changes, force-stop the app.
  - **MIUI:** USB installs need a tap on the phone ("Install via USB"), or they fail with `INSTALL_FAILED_USER_RESTRICTED`. `am kill` (not force-stop) imitates MIUI killing the app; a force-stopped app gets no FCM messages.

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

**Decisions (user, 2026-10-25, at the start of Phase 10):**
- **Q22: pre-filled link on Android.** `upi://pay` with `pa`, `pn`, `am`, `cu=INR` and `tn` (as `generateUpiLink` builds it). Copy and "Already paid" stay visible, because some apps refuse pre-filled person-to-person payments.
- **Receipt photo: skipped** for Phase 10; a later item.
- **Shared text goes to the personal parse screen only** (Paste a Message, prefilled).
- **App lock asks on every cold start, and on return after more than 1 minute in the background.** Quick switches (to a UPI app and back) don't re-lock.

**Handoff:**
- **Backend:** no change. No API route, schema or Redis code was touched, so the e2e suites weren't rerun.
- **App** (`mobile/`; `mobile/README.md` §14 has the map):
  - **New native packages** (a new dev build is needed; Phase 10's is on the Redmi): `expo-local-authentication`, `expo-sharing` (receiving is experimental in SDK 58) and `expo-speech-recognition` 58.0.0 (community, versioned with the SDK).
  - **`app.json`:**
    - the `expo-sharing` plugin (Android `text/plain`; iOS share extension for text);
    - speech permission strings and the Face ID string;
    - iOS `LSApplicationQueriesSchemes` for `phonepe`, `tez`, `paytmmp`.
    - The manifest gains `RECORD_AUDIO`, `USE_BIOMETRIC` and a `RecognitionService` query (list them in Play Data Safety, Phase 11).
  - **UPI (Q22)**, on the Settle screen's UPI card (shown to the payer only, as before):
    - Android: "Pay with a UPI app" opens `upi://pay?pa&pn&am&cu=INR&tn=SplitKaro: <group>` with the amount from the field (validated first, cap included). iOS: three bare app buttons.
    - Copy stays; a "back from your UPI app?" banner points at Confirm Settlement.
    - A phone with no UPI app gets an inline message (`openURL` rejects).
    - The **pending payment** (`src/payments/pending-upi.ts`): the Settle params, never the UPI ID, are saved before leaving. They are cleared on close, record, sign-in and sign-out. If the phone kills the app, the next start within 10 minutes reopens Settle with the banner.
  - **Share sheet:**
    - `+native-intent` lands a cold-start share on Home, and makes a share into the running app navigate nowhere.
    - `useIncomingShare()` (signed-in layout) reads `getSharedPayloads()` itself and clears it, then opens a new Paste a Message prefilled (cut to 3000). It is always a new screen, so rows under review on an open one aren't lost. The library's `useIncomingShare` hook was skipped on purpose: it ignores a second share of identical text.
    - A share made while signed out waits until sign-in (same process).
  - **Voice** (`use-voice-input.ts`, `voice-button.tsx`):
    - a Speak/Stop button under group "Describe it" and on Paste a Message, plus "Voice Note" on the Personal tab (opens Paste a Message already listening; the Personal actions are now Add Transaction, then Paste | Voice Note).
    - It recognises in the app language (`en-IN`/`hi-IN`/`or-IN`, with one retry in `en-IN` on `language-not-supported`). The transcript goes straight to the parser, as on the web. Leaving the screen or the app aborts without sending.
  - **App lock** (`src/security/app-lock.tsx`):
    - Off by default, stored on the device (`pref.appLock`). The Me-tab switch asks for authentication to turn it on and to turn it off; it needs a phone screen lock, and the device PIN/pattern is always accepted.
    - The lock screen is an RN `Modal`, so it covers native-stack modals too, with Unlock and Log out. It prompts on appearing and after each real trip away, but not after the device-PIN screen's own trip.
    - **Signing in does not unlock** (Google sign-in offers the phone's accounts with no password). Relock uses the wall clock and a monotonic clock, and a clock set backwards locks. Time away while a prompt was open counts unless it succeeded. A phone whose screen lock was removed turns the app lock off at the next unlock.
  - 20 new `mobile.*` keys in en/hi/or (`settle.*` ×4, `voice.*` ×5, `lock.*` ×11; Hindi and Odia drafted by Claude: add them to the native-speaker review).
- **Docs:** `API_CONTRACT.md` Q22 resolved, plus the app's UPI and voice notes in §6.
- **Acceptance run** (2026-10-25, Redmi 9 M2004J19C, Android 12/MIUI, new dev build, local test server with a scratch Gemini stand-in that logs each message it gets and answers with a naive parse; the user at the phone for fingerprints, speech and a real share):
  - **UPI:**
    - As diya in Goa Trip, "Pay with a UPI app" sent `upi://pay?pa=splitkaro.test.0000@okhdfcbank&pn=aarav&am=2066.67&cu=INR&tn=SplitKaro: Goa Trip (test)`. Android showed its chooser (GPay, PNB Digital Rupee). The test user's UPI ID was changed to a made-up one for this, local DB only.
    - **Google Pay showed "Paying aarav, ₹2,066.67, SplitKaro: Goa Trip (test)"** (the user's photo), with "Could not load banking name" (made-up ID) and "No payment account registered on Google Pay" (no bank linked on that phone). No payment was attempted.
    - Warm return: the banner showed.
    - After `am kill` while the chooser was up: the next start reopened Settle with the banner and the changed amount (₹500). Confirm recorded one ₹500 settlement.
    - An earlier return after about 90 minutes in GPay correctly landed on Home (pending older than 10 minutes).
  - **Share:** checked with `adb am start -a SEND` (warm; a second share while the parse screen was open replaced its text with one screen on the stack; identical text twice; cold start; signed out, then the text opened right after sign-in), and parsed and saved one row.
    - **A real share from Google Keep** (the MIUI Messages app has no Share, only Copy/Forward) delivered the user's SMS text. The screen was closed without saving.
    - `cmd package query-activities` lists `com.splitkaro.app/.MainActivity` for `SEND text/plain`.
    - **Dev builds only:** a share that cold-starts the app stops at the dev launcher's server list (no Metro URL). After loading the bundle, the shared text still arrived. A release build has no launcher step.
  - **Voice:** after the user allowed the microphone, Voice Note heard "coffee 80 Rupees", the server got exactly that, and one ₹80 entry appeared for review. Group "Describe it" heard "iPad 900 for dinner" (the user said "I paid…") and filled ₹900 and the description. Leaving the screen 1 s into a session sent nothing, and the recorder stopped (`dumpsys audio`).
  - **App lock:**
    - Turning it on needed the fingerprint ("Turn on app lock"); turning it off too ("Turn off app lock").
    - 10 s away: no lock. 70 s away: locked, prompt shown at once.
    - Back on the prompt left the lock screen with Unlock and Log out; Unlock plus fingerprint opened the Me tab.
    - A cold start (force-stop) showed the prompt over the lock screen, not over content (the user confirmed). It also asked before showing a cold-start share.
  - **Odia:** the Personal actions and the App lock card fit.
  - **Review:** one independent review of the diff found 10 items.
    - Three were app-lock bypasses:
      - Log out on the lock screen, then Google sign-in with the phone's account, unlocked the app.
      - Setting the clock back stopped the relock.
      - On iOS, the lock `Modal` and native-stack modals can stack wrongly.
    - **Fixed:** the first two; leaving the app during a prompt never relocking; a new share replacing reviewed rows or racing a parse; voice wiping the field before anything was heard; the pending payment being cleared when Android destroys the activity (now the navigation `removed` event); and a voice retry starting after an abort.
    - **Left, and documented:** the iOS Modal stacking (iOS is unbuildable here; README §14 says to check it or use `FullWindowOverlay`), the frame and Recents thumbnail before the lock draws, and a share replayed from Recents after process death (prefill only).
  - **Re-checked on the phone after the fixes:**
    - Settle closed with Back, then kill and restart: Home (pending cleared). A kill during the payment still reopened Settle.
    - Two shares: two stacked screens, Back to the first.
    - Speak then Stop in silence: the shared text stayed, "No speech detected", nothing sent.
    - **Log out on the lock screen, then sign back in: the unlock prompt came straight back over the lock screen** (rerun with nobody touching the phone).
  - **Checks:** app `npm run typecheck` and `CI=1 npx expo lint --max-warnings 0` clean. `expo-doctor`: only patch updates for six existing packages (`expo` 58.0.19 and others), none of them new; left as found.
- **Not verified:**
  - **iOS:** no Mac, no Apple account. That covers the share extension, Face ID, the bare UPI app buttons and speech permissions.
  - Hindi/Odia speech and the `en-IN` fallback.
  - The voice "unavailable" and "blocked" messages.
  - Biometric lockout, and the PIN/pattern fallback (the user used a fingerprint).
  - A TalkBack pass on the new controls.
- **Open for the user:**
  - Native-speaker review of the new `mobile.settle/voice/lock` keys.
  - Google Pay's handling of a real, verified UPI ID (the test ID was made up, so GPay couldn't load the name). The PNB Digital Rupee app asked for location when it was picked from the chooser; that's that app, not SplitKaro.
  - The phone is left signed in as diya on the new dev build, in English, with the app lock off and the microphone allowed.
- **Leftovers / notes for later phases:**
  - **iOS app lock:** RN's `Modal` presents from the root view controller, so with a native-stack modal open (Settle, expense…) it may not show, or a pushed modal may land above it. Check this on a device, or use `FullWindowOverlay`, before any iOS release.
  - **The lock screen's status-bar icons are white on the light background:** the `Modal` is its own window and doesn't inherit the app's dark icons. Cosmetic.
  - The app's content shows in the Recents thumbnail, and for a frame on return before the lock draws. A privacy cover or `FLAG_SECURE` is a Phase 11 decision.
  - Receipt photos: skipped by decision.
  - **Phase 11:** Play Data Safety must list audio (speech goes to Google's recogniser) and biometrics. Check the iOS share extension's App Group and Face ID on a real device once Apple is paid. Recheck a cold-start share in a release build.

---

## Phase 11 — Release

**Scope:**
- Store assets: generate icons and splash from the existing PWA assets in `expense-ai/assets`.
- Store listing copy.
- Privacy policy, Play Data Safety and Apple privacy labels. UPI IDs and email are personal data.
- Crash reporting: ask the user which service.
- EAS production profiles, then submit to TestFlight and the Play internal track.
- An OTA update channel policy.
- **Google sign-in for release** (from Phase 2):
  - Register the Play App Signing key's SHA-1 as an Android OAuth client (Play Console > App integrity; there may be more than one certificate), plus the upload key if it isn't the EAS one.
  - In a minified (R8) release build, confirm that Google sign-in errors still reach JS with their `ERR_*` codes.
  - Follow Google's sign-in button branding.
  - Recheck the `googleid` 1.2.0 pin if Expo has moved to Kotlin 2.3 or later.

**Production backend rollout (with the user, step by step):**
1. Back up Supabase, or confirm point-in-time recovery is available.
2. Confirm Preview deployments can't touch the production DB.
3. Review every pending migration's SQL. They should all be additive.
   - **Q18:** the solo-participant validation is already live (shipped to production via `main` in `4e22b54`, 2026-10-16, with the WhatsApp webhook signature check). Existing solo expenses with a group guest, another user's guest or a duplicate participant can't be edited. If users report it, size the impact with a read-only count on a Supabase snapshot or replica.
4. Deploy at a low-traffic time, and check the `/api/mobile/auth/*` routes before the app goes live.

**Decisions (user, 2026-10-25, at the start of Phase 11):**
- **Store accounts: stay free for now.** Build everything that doesn't need Play Console or Apple Developer (EAS production profiles, a signed AAB and a sideloadable APK, listing copy, Data Safety and Apple privacy answers as docs, the OTA policy). Store submission becomes a guided checklist for when the accounts are paid. So: no Play internal track, no TestFlight, no Play signing SHA-1, no App Links in this phase.
- **Crash reporting: Sentry**, set up with the user step by step after the code is built; its auth token is an EAS secret.
- **Production rollout: in this chat, guided, at the end**, once the code work and the suites pass. Every step waits for the user's OK.
- **Recents: hide the app only when app lock is on.** Everyone else can still take screenshots to share balances.
- **Account deletion: build it (both stores require it).** Anonymise, and only while the user's balance is ₹0 everywhere (like the group-delete guard). Name becomes "Deleted user"; email, UPI ID and bot links are wiped; sessions, push tokens and personal transactions are removed; the user leaves every group. Other people's history stays intact. Available in the app's Me tab and on the web Me page.

**API compatibility rule from here on:** old app versions stay installed for months, so never remove or rename response fields. Add new ones, or introduce `/api/v1/*`.

**Later decisions (user, 2026-11-14, during the phone run):**
- **Account deletion checks first.** The first version asked for the fingerprint, then was refused, with the reason below the fold. Now `GET /api/me/deletion` (read-only) decides up front: the app and the web show either "Settle up first" with the groups, or a two-line confirmation. No "₹0" wording: the user read "₹0 in every group" as their own balance.
- **Gemini stays on the free tier**, so expense text and monthly totals are declared as **shared** with Google (Play Data Safety, privacy page).
- **Audience: 18+** in the store listing; the Terms and the privacy page's Children section now say 18+ too.
- **Phase 12 added:** an app redesign (several design directions, pick one) and moving "Simplify payments" into group settings.

**Handoff:**
- **Production rollout: done 2026-11-14 at 16:20 IST.** `main` fast-forwarded to `feature/native-app` (`985d776`, 29 commits) and pushed; Vercel ran the three migrations and went live at 16:21. The branch rule changes: **`main` now holds the native-app backend**; `feature/native-app` stays local and level with `main`.
  - **Backup first:** Supabase is on the Free plan (no backups), so a `pg_dump` of `public` was taken: `D:\splitkaro-backup\splitkaro-2026-11-14.dump` (68 KB, verified with `pg_restore --list`). It holds every user's personal data: **delete it once the rollout has run cleanly for a while** (user).
  - **Vercel Preview no longer shares the live DB:** `DATABASE_URL` and `DIRECT_URL` are now Production only (they were All Environments). Previews can't migrate live data.
  - **Migrations:** production had 15, all finished; the three pending ones were reviewed as purely additive. After the deploy: 16 users, 4 groups, 121 expenses, 12 settlements (identical to the backup), and the new tables exist.
  - **Env:** nothing new needed in production; none of the test-only variables is set (rechecked on the day; two new ones added to `RELEASE.md`: `REALTIME_SUBSCRIBER_IDLE_MS`, `REALTIME_SUBSCRIBER_CHECK_MS`).
  - **Live audits** (run on a local restore of the backup, then deleted): Phase 3 all zero; Phase 4 all zero except 45 off-paise split rows (15 expenses, one group) and 2 off-paise payments, which the integer-paise ledger already handles.
  - **Smoke checks:** dev login 404; the mobile auth routes, nonce, push-token, events and the deletion check answer as expected; the privacy page shows the deletion section; the user signed in on the web and the dashboard, a group and the Me page load. Vercel logs: one `Redis operation timed out` on a group page (the request fell back to the DB) and Node `url.parse` deprecation warnings from NextAuth.
- **Backend** (no new migration):
  - **Account deletion** (`src/lib/account-deletion-service.ts`, `DELETE /api/me`, `GET /api/me/deletion`; web Me page). Anonymises the user row (name "Deleted user", tombstone email `deleted-<id>@deleted.invalid`, UPI/password/bot ids null), deletes sessions (push tokens cascade), personal transactions, the user's own guests and records only between them, and personal activity rows; leaves every group (last real member: the group is deleted; last real admin: the earliest-joined real member becomes admin); scrubs the email from all activity rows. Legacy mixed-case duplicate rows are deleted with it. Refused (409 `ACCOUNT_UNSETTLED`, `groups[{id,name,isMember}]`, `hasIndividualBalances`) while any balance is open. Groups are locked in id order, then the user rows; the user's own racing writes (profile save, group create, personal entries, guests, app sign-in) wait and are refused. Rate limits: 10 deletes and 30 checks per 10 min.
  - **Bearer requests re-read the user row:** a deleted or missing user gets 401 (was 404). One extra read per bearer request.
  - **One Redis subscriber per server instance** (`src/lib/realtime.ts`) shared by every SSE stream, with ref-counted channels; a lost connection ends every stream on the instance; a connection quiet for 10 s is pinged before a new stream relies on it (half-open sockets).
- **Tests:** `e2e-correctness.mjs` **1998** (+98 `account`, +29 `realtime`, +19 deletion check), `resilience` **150**, `e2e-security.mjs` **547**, `e2e-mobile-auth.mjs` **45**, `e2e-google-auth.mjs` **72**. Production `next build` clean. Set `E2E_PG_PORT` when a second test cluster runs on another port (the scripts default to 55432).
- **App** (`mobile/`; README §11 account deletion, §13 the cold-start fix, §15 release):
  - **EAS profiles:** `preview` (APK, channel `preview`) and `production` (AAB, channel `production`, auto-increment), with the live API URL, the web client id and the Sentry DSN in `eas.json`. `submit.production` targets Play's internal track (draft).
  - **OTA:** expo-updates, runtime version `fingerprint`, checks on load without waiting. **Publish only with `scripts/eas-update.mjs`** (a plain `eas update` on this PC would bundle `.env.local`'s local server URL).
  - **Bug found on the phone and fixed: a push tapped while the app was killed opened Home.** expo-updates delays loading in release builds, and expo's `ReactActivityDelegateWrapper.onNewIntent` drops new intents until loading is ready (still so in expo 58.0.25); the task survives in Recents, so the tap arrives as a new intent. `plugins/with-updates-no-delay-load.js` sets `EX_UPDATES_ANDROID_DELAY_LOAD_APP=false`. Recheck after every expo upgrade (README §13).
  - **Sentry** (`src/monitoring/crash-reporting.ts`): org `splitkaro-le`, project `react-native`; off without a DSN and in dev; no user identity, IP, replay, screenshots or tracing; emails, UPI ids, tokens and query strings scrubbed; build-version tags kept. Sentry-side IP storage is off and the data scrubbers are required. Source maps upload only once `SENTRY_AUTH_TOKEN` is an EAS secret (not set yet).
  - **Recents:** hidden (FLAG_SECURE on Android, which also blocks screenshots) only while app lock is on.
  - **Assets:** icon, adaptive icon, splash and notification icon generated from the web logo (`scripts/generate-app-assets.mjs`); a Google sign-in button that follows Google's branding.
  - **Permissions:** storage, `READ_MEDIA_IMAGES` and `SYSTEM_ALERT_WINDOW` blocked; **never block `DETECT_SCREEN_CAPTURE`** (expo-screen-capture crashes at start on Android 14+ without it; caught in review).
  - **Local release builds** against the local server: `ALLOW_CLEARTEXT_HTTP=1` (README §15); afterwards `expo prebuild --clean` in a clean shell (done).
- **Docs:** `STORE_LISTING.md`, `PRIVACY_DECLARATIONS.md` (final permission list from the release APK), `RELEASE.md` (build/OTA policy, store checklist, rollout runbook); privacy page and Terms updated (effective 14 November 2026).
- **Acceptance run** (2026-11-14, Redmi 9, Android 12/MIUI, local release build against the local test server):
  - Opens from the launcher icon with the new icon and splash.
  - Google sign-in in the minified (R8) build: cancel is silent, offline shows the connection hint, real sign-in works.
  - **Cold-start push tap:** failed first (landed on Home), fixed as above, rechecked: a fresh process opened Goa Trip with the new expense.
  - **Cold-start share** opened Add from Message prefilled.
  - App lock on: Recents shows a black card; reopening shows the lock.
  - **Account deletion:** refused up front with "Settle up first" while unsettled; after settling, the two-line confirmation, the fingerprint, then the login screen with "Your account has been deleted". In the DB the row was anonymised, sessions, tokens and memberships were gone, and the group's 14 expenses were kept.
  - **Sentry:** a forced crash (`am crash`) arrived as `RemoteServiceException` in the project.
  - **The EAS preview APK against production** (build `c4750866`, channel `preview`, Expo's signing key): installed on the Redmi, signed in with the user's real Google account, the real groups loaded, Notifications on. **A push sent by the production server was not tested** (the user skipped writing a test expense into live data).
- **Review:** three independent reviews (deletion backend, realtime, mobile) found no high-severity backend issue; everything they found was fixed: an Android 14+ start-up crash (blocked `DETECT_SCREEN_CAPTURE`), the OTA helper splitting messages on Windows, scrubbed build versions in crash reports, own writes landing on a deleted row, legacy duplicate rows surviving deletion, emails left in activity rows, a blocking `KEYS` fallback, and the half-open Redis connection.
- **Not verified:**
  - iOS (no Mac, no Apple account): share extension, Face ID, the app-lock `Modal` over native-stack modals, iOS push, Sign in with Apple.
  - The web deletion modal in a browser (API e2e only).
  - JS error capture end to end in a release build (the native crash was checked; the JS scrubbing was checked in a harness).
  - Store submission (no Play Console, no Apple account).
  - A push sent by the production server to the preview build (Phase 9 proved delivery through Expo and FCM from the local server).
- **Open for the user:**
  - Delete `D:\splitkaro-backup\splitkaro-2026-11-14.dump` once the rollout has run cleanly for a while, and `D:\acct.log` (a leftover test log).
  - Vercel: mark `NEXTAUTH_SECRET`, `GEMINI_API_KEY`, `REDIS_URL`, `GOOGLE_CLIENT_SECRET` and `DATABASE_URL` as **Sensitive** ("Needs Attention"), and consider limiting the secrets shared with Preview (`REDIS_URL` is on All Environments).
  - Watch Vercel logs for `Redis operation timed out` over the next days: frequent ones mean Redis is far from Vercel's region (raise `REDIS_TIMEOUT_MS` or move Redis).
  - Native-speaker review of the new Hindi and Odia strings (deletion, Settle up first).
  - Before the first store build: `SENTRY_AUTH_TOKEN` as an EAS secret (source maps), Play Console (12 testers for 14 days), Play App Signing SHA-1 as an OAuth client, App Links (`assetlinks.json`), Apple account and Sign in with Apple. Checklist: `RELEASE.md` §2.
- **Leftovers / notes for later phases:**
  - **Phase 12** (redesign, Simplify payments into settings) is next.
  - Grok (xAI) as a Gemini fallback is still queued.
  - Lost-update check: still deferred.

---

## Phase 12 — App redesign

Added by the user on 2026-11-14, during Phase 11. The app's stock look should become smoother and better looking.

**Scope:**
- **Several design directions first.** Produce a few distinct visual directions for the main screens (Home, a group, add expense, settle up, Me), as mockups the user can compare side by side. The user picks one (or combines parts), and only then is it applied across the app.
- Things to settle in the chosen direction: colour and the accent themes (keep money-positive green and owed red semantic, see the theme invariant), typography, spacing, cards and lists, motion and transitions (smooth navigation, press feedback, list and sheet animations), empty and loading states, dark mode, and how Hindi and Odia text fits.
- **Move "Simplify payments" off the group page into group settings.** Today the app shows the toggle as a card on the group page (`mobile/src/components/groups/group-summary.tsx`, `SimplifyToggle`) and the group settings screen (`group-settings.tsx`) has it too. Keep it in settings only. Decide with the user whether the web group page (`expense-ai/src/app/(dashboard)/groups/[groupId]/page.tsx`) follows.
- Keep the accessibility basics: contrast in both themes, touch-target sizes, TalkBack labels (a TalkBack pass is still open from Phases 9 and 10).

**Decision to ask up front:** which screens the design directions cover, and whether the web app gets the same redesign or stays as it is.

**Decisions (user, 2026-11-14, at the start of Phase 12):**
- **Mockups cover the five planned screens** (Home, a group, add expense, settle up, Me). Three directions were drawn: A Soft Cards, B Ink Header, C Quiet Ledger.
- **Mockups stay local.** No claude.ai artifacts for designs (the account is shared). They live in `docs/native-app/design-mockups/phase-12-directions.html`, which is listed in `.git/info/exclude`, so it is never committed. Open the file in a browser; it has light/dark and accent switches.
- **Chosen: B + Ledger.** B's ink header (the screen's key number big on a deep ink block, content on a white sheet sliding over it), Space Grotesk for numbers and titles with Inter for text, the bottom tab bar with a pill indicator (the native tabs stay), an extended floating Add button. Every list uses C's ledger: a date column (the day shows once per day), thin dividers, the amount on the right with a short note under it, payments on a light green band. Settle up keeps B's ink top with C's receipt rows. Add expense and Me follow B.
- **The ink header is never the accent colour**, so a "+₹" figure never sits on red or orange in the Rose or Sunset accents; money stays emerald/rose (theme invariant).
- **Web: mobile first, then the web.** Once the app's redesign is final, the same design goes to the web (its own step; the web is untouched in this phase).
- **Simplify payments:** the web already shows it only in its Group Settings modal, so only the app changes.

**Progress (2026-11-14, first pass, on the emulator):**
- **Built** (mobile only, no backend change, typecheck and lint clean; README §8 "The Phase 12 look" explains the pieces):
  - Theme: B's palette, ink colours, the accent's darker `fill` for buttons (white text passes 4.5:1 in every accent), `dangerFill`; Space Grotesk (`@expo-google-fonts/space-grotesk`) for display variants; labels 12 px.
  - New primitives: `ui/ink.tsx` (`InkHeader`, `InkSheet`, `InkTile`, `InkChip`), `ui/ledger.tsx` (`LedgerRow`, `LedgerMonth`, `withLedgerDates`, with `ledgerDate()` in `lib/dates.ts`), `ui/fab.tsx`, `ui/link-button.tsx`, `ui/pressable-scale.tsx` (press shrink, off for reduced motion); `Segmented look="underline"`; `Button` variants `outline` and `onInk` (+ `expanded`).
  - Screens: login, Home, Groups (+ Activity, People), a group (ink header with your net, Insights / Who Owes Whom toggles, balance rows, ledger feed, floating Add), Personal (+ All Transactions), Settle up (ink amount, receipt rows), Add expense (group and solo: big amount, avatar pickers, split checklist with each share, folded "Describe it"), Me (ink profile, sections). Other screens take the new primitives as they are.
  - **Simplify payments moved into group settings.** The phase text said settings already had it; it didn't (only the group page did), so it was moved, keeping its refetch-after-refusal behaviour.
  - **Status bar:** one controller (`theme/status-bar.ts`) driven by stack `screenListeners`; stacked `<StatusBar>` components didn't restore after a card push between nested stacks (found on the emulator).
  - **Android icons:** `expo-symbols` loads its font per icon and stays blank if a load fails (seen on a cold start); the font is now loaded with the app's fonts under the splash.
- **Checked on the emulator** (Pixel_6_API_36_Play, new dev build, local test server, dev login as aarav): every main screen in light and in dark + Rose (money stays green/rose), status-bar icons on 11 navigation paths, a settlement recorded end to end, the equal-split shares, Hindi on Home.
- **Noted, not changed:** "1 entries" (existing plural string); the server shows a payee's UPI ID only once they have acted in the group, so Settle up for a seeded member can show no UPI box.
- **Emulator note:** start it without `-no-snapshot-save`, or the dev build installed during a session is lost at the next boot (happened once; reinstall with `adb install -r android/app/build/outputs/apk/debug/app-debug.apk`).

**Phone review (2026-11-15, the user on the Redmi, release build against the local test server, rich seed data):** changes asked for and made, each rechecked on the phone:
- **Group page:** Balances (with the Settle buttons), Who Owes Whom and Insights all start closed behind the ink-header toggles, one open at a time; the open toggle is accent-filled (a lighter tint didn't show which was open). Who Owes Whom is divider rows with an avatar pair, the payer's name and "owes <name>", so long and short names line up.
- **Toggle:** a custom `ui/toggle.tsx` replaces React Native's `Switch` (MIUI restyled it and it looked broken), used in group settings (Simplify), Personal (include groups) and Me (app lock). Simplify refusing to turn off while a former member has a balance is the server's 409, shown as before.
- **Activity / Groups:** the redundant subtitle and section headers removed.
- **Amounts:** two decimals whenever there are paise ("₹565.60"), none for whole rupees; `scripts/check-currency.mjs` follows the rule (400,035 values match).
- **People tab:** one row per person (net, first place "+N"), biggest first, tap for the per-place lines; Friends folded.
- **New group:** add people while creating: friend suggestions (checklist), "Add <email>" (account looked up first), "Add <name> as a guest"; picks shown newest first in a fixed-height line above the pinned Create button, so the form never jumps; scrolling closes the keyboard. Created first, then people added (`useAddPeopleToNewGroup`); a failed add still opens the group with an alert pointing at Members.
- **Rename:** the group name field starts at the beginning of a long name.

**Handoff (2026-11-15):**
- Mobile only, no backend or schema change. Typecheck, `expo lint` and the currency check clean. `mobile/android` was regenerated with `expo prebuild --clean` without `ALLOW_CLEARTEXT_HTTP`, so local release builds are back to HTTPS only.
- **The Redmi has the local-test release build**, not the live app: reinstall the live preview APK from the EAS link before using it for real.
- **Carried over (not in this phase, by the user's choice):** the same friend picker on the group Members screen (offered, not asked for); a closer look at group members, transaction and personal-parse screens (they only inherit the new primitives); a TalkBack pass (open since Phases 9 and 10); Odia text in the new screens; an EAS build and OTA of the redesign to testers.
- The web is untouched: Phase 13.

---

## Phase 13 — Web redesign

Added by the user on 2026-11-15, during Phase 12 ("next lets plan this same ui for web view"). The web app (`expense-ai/`) gets the look and behaviour the app ends Phase 12 with. Start it in a new chat once Phase 12 is approved and committed, so the app's design is final.

**Source of truth:** the app as it stands at the end of Phase 12: `mobile/README.md` §8 "The Phase 12 look", `mobile/src/theme/` (palette, tokens, fonts) and `mobile/src/components/ui/`. The local mockups (`docs/native-app/design-mockups/phase-12-directions.html`) are only the starting point; the app went further after the phone review.

**Scope:**
1. **Theme.** Add the ink colours (`ink`, `onInk`, `onInkSecondary`, `inkTile`, `inkBorder`, `inkPositive`, `inkNegative`), the accent's darker `fill` and `dangerFill` as CSS variables in `src/app/globals.css` (light and dark), exposed through the Tailwind 4 `@theme` block. Load Space Grotesk with `next/font` for numbers and titles next to Inter. Keep the accent themes, and keep money green/rose whatever the accent (theme invariant); the ink header is never the accent colour.
2. **Primitives** in `src/components/ui/`: InkHeader / InkSheet / InkTile, LedgerRow (date column, the day shown once, thin dividers, amount right with a note under it, payments on a light green band), Toggle switch, floating Add button, underline Segmented, Button variants `outline` and `onInk` (an open panel toggle is accent-filled), Chip, the avatar pair.
3. **Screens**, one at a time, checked before the next:
   - Home (`dashboard/page.tsx`), Groups with Activity and People (`dashboard/groups/page.tsx`).
   - A group (`groups/[groupId]/page.tsx`, 2,600+ lines): ink header with your net, Balances / Who Owes Whom / Insights toggles that all start closed, Who Owes Whom as avatar-pair rows, the ledger feed. Split the parts being restyled into components under `src/features/groups/components/` rather than growing the file; no behaviour change while moving.
   - Settle up (`PaymentConfirmModal`, `UpiPickerSheet`): ink amount, receipt rows.
   - Add expense (`SoloExpenseModal`, `MessageExpenseModal`, `VoiceExpenseModal`, the group expense form): big amount, avatar pickers, split checklist with each share.
   - New group (`create-group/page.tsx`): the app's people picker (friend suggestions, add by email with the account lookup, add a guest, picks shown newest first in a fixed strip above Create). Same APIs as the app, no backend change.
   - Personal and All Transactions, Me, then login / welcome.
4. **Behaviour parity from the phone review:** amounts show two decimals when not whole (check the web's currency formatter against `mobile/src/lib/currency.ts`); People shows one line per person (net, first place + "+N", expand for the breakdown), biggest balance first, Friends folded; Simplify payments stays in Group Settings only (already the case on the web).
5. **Wide screens.** The app layouts are phone-width; the web needs a desktop answer (see the decision below).
6. **Strings** go in `src/locales/` (en, hi, or); no hardcoded English.

**Not in scope:** backend or schema changes (none expected; stop and ask if one turns up), new features beyond what the app has.

**Testing:** on the local stack only (Postgres on 55432, `scripts/dev-redis.mjs`, `next dev` against them; never the live Supabase data). Check each screen at phone width and desktop width, light and dark, two accents (one of them Rose, for the money-colour invariant), Hindi and Odia, keyboard navigation and screen-reader labels, offline (`public/offline.html` stays self-contained; new fonts must not break `public/sw.js` caching). `npm run lint` and `npm run build` clean.

**Shipping:** the web is live on Vercel from `main`, so this ships like the branch (review, backup, the user's OK, then fast-forward `main`), and every logged-in web user sees it at once.

**Decided (user, 2026-11-15):** **web mockups first**, because the web needs large-screen layouts the app never had. Draw the main web screens (Home, Groups, a group with its panels, add expense, settle up, new group, Me) at phone width and at desktop width, in light and dark, as local HTML only (`docs/native-app/design-mockups/`, git-excluded; no claude.ai artifacts). The user picks the desktop layout from them; only then is code changed.

**Decisions to ask up front:**
- **Desktop layouts to draw:** for example a centred column, a two-pane layout (list and detail side by side), and a sidebar navigation in place of the bottom bar.
- **Rollout:** ship the web redesign together with the app's next release, or on its own.
