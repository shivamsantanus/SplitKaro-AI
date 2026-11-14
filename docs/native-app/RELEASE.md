# SplitKaro — release runbook

Phase 11 (2026-10-25). Three parts:

1. **Builds and OTA updates:** the EAS profiles, the fingerprint runtime, what may ship over the air.
2. **Store submission checklist,** for when the Play and Apple accounts are paid (they are not yet:
   decision 2026-10-25).
3. **Production backend rollout:** taking `feature/native-app`'s backend (Phases 0-11) live on
   Vercel + Supabase, step by step, with a check and a stop condition for each step.

Companion docs: `STORE_LISTING.md` (listing copy), `PRIVACY_DECLARATIONS.md` (Data safety, App
Privacy, permissions), `ACCOUNTS.md` (accounts and IDs), `mobile/README.md` (building; §15 for
release builds and Sentry), `PHASES.md` (rules and handoffs).

**Rules that apply to everything below** (from `PHASES.md`):
- The Supabase DB holds live user data. Nothing here writes to it except `prisma migrate deploy`
  during the rollout (§3), with the user's OK at each step.
- `feature/native-app` is local-only: it is never pushed. The web ships through `main`.
- **API compatibility, from now on:** old app versions stay installed for months, so the server
  never removes or renames a response field or a route. Add new fields, or introduce `/api/v1/*`.
- Every step that touches a console, a store, EAS or production waits for the user's OK.

---

## 1. Builds and OTA updates

### 1.1 Build profiles (`mobile/eas.json`)

| Profile | Distribution | Android output | Channel | API server | Used for |
|---|---|---|---|---|---|
| `development` | internal | APK with the dev client | none (the dev client loads from Metro) | `.env.local` (the local test server) | Day-to-day development. Never pointed at production. |
| `preview` | internal (an EAS install link) | **APK**, sideloaded | `preview` | `https://splitkaro.tristech.in` | Testing a release-like build on real phones while the stores are unpaid (ACCOUNTS.md §4). Testers allow "install unknown apps" for their browser. |
| `production` | store | **AAB** (`app-bundle`) | `production` | `https://splitkaro.tristech.in` | Play and App Store. `autoIncrement` bumps the build number. |

- **Versions:** `appVersionSource: "remote"`, so EAS holds the Android `versionCode` / iOS
  `buildNumber`; `autoIncrement` on `production` bumps it on every build. The user-visible version
  is `expo.version` in `app.json` (1.0.0); bump it by hand for a new store release.
- **Signing:** EAS holds one Android keystore for the app (SHA-1 `DE:0E:…:2A:54`, registered as the
  "SplitKaro Android (EAS)" OAuth client, so Google sign-in works in preview and production builds).
  With Play App Signing that keystore becomes the **upload key**; Play re-signs with its own key,
  whose SHA-1 must then be registered too (§2.1).
- **A sideloaded preview APK and a Play install can't replace each other** (different signing
  keys): a tester switching to the Play build must uninstall the APK first (local data is lost;
  the account isn't).
- **Build environment variables** (`EXPO_PUBLIC_API_URL`, `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID`) are in
  each profile's `env` in `eas.json`; neither is secret. `SENTRY_AUTH_TOKEN` is an **EAS secret**
  in the `preview` and `production` environments (never in `eas.json`, never in the repo).
  `ALLOW_CLEARTEXT_HTTP` (`app.config.js`) is for local test builds only and throws on EAS.
- **Never** point a development build or a local release build at production, and never point
  preview/production at the local test server.

### 1.2 Runtime version: `fingerprint`

`app.json` has `"runtimeVersion": { "policy": "fingerprint" }`. The runtime version is a hash of
everything native: the installed native packages and their versions, `app.json`/`app.config.js`
(plugins, permissions, icons, splash), `modules/`, `plugins/`, and the generated native config.
An OTA update is delivered only to builds whose fingerprint equals the one the update was bundled
with. So:

- A JS-only change made on the same commit's native state ships OTA to every build that has the same
  fingerprint.
- Any native change gives new builds a new fingerprint. Old builds silently stop receiving updates
  made after it (they keep running what they have); they need the new store build.
- `app.config.js` must return `app.json` unchanged in every shell (its comment explains why): a
  config that read the environment would give `eas build` and `eas update` different fingerprints.
- To see a project's fingerprint locally: `npx @expo/fingerprint --help` (Expo's CLI). EAS shows
  each build's fingerprint on its page, and `eas update` warns when no build matches.

### 1.3 What may ship OTA, and what needs a store build

| Change | OTA? |
|---|---|
| Screens, logic, styles, translations (`src/**`), JS-only npm packages | **Yes** |
| Images and fonts loaded by JS (`require('./x.png')`) | Yes |
| A new or upgraded package with native code (anything `npx expo install` adds that has `android/`/`ios/` code), an Expo SDK upgrade | **No**: store build |
| `app.json` / `app.config.js` changes: plugins, permissions, scheme, icon, splash, notification icon, `runtimeVersion`, `updates` | **No** |
| `modules/google-credential`, `plugins/*` | **No** |
| `google-services.json` | **No** |
| A JS change that **calls an API route, field or behaviour the deployed backend doesn't have yet** | **No, not until the backend is deployed first** |
| A JS change that depends on a native capability added in a newer build | Only to that build's fingerprint (automatic), never to older ones |

**Hard rules for every OTA update:**
1. **Backend first.** Never publish an update that calls a route or relies on a response field the
   production backend lacks. Deploy the backend (additively, §3), check it, then publish.
2. **Additive API only** (the compatibility rule above): old installs keep calling the old shapes.
3. **The right API URL in the bundle.** `eas update` doesn't read `eas.json`'s build `env`. It takes
   variables from the EAS environment named with `--environment`, and locally also from
   `.env`/`.env.local`, which on the dev PC point at the **local test server**. Before the first
   update: create `EXPO_PUBLIC_API_URL` and `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID` (plain-text visibility)
   in the EAS `preview` and `production` environments, always pass `--environment`, and publish from
   a checkout **without `.env.local`** (move it aside, or use a clean clone): Expo doesn't document
   which source wins when both define a value. After publishing, open the preview build and sign in
   once to prove the bundle talks to production.
4. **Test on `preview` first,** then publish the same commit to `production`.
5. **Upload Sentry source maps for the update** (Sentry's Expo guide: `npx sentry-expo-upload-sourcemaps dist`
   after `eas update`), or crash reports from that update have unreadable stack traces.
6. No secrets in the bundle: only `EXPO_PUBLIC_*` values, all public.

### 1.4 Publishing, staged rollout and rollback

Commands (EAS CLI 25+; run as `npx eas-cli@latest …` from `mobile/`; check `--help` first, flags
change between releases):

```bash
# 1. Preview: testers' preview APKs pick it up on their next cold start (checkAutomatically ON_LOAD)
npx eas-cli@latest update --channel preview --environment preview --message "Fix: …"

# 2. Production, staged: 10% of production installs first
npx eas-cli@latest update --channel production --environment production --message "Fix: …" --rollout-percentage=10

# 3. Watch Sentry for a day (new errors, crash-free sessions for the new update id), then widen
npx eas-cli@latest update:edit           # interactive: pick the update, set 50, later 100

# Abandon a staged rollout (everyone goes back to the previous update)
npx eas-cli@latest update:revert-update-rollout

# Roll back a fully rolled-out update: interactive, either republish the previous update or
# tell clients to run the update embedded in their build
npx eas-cli@latest update:rollback
# Republish a known-good update group directly
npx eas-cli@latest update:republish --group <update-group-id>
```

- Branch-based rollouts (`eas channel:rollout`) exist too; per-update percentages are simpler for
  this project.
- `checkAutomatically: ON_LOAD` with `fallbackToCacheTimeout: 0`: the app starts on what it has and
  downloads the update in the background, so a new update reaches a user on their **second** cold
  start after publishing. A rollback reaches them the same way.
- A rollback never fixes server-side data. If an update wrote something wrong, fix the data or the
  backend separately.
- Expo's free plan has a monthly update-download quota; check the usage page before a big rollout.

---

## 2. Store submission checklist (when the accounts are paid)

Do these as a guided session, one console at a time (ACCOUNTS.md rules: the user clicks and types
passwords; IDs and fingerprints go into `ACCOUNTS.md`, secrets never).

### 2.1 Google Play

1. **Play Console account** (USD 25, Individual, ACCOUNTS.md §2.2). Identity verification takes days.
2. **Create the app:** name from `STORE_LISTING.md` §1.1, default language English (India), App,
   Free. Package `com.splitkaro.app` is fixed by the first upload.
3. **Play App Signing:** accept Google-managed signing at the first upload. The EAS keystore is the
   upload key.
4. **Register the Play app-signing key as an Android OAuth client** in Google Cloud project
   **Split-Karo** (`split-karo-491319`): Play Console > Test and release > App integrity > App
   signing shows the **app signing key certificate SHA-1** (there may be more than one certificate;
   register each). Google Auth Platform > Clients > Create client > Android, package
   `com.splitkaro.app`. The **upload key** is already registered ("SplitKaro Android (EAS)"); if a
   non-EAS upload key is ever used, register its SHA-1 too. Without this, Google sign-in in the Play
   build fails (`ERR_ACCOUNT_REAUTH_FAILED` on Android 12, see Phase 2A). Record the SHA-1s in
   `ACCOUNTS.md` §1.
5. **Service account for `eas submit`:** Google Cloud > IAM > Service accounts > create one (in
   Split-Karo), grant it access in Play Console > Users and permissions (release to testing tracks),
   create a JSON key and upload it to expo.dev > Credentials > Android > Google Play service account
   key. The JSON is secret: Expo keeps it, delete the downloaded file. (`eas.json` `submit.production`
   already targets the `internal` track as a `draft`.)
6. **First upload:** `eas build -p android --profile production`, then `eas submit -p android
   --profile production` (or upload the AAB by hand the first time, which Play requires for some new
   apps).
7. **Internal testing track:** add the user's own testers by email; install from the Play link.
   Check: Google sign-in (the Play-signed build), push, a cold-start notification tap and a cold-start
   share in this release build (Phase 9/10 leftovers), voice, app lock, UPI chooser.
8. **Closed test: 12 testers for 14 days** (required for new personal developer accounts before
   production access). Line up 12+ people with Google accounts early; they must stay opted in for
   the whole 14 days. Then apply for production access (Play asks about the test).
9. **App content** (Policy > App content): privacy policy URL, ads (none), app access (reviewer Google
   account, `STORE_LISTING.md` §3), content rating (`STORE_LISTING.md` §1.3), target audience
   (§1.4), Data safety (`PRIVACY_DECLARATIONS.md` §1, with the account deletion URL
   `https://splitkaro.tristech.in/privacy#delete-account`), financial features declaration, government
   app (no), advertising ID (no).
10. **Release manifest check:** dump the permissions from the release AAB (`bundletool dump manifest`)
    and compare with `PRIVACY_DECLARATIONS.md` §3.1. Block `SYSTEM_ALERT_WINDOW` and the two storage
    permissions in `app.json` (`android.blockedPermissions`) if they are still there. No `AD_ID`.
11. **Store listing:** copy and graphics from `STORE_LISTING.md` §1 (512 icon, 1024x500 feature
    graphic, 4-8 phone screenshots from test data only).
12. **Android App Links (with the Q25 decision):**
    - Verified `https://splitkaro.tristech.in/...` links need `https://splitkaro.tristech.in/.well-known/assetlinks.json`
      on the live site, listing package `com.splitkaro.app` with the **SHA-256** of the Play
      app-signing key (and of the EAS key, for preview APKs), plus `intentFilters` with
      `autoVerify: true` in `app.json` for the paths the app should open. That is a native change
      (new build) and a web change (a static file; must be served as `application/json` without
      redirects).
    - **Q25 decision for the user:** today the bots' link pages (`/link-telegram`, `/link-whatsapp`)
      open in the system browser (Phase 8). With App Links, the app could catch them and show its own
      confirm screen, which needs a bearer-auth link route (additive) and a new screen. Decide whether
      to build that, or keep the browser flow and exclude the link paths from the App Links filter.
    - Until then, deep links stay on `splitkaroai://` (notifications only).
13. **Before production rollout:** the production backend is live (§3), `STORE_LISTING.md` and
    `PRIVACY_DECLARATIONS.md` answers re-checked against the final build, Sentry receiving events
    from the release build, staged rollout (start at 10-20%) in Play's production track.

### 2.2 Apple (App Store)

1. **Apple Developer Program** (USD 99/year, Individual, ACCOUNTS.md §2.3). Needs an Apple ID with
   2FA; enrolling from an iPhone/Mac is faster.
2. **Sign in with Apple (guideline 4.8):** an app offering Google sign-in must also offer an
   equivalent privacy-friendly login, which in practice is Sign in with Apple. **Blocking for any iOS
   submission.** Needs: the capability on the App ID, a backend route verifying Apple ID tokens
   (additive, like `/api/mobile/auth/google`), the private-relay email decision (adding members by
   email can't find relay addresses; ACCOUNTS.md §2.3), and the button on the login screen. Its own
   phase.
3. **App ID** `com.splitkaro.app` with Push Notifications, Sign in with Apple and App Groups
   (`expo-sharing`'s share extension); EAS can create these during the first `eas build -p ios`.
4. **APNs key** (.p8): create in Certificates, Identifiers & Profiles > Keys, upload to EAS
   credentials (or let EAS create it). Secret: Expo keeps it.
5. **iOS OAuth client** for Google sign-in in Split-Karo (bundle ID `com.splitkaro.app`); the iOS
   Google sign-in path itself isn't built (Phase 2 was Android only).
6. **App Store Connect API key** for `eas submit` (Users and Access > Integrations), uploaded to EAS.
7. **App Store Connect record:** name, subtitle, keywords, description, URLs, age rating, review
   notes and demo account from `STORE_LISTING.md` §2-3; App Privacy from `PRIVACY_DECLARATIONS.md` §2.
8. **TestFlight** (internal testers first), then submit for review.
9. **iOS checks left by Phases 9-10** (none were possible without a Mac and the account):
   - **App lock `Modal` stacking:** with a native-stack modal open (Settle, expense), RN's `Modal`
     may not show above it, or a pushed modal may land above the lock. Check on a device; if wrong,
     switch the lock screen to `FullWindowOverlay` (react-native-screens). Also the Recents snapshot
     while app lock is on.
   - **Share extension:** the App Group wiring between the extension and the app, and that shared
     text reaches Paste a Message (cold and warm).
   - **Face ID** prompt and the passcode fallback; the purpose string.
   - **Push:** APNs delivery through Expo, the permission prompt, a cold-start tap.
   - **UPI:** the bare PhonePe / Google Pay / Paytm buttons (`LSApplicationQueriesSchemes`), and the
     message when none is installed.
   - **Speech:** Apple's recogniser in en-IN/hi-IN/or-IN, and both permission prompts.
   - The privacy manifest generated by Expo (`PRIVACY_DECLARATIONS.md` §2.4).

---

## 3. Production backend rollout

Goal: everything the branch changed in `expense-ai/` (Phases 0, 2, 3, 4, 6, 7, 8, 9 and 11) goes
live on Vercel against Supabase, with three (or more) additive migrations, before any app build
points real users at it. Guided, in the Phase 11 chat, **each step only after the user's OK**.
Claude prepares commands and SQL; the user runs anything against Supabase, Vercel or GitHub.

### Step 0. Preconditions (local)

- The lead has committed Phase 11 on `feature/native-app`; `git status` is clean.
- Final suites on a fresh local server (recipe in `PHASES.md`): `e2e-correctness.mjs` (all areas),
  `e2e-correctness.mjs resilience`, `e2e-security.mjs`, `e2e-mobile-auth.mjs` and
  `e2e-google-auth.mjs`, each at the count in the latest `PHASES.md` handoff; backend `tsc` and eslint on changed files; `npm run build` in
  `expense-ai/` (a production build catches what `next dev` doesn't).
- **Stop if** any suite fails or the build fails.

### Step 1. Backup, or confirm point-in-time recovery

- Supabase dashboard > Database > Backups: check whether the project has **PITR** (Pro plan add-on)
  or **daily backups** (Pro), and when the last one ran. On the free plan expect no restorable
  backup in the dashboard (check what the page says).
- If there is no recent restorable backup, take a logical dump yourself, read-only:
  `pg_dump "<DIRECT_URL>" -Fc -f splitkaro-<date>.dump` from a machine with Postgres 17 client tools.
  It contains every user's personal data (emails, UPI IDs): keep it encrypted, outside the repo and
  OneDrive, and delete it once the rollout is confirmed.
- Note the dump's size and a few row counts (`select count(*) from "User"`, `"Expense"`,
  `"Settlement"`, `"GroupMember"`) for Step 6.
- **Check:** a backup timestamp from today, or a dump file that `pg_restore --list` reads.
- **Stop if** neither exists.

### Step 2. Make sure Preview deployments can't touch the production DB

`vercel.json` runs `npm run build:vercel` = `prisma migrate deploy && next build` for **every**
deployment, previews included.

- Vercel > Project > Settings > Environment Variables: look at `DATABASE_URL` and `DIRECT_URL`. Each
  is ticked for Production, Preview and/or Development.
- **If Preview uses the production values:** any pushed branch with a migration migrates live data,
  and every preview serves live data with unreleased code. Fix one of two ways (user decision):
  1. Give Preview its own database (a separate Supabase project), or remove the DB variables from
     Preview so preview builds fail rather than touch production; or
  2. Gate the migration: `"build:vercel": "([ \"$VERCEL_ENV\" != production ] || prisma migrate deploy) && next build"`
     (Vercel builds run `sh` on Linux). This only stops the migration; previews still read and write
     live data at runtime, so option 1 is better.
- `feature/native-app` itself is never pushed, so this branch can't create a preview; the risk is
  any future branch.
- **Check:** Preview's DB variables point elsewhere (or are absent), or the gated script is on `main`.
- **Stop if** Preview still shares the production DB and the user hasn't chosen.

### Step 3. Review the pending migrations

List them: `git diff --name-only origin/main..HEAD -- expense-ai/prisma` (run again on the day: a
later phase may add one). On 2026-10-25 the branch has:

| Migration | What it does | Additive? | Locks / cost |
|---|---|---|---|
| `20261016000000_add_mobile_sessions` | New table `MobileSession` (FK → `User` ON DELETE CASCADE) and its index | Yes | New table: instant. |
| `20261024044044_add_created_by` | Nullable `createdById` on `Expense` and `Settlement`, an index on each, FKs → `User` ON DELETE SET NULL. **No backfill**: old rows stay NULL and follow the "added by the payer" rule. | Yes | `ADD COLUMN` without default: metadata only. `CREATE INDEX` (not concurrent) blocks writes to those two tables while it builds: seconds at this app's size. The FK check scans NULLs only. |
| `20261024150441_add_device_tokens` | New tables `DeviceToken` (unique token, unique `mobileSessionId` ON DELETE CASCADE) and `PushTicket` | Yes | New tables: instant. |

Phase 11's account deletion needs **no** migration (it anonymises the existing `User` row). If the
command lists anything else, read its `migration.sql` the same way.

- **Read each `migration.sql`** and confirm: no `DROP`, no `ALTER COLUMN … TYPE`, no `NOT NULL` on an
  existing column, no data `UPDATE`/`DELETE`.
- **Confirm the live migration history**, read-only in the Supabase SQL editor:
  `select migration_name, finished_at, rolled_back_at from _prisma_migrations order by started_at desc limit 5;`
  The newest should be `20260723093029_add_solo_placeholder_owner`, finished, none failed. A failed
  row makes `migrate deploy` refuse (P3009).
- **Old code against the new schema works** (all additive), so a Vercel rollback after the migration
  is safe (Step 8).
- **Stop if** any migration isn't additive, or `_prisma_migrations` shows a failed or unexpected
  migration.

### Step 4. Environment variables

Compared on 2026-10-25, and again on 2026-11-14, with
`git grep -ohE "process\.env(\.[A-Z_0-9]+|\[\"[A-Z_0-9]+\"\])" <ref> -- expense-ai/src` for
`origin/main` and `HEAD` (plus the names `push-service.ts` reads through `testOverride()`). Re-run on
the day.

| Variable | New on the branch? | Production | Notes |
|---|---|---|---|
| `NEXTAUTH_SECRET` | Read directly now (mobile token keys, `session.ts`) | **Required, already set** (NextAuth used it on `main`) | Don't rotate it during the rollout: that signs every web user out. |
| `DATABASE_URL` | Read directly now (`local-database.ts` guard) | Already set | |
| `GOOGLE_CLIENT_ID` | No | Already set | Also the audience of every app ID token. |
| `GOOGLE_MOBILE_CLIENT_IDS` | Yes | **Leave unset** | Extra accepted audiences; the app uses the web client as `serverClientId`, so none is needed. Never put an Android client ID in it. |
| `EXPO_ACCESS_TOKEN` | Yes | **Unset**, unless Expo's enhanced push security is turned on for the project | Then it is required for every push, as a Vercel secret. |
| `ALLOW_DEV_LOGIN`, `DEV_LOGIN_PASSWORD` | `ALLOW_DEV_LOGIN` is new | **Must NOT be set** | Dev login also needs a local DB host and a non-production `NODE_ENV`, so it can't turn on in production, but don't rely on that. |
| `REALTIME_REVALIDATE_MS` | Yes | **Must NOT be set** | Test override (honoured only outside production with a local DB). |
| `REALTIME_SUBSCRIBER_IDLE_MS`, `REALTIME_SUBSCRIBER_CHECK_MS` | Yes (Phase 11, shared subscriber) | **Must NOT be set** | Test overrides, same guard. |
| `EXPO_PUSH_API_URL`, `PUSH_RECEIPT_DELAY_MS`, `PUSH_RECEIPT_INTERVAL_S` | Yes | **Must NOT be set** | Test overrides (same guard); a set `EXPO_PUSH_API_URL` would send pushes nowhere. |
| `MOCK_GOOGLE_JWKS_FILE`, `NODE_OPTIONS` with `mock-google-jwks.mjs` | Scripts only | **Must NOT be set** | Test mock for Google keys. |
| `E2E_*` | Scripts only | **Must NOT be set** | |
| `WHATSAPP_APP_SECRET` | No (already on `main`) | Already set | |
| `GEMINI_API_KEY`, `REDIS_URL`, `TELEGRAM_BOT_TOKEN`, `WHATSAPP_*`, `NEXTAUTH_URL`, `NEXT_PUBLIC_APP_URL` | No | Already set | |

New dependency: `jose` (Google ID-token verification). No `vercel.json` or build-script change on
the branch (unless Step 2 adds the gate).

- **Check:** Vercel's Production variables contain none of the "must NOT be set" names.
- **Stop if** any of them is set in Production.

### Step 5. Read-only live audits (before the deploy)

Run, in the Supabase SQL editor, `expense-ai/scripts/live-audit-phase3.sql` and
`expense-ai/scripts/live-audit-phase4.sql` (each is a `READ ONLY` transaction that outputs ids and
counts only). They show what the new rules will touch: wildcard-email takeovers, case-duplicate
emails, guest admins and groups with no real admin (Phase 3); bad or duplicate splits, off-paise rows,
values outside the new limits, guests used outside their group, balances of people who left,
ownerless guest-paid payments (Phase 4).

- **Check:** both run without error; save the output (ids and counts only) for comparison.
- **Stop and discuss if** a finding is large enough that users would hit the new refusals at once
  (for example many groups with no real admin, or many rows outside the limits that the web can then
  only resend unchanged). Fixing data is a separate, explicit decision, never part of the deploy.

### Step 6. Merge and deploy (low-traffic time)

- Pick a low-traffic window (late night IST). Tell active users if any are expected.
- Locally: `git checkout main && git pull`, then `git merge feature/native-app`. If `main` moved since
  the branch last merged it, resolve any conflicts on `main` and rerun the suites before going on.
  Then `git push origin main`: the user does the push, or OKs it. (`feature/native-app` itself is
  still never pushed.)
- Vercel builds `main`: `prisma migrate deploy` applies the pending migrations, then `next build`.
- Watch the build log: the three migrations listed as applied, the build green.
- **Check:** `_prisma_migrations` (read-only) lists the three new migrations as finished; the row
  counts from Step 1 are unchanged.
- **Stop if** `migrate deploy` fails: the deployment fails and the previous one keeps serving. Read
  the error, don't retry blindly; a half-applied migration needs `prisma migrate resolve` after the
  fix (with the user).

### Step 7. Smoke checks (no test data in live accounts unless the user agrees)

Read-only or rejected-before-any-write requests first:

```bash
B=https://splitkaro.tristech.in
curl -s -o /dev/null -w "%{http_code}\n" -X POST $B/api/mobile/auth/dev -H 'content-type: application/json' -d '{}'          # 404: dev login is off
curl -s -o /dev/null -w "%{http_code}\n" -X POST $B/api/mobile/auth/google -H 'content-type: application/json' -d '{}'       # 400: route live, body refused
curl -s -o /dev/null -w "%{http_code}\n" -X POST $B/api/mobile/auth/refresh -H 'content-type: application/json' -d '{}'      # 400: refreshToken is required
curl -s -w "\n%{http_code}\n" -X POST $B/api/mobile/auth/google/nonce                                                        # 200 with a nonce (stateless; bumps a 60 s rate-limit counter in Redis)
curl -s -o /dev/null -w "%{http_code}\n" -X PUT $B/api/mobile/push-token                                                     # 401
curl -s -o /dev/null -w "%{http_code}\n" $B/api/events                                                                       # 401
curl -s -o /dev/null -w "%{http_code}\n" $B/privacy                                                                          # 200; the page shows "Deleting Your Account"
```

Then, in a browser, as the user's own account:
- Web sign-in with Google; the dashboard, a group page and the Me page load; the Me page shows the
  delete-account control (don't use it).
- **Live updates:** open the same group in two tabs (or web + phone), add an expense in one, see it
  in the other within seconds. This writes a real expense: do it only in a group the user owns for
  testing (or agrees to), and delete the expense afterwards.
- **The app against production:** a preview build (§1.1) signs in with Google, loads groups,
  registers its push token (Me tab: Notifications On), receives a push for an expense added on the
  web, and signs out (token gone). Same caveat: only the user's own test group.
- Vercel > Logs: no new 500s; Sentry (app) quiet.
- **Stop and roll back (Step 8) if** sign-in fails on the web, any page 500s, or the dev route
  answers anything but 404.

### Step 8. Rollback

- **Vercel instant rollback** (Deployments > the previous production deployment > Instant Rollback)
  restores the old code in seconds. The migrations stay applied: they are additive, and the old code
  ignores the new tables and columns. Don't try to reverse them.
- Then `git revert` the merge on `main` (or reset `main` with the user's OK) so the next push doesn't
  redeploy it, fix on the branch, and repeat from Step 0.
- Data written by the new code during the window (new `createdById` values, mobile sessions, push
  tokens) stays and is harmless to the old code.
- If data itself was damaged, restore from Step 1's backup only with the user, and only after
  sizing what would be lost since.

### Step 9. After the rollout

- Run both audit SQL files again (read-only) a day later and compare.
- **Redis connections (free plan: 30).** Each Vercel instance holds one shared client, and **each
  open realtime stream (web tab or app in the foreground) holds one more subscriber connection**
  (`realtime.ts`). Watch the Redis Cloud console's connection graph for the first days. Above about
  25, new streams fail (the web and app fall back to their reconnect/backoff and pull-to-refresh, and
  writes are unaffected because Redis calls fail open), but it's time to share one subscriber per
  server instance (the Phase 9 leftover) or move to a paid plan.
- Expo push receipts: `DeviceNotRegistered` prunes tokens; no action unless Vercel logs Expo errors.
- Update `PHASES.md` (status, handoff) and `ACCOUNTS.md` with anything new.

### What changes for web users

When the branch ships, the live website changes too (Phases 3, 4, 7, 8, 11):

- **Sign-in:** Google accounts with an unverified email are refused; signing in never overwrites a
  name you set yourself.
- **UPI IDs** are shown only to members who currently owe you, and only once you've been active in
  the group; the settle screen says so when one is hidden.
- **Who may change what:** only the person who added an expense (or individual payment) can edit or
  delete it (old entries: the payer; fallbacks: admins); only the payer or receiver can record a
  payment (admins for guests); a recorded payment can be **undone**.
- **Guards:** a group can't be deleted while anyone in it has an open balance (leaving already
  required a settled balance; with simplify on, it now uses the right balances); guests can't be admins; adding by email is capped (25 at a time) and not allowed in archived groups.
- **People who left** keep a "(left)" row with their balance and a Settle button; expenses involving
  them can't be edited or deleted; simplify can't be turned off while they still have amounts.
- **Validation:** amounts up to ₹10 crore, rounded to paise; descriptions up to 200 characters; dates
  from 2000 to a year ahead; clear error messages instead of "something went wrong".
- **No duplicates** from double clicks or retries; live updates reconnect on their own and also
  refresh friends and individual payments; a deleted group sends you back to the list.
- **AI limits:** 20 parses a minute and 300 a day (shared with the bots), 30 insight refreshes an hour.
- **Privacy:** no other users' emails in the activity feed or expense lists; individual payments you
  didn't pay show only the payer and your share.
- **Bots:** linking Telegram/WhatsApp asks for confirmation on the website; messages are capped at
  1000 characters and rate-limited.
- **Account deletion** on the Me page (only when everything is settled), and an updated privacy
  policy and terms.
