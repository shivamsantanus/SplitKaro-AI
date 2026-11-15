# SplitKaro AI — native app

Android and iOS app built with Expo SDK 58 (expo-router, TypeScript, React Compiler).
It talks to the Next.js API in `../expense-ai` using bearer tokens.

The work is planned phase by phase in [`../docs/native-app/PHASES.md`](../docs/native-app/PHASES.md).
Endpoint shapes are in [`../docs/native-app/API_CONTRACT.md`](../docs/native-app/API_CONTRACT.md).
Read `AGENTS.md` before touching any Expo API: SDK 58 changed many of them.

Current state (Phase 5): Google sign-in on Android, dev login, a home screen showing
`GET /api/me`, and sign-out, with the full token lifecycle. On top of that, the shared
foundations for the real screens: translations in English, Hindi and Odia, light/dark plus
6 accent colours, UI primitives, typed query hooks for every read endpoint, and one
invalidation helper (§8). iOS shows "coming soon" until Sign in with Apple is decided.
The app targets Android and iOS only; the web client is the PWA in `expense-ai`.

## 1. Run a local API server

Never point the app at production. Dev login only works against a local database, and
the app must only ever talk to the local test server.

Follow "Local test database" in `PHASES.md`. It starts a throwaway Postgres on port
55432, the in-memory Redis stand-in (`scripts/dev-redis.mjs`) and `next dev` on port 3100,
with `ALLOW_DEV_LOGIN=1`. For a **real** Google sign-in from the app, start `next dev`
without the Google key-set mock that the Google e2e script uses.

**Why plain HTTP.** A phone can't trust the self-signed certificate from
`next dev --experimental-https`, so the server for the app runs over plain HTTP:
`next dev -H 0.0.0.0 -p 3100`. Debug builds allow cleartext HTTP; release builds don't.
We don't use a public tunnel (ngrok and similar), because it would put dev login, which
signs anyone in as any user, on the internet.

## 2. Configure the app

```bash
cp .env.example .env.local      # gitignored
```

| Variable | Value |
|---|---|
| `EXPO_PUBLIC_API_URL` | Android emulator: `http://10.0.2.2:3100` (the emulator's alias for your PC). Phone on the same Wi-Fi: `http://<your PC's LAN IP>:3100`, and allow Node through Windows Firewall on private networks. |
| `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID` | The **web** OAuth client ID: the same value as `GOOGLE_CLIENT_ID` in `expense-ai/.env`. Not an Android or iOS client ID. Not a secret; it ships in the app. |

`EXPO_PUBLIC_*` values are baked in when the bundle is built. After changing one, reload
the app fully. If a value is missing or malformed, the login screen says so.

## 3. Build and run (development build)

The app needs a **development build**: Expo Go can't load our Google sign-in module, and
Expo Go for SDK 58 isn't in the stores yet. `npx expo start --go` still runs the app in
Expo Go with dev login only.

**Prerequisites** (Windows, as set up on the dev PC):

- **JDK 17.** Gradle uses `JAVA_HOME`, and Android Studio's bundled JBR is JDK 25, which
  Expo doesn't support. In PowerShell, for the session:
  `$env:JAVA_HOME = 'C:\Program Files\Eclipse Adoptium\jdk-17.0.20.101-hotspot'`
- **Android SDK pieces for SDK 58:**
  `sdkmanager "platforms;android-37.0" "build-tools;37.0.0" "ndk;27.1.12297006"`
  (Platform 37 is `android-37.0` in sdkmanager; `android-37` doesn't exist.)
- **The private debug keystore**, see section 6. Prebuild fails without it.
- **An emulator with current Google Play services.** The `google_apis` images ship Play
  services that can't update (2023's on API 34), which can't serve Sign in with Google.
  Use a Google Play image, or a physical phone:

  ```bash
  sdkmanager "system-images;android-36;google_apis_playstore;x86_64"
  avdmanager create avd -n Pixel_6_API_36_Play -k "system-images;android-36;google_apis_playstore;x86_64" -d pixel_6
  # then in <ANDROID_AVD_HOME>/Pixel_6_API_36_Play.avd/config.ini: PlayStore.enabled=yes, hw.ramSize=4096
  emulator -avd Pixel_6_API_36_Play -dns-server 8.8.8.8,1.1.1.1
  ```

  `-dns-server` works around the emulator's DNS timing out on this PC.

**Build and start:**

```bash
npm install
npx expo run:android      # first time, and after any native change: prebuild, Gradle build, install
npx expo start            # JS-only changes: Metro for the installed dev build
```

A cold first build takes 10 to 25 minutes. After adding a package with native code,
changing `app.json` or a config plugin, or editing `modules/`, run
`npx expo prebuild --clean` and then `npx expo run:android`. Never edit `android/` by hand;
it is generated and gitignored.

**Windows long paths.** Native libraries' C++ codegen produces object file paths over 260
characters, which the Ninja bundled with AGP's CMake can't handle while Windows long paths
are off (the default). `plugins/with-windows-cmake-object-path.js` sets
`expo.android.cmakeObjectPathMax=0` when prebuild runs on Windows, so CMake hashes long
object names instead. EAS (Linux) builds keep Expo's default.

**A physical phone over USB** (USB debugging on). This skips Wi-Fi and firewall setup:

```bash
adb reverse tcp:8081 tcp:8081      # Metro
adb reverse tcp:3100 tcp:3100      # API server; set EXPO_PUBLIC_API_URL=http://localhost:3100
npx expo run:android --device <serial from "adb devices">
```

The forwarding resets whenever the USB connection drops, so re-run the two `adb reverse` lines after a reconnect. A dev build is built for one CPU architecture, so an emulator APK won't install on a phone; build per device. On Android 12 (MIUI), opening a **dev** build from the launcher icon can crash inside expo-dev-launcher; reopen it from Recents instead (see Phase 2A in `PHASES.md`).

**Testing offline on an emulator.** Load the bundle over the adb tunnel, so airplane mode
cuts only the API and Google, not Metro:

```bash
adb reverse tcp:8081 tcp:8081
adb shell am start -a android.intent.action.VIEW -d "exp+splitkaro-ai://?__expo_url=http%3A%2F%2Flocalhost%3A8081"
adb shell cmd connectivity airplane-mode enable    # disable to go back online
```

## 4. Checks

```bash
npm run typecheck                     # checks the shared copies, regenerates typed routes, then tsc --noEmit
CI=1 npx expo lint --max-warnings 0
npx expo-doctor
node scripts/check-currency.mjs       # the INR formatter against the web's Intl output (400k values)
```

`npm run typecheck` runs `expo customize tsconfig.json` first, because `expo-env.d.ts`
and `.expo/types` are generated and gitignored. Plain `tsc` fails on a fresh clone.
It also runs `scripts/sync-shared.mjs --check`, which fails if a shared copy has drifted
or the app-only translations are missing a Hindi or Odia key (see §8).

## 5. How auth works

| Piece | File |
|---|---|
| API client: bearer header, errors, token refresh, sign-in/out | `src/api/client.ts` |
| Token storage (one SecureStore key, JSON) | `src/auth/token-storage.ts` |
| Auth state (`loading` / `signedOut` / `signedIn`) | `src/auth/auth-context.tsx` |
| Google sign-in, JS side: availability, nonce hand-off, error mapping | `src/auth/google-sign-in.ts` |
| Google sign-in, native side (Android Credential Manager) | `modules/google-credential/` |
| Route guards and splash handling | `src/app/_layout.tsx` (`Stack.Protected`) |
| TanStack Query client, focus and online wiring | `src/query/query-client.ts` |

The rules follow the Phase 0 token contract:

- The access token lasts 15 minutes. The client refreshes it before a request when less
  than 60 s remains. It corrects for a wrong device clock using the server's `Date` header.
- On a 401, the client refreshes once and retries once.
- Only one refresh runs at a time. Parallel requests share it, so the refresh token rotates
  exactly once.
- A 401 from `/refresh` signs the user out. A network error, 5xx or any other status keeps
  the tokens, and the next attempt reuses the same refresh token.
- Sign-out clears local state first, so it works offline, then calls `/logout`, then clears
  Google's remembered account choice.
- Every sign-in and sign-out bumps a generation counter. A refresh or retry from an older
  generation can never write tokens back or run as the next user.
- A cold start trusts stored tokens without checking the device clock. A dead session is
  caught by the first refresh.

**Google sign-in (Android).** The button runs Credential Manager's "Sign in with Google"
flow (`GetSignInWithGoogleOption`), which always shows Google's account chooser and lets
the user add an account. It returns a Google ID token whose audience is the web client ID.

Each tap first POSTs `/api/mobile/auth/google/nonce` for a single-use nonce (valid 10
minutes) and passes it to `signInAsync(webClientId, nonce)`, which hands it to
`GetSignInWithGoogleOption.Builder.setNonce`. Google copies it unchanged into the token's
`nonce` claim. The app then sends the token once to `POST /api/mobile/auth/google` and gets
our own tokens back. The server accepts a token only if its nonce was issued and not yet
used, so a token can be exchanged exactly once: neither the nonce nor the token is stored,
and a failed exchange is never retried with the same token (the user taps again, which
fetches a new nonce). Builds made before Phase 3 pass a null nonce and are rejected.

We wrap Credential Manager in our own small Expo module rather than use a library:

- The free `@react-native-google-signin` package is built on Google's legacy Sign-In SDK,
  which Google removed from `play-services-auth` 22.0.0 and no longer supports (Sept 2026).
  Its Credential Manager version is paid.
- `react-native-nitro-google-signin` was 4 months old with one maintainer, lost error codes
  on Android, and needs a C++ build that hits the Windows path limit.
- Don't add either alongside our module: it pulls `play-services-auth` 22, which breaks the
  legacy library.
- `googleid` is pinned to exactly 1.2.0: 1.2.1 ships Kotlin 2.4 metadata, which the Kotlin
  2.2 compiler of RN 0.88 can't read. Recheck when Expo moves to Kotlin 2.3 or later.
  Rechecked in Phase 11 (expo 58.0.19): still Kotlin 2.2.0 (`react-native/gradle/libs.versions.toml`,
  which Expo's autolinking plugin uses), so the pin stays.

Native errors reach JS as `error.code`:

| Code | Meaning | Shown |
|---|---|---|
| `ERR_CANCELED` | The user closed the chooser, or reopened the app from the launcher mid-flow | Nothing |
| `ERR_DEVELOPER_CONFIG` | Play services rejected the setup: package, SHA-1 or client ID | Dev: setup hint. Release: "temporarily unavailable" |
| `ERR_ACCOUNT_REAUTH_FAILED` | "Account reauth failed" after picking an account: offline, or an unregistered SHA-1 | Dev: both causes. Release: connection hint |
| `ERR_INTERRUPTED` | Network trouble talking to Google | "Couldn't reach Google" |
| `ERR_NO_CREDENTIAL` | No account could be offered, usually outdated Play services | Add an account / update Play services |
| `ERR_PROVIDER_MISSING`, `ERR_UNSUPPORTED` | No usable Credential Manager provider | Update Google Play services |
| anything else | | "Google sign-in didn't complete" |

The app checks connectivity first, so offline it says so without opening Google's UI.
Dev builds append the code to the message, e.g. `[ERR_DEVELOPER_CONFIG]`. Server errors map
by status: 401 is a rejected account (bad token or unverified email), except 401 "Sign-in
expired, please try again" (the nonce expired or was already used), which says "Sign-in
took too long. Try again." 503 means the server couldn't reach Google's keys or its Redis
for the nonce. A 429 from the nonce or sign-in endpoint says "Too many attempts".

## 6. Google sign-in setup (Android)

Google only issues ID tokens for our web client to an app whose package name **and signing
certificate SHA-1** are registered as an Android OAuth client in the **same** Google Cloud
project as that web client. Each signing key needs its own client: this PC's debug key, the
EAS keystore, and later the Play App Signing key. Phase 2A walks through the console steps.

**1. The private debug keystore.** Local builds are signed with
`%USERPROFILE%\.android\splitkaro-debug.keystore`, not the React Native template's
`android/app/debug.keystore`. That template key is public: every Expo app ships it. A client
registered for its SHA-1 would let any APK named `com.splitkaro.app` get tokens for our
backend. **Never register `5E:8F:16:06:2E:A3:CD:2C:4A:0D:54:78:76:BA:A6:F3:8C:AB:F6:25`.**

Create it once per PC; prebuild fails until it exists:

```bash
keytool -genkeypair -keystore "%USERPROFILE%\.android\splitkaro-debug.keystore" -storepass android -alias androiddebugkey -keypass android -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=SplitKaro Debug, O=SplitKaro, C=IN"
keytool -list -v -keystore "%USERPROFILE%\.android\splitkaro-debug.keystore" -alias androiddebugkey -storepass android   # SHA1: line
```

Keep the alias and passwords as shown: the template's signing config expects them. To use
another file, set `SPLITKARO_DEBUG_KEYSTORE` to its path before prebuild; it must live
outside the project. `plugins/with-local-debug-keystore.js` points the debug signing config
at it, and EAS builds are left to EAS's own keystore. After creating or moving the keystore,
run `npx expo prebuild --clean`, because `expo run:android` reuses an existing `android/`.
To check a built APK:
`apksigner verify --print-certs android/app/build/outputs/apk/debug/app-debug.apk`.

**2. The Android OAuth client** (Phase 2A): in the project that owns `GOOGLE_CLIENT_ID`,
Google Auth Platform > Clients > Create client > Android, package `com.splitkaro.app`, and
the SHA-1 from step 1. Don't add Android client IDs to the server's
`GOOGLE_MOBILE_CLIENT_IDS`: tokens carry the web client as their audience.

**3.** Set `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID` (section 2), add a Google account to the
emulator (Settings > Passwords & accounts), and run the server without the key-set mock.

**EAS builds.** The project is `splitkaro-ai`, owned by the Expo team `luckythesinners-team`.
`eas.json` has a `development` profile:

```bash
npx eas-cli@latest build -p android --profile development
```

- EAS builds are signed with the EAS keystore (SHA-1 `DE:0E:AA:84:…:2A:54`), registered as a second Android client.
- EAS uploads from the repository root, filtered **only** by the root `.easignore`, which uploads just `mobile/` sources. eas-cli on Windows ignores nested `.gitignore` files, so never delete `.easignore`. After editing it, check the upload with `npx eas-cli@latest build:inspect -p android --profile development --stage archive --output <empty dir>`.
- `.env.local` is never uploaded. A development build loads its JS from Metro on your PC, so it needs no EAS environment variables. Preview and production builds take their public `EXPO_PUBLIC_*` values from their profile's `env` in `eas.json` (section 15).
- MIUI may cancel `adb install` of the large APK. Instead, `adb push` it to `/sdcard/Download` and install it from File Manager.

## 7. Dev diagnostics

Dev builds (`__DEV__`) show a diagnostics card on the Me tab:

- **Expire access token (local):** the next request refreshes first.
- **Corrupt access token (local):** the next request gets a 401, refreshes, and retries.
- **Fire 3 parallel /api/me:** reports the results and how many refresh calls the burst made.
  It should always be 1 after either of the buttons above.
- **Send test error (Sentry):** reports a test error and shows its event id, or says why crash
  reporting is off (section 15).

The token changes are in memory only. Release builds hide the card and the dev-login form.

The card also opens the **kitchen sink** (`/kitchen-sink`, dev builds only): every UI
primitive, with switches for theme mode, accent colour and language.

## 8. Shared foundations (Phase 5)

### Files shared with the rest of the repo

Two kinds of file are **copied in** from elsewhere in the repo. Edit the source, never the copy:

| Source (edit this) | Copy (generated, committed) |
|---|---|
| `expense-ai/src/locales/{en,hi,or}.json` | `src/locales/web/{en,hi,or}.json` |
| `docs/native-app/api-types.ts` | `src/api/types.ts` |

`npm start`, `npm run android` and `npm run ios` re-copy them first; `npm run sync-shared`
does it by hand. The copies are committed because EAS uploads only `mobile/`, so a cloud
build can't read the sources. `npx expo start` on its own skips the copy, and
`npm run typecheck` fails until you sync.

App-only text (sign-in errors, offline notices, dev tools) lives in
`src/locales/app/{en,hi,or}.json` under the `mobile` namespace. Every key needs all three
languages, except `mobile.dev.*` (developer text, English only); the check enforces both.

### Where things live

| Piece | File |
|---|---|
| `t(key, vars)`, language switch (same API as the web's `LanguageContext`) | `src/i18n/language-context.tsx`, `src/i18n/translations.ts` |
| Keys are typed: a key that doesn't exist fails `tsc` | `TranslationKey` in `src/i18n/translations.ts` |
| Server error → localised message (by `code`, then known message, then status) | `src/api/error-message.ts` |
| Colours: light/dark, 6 accents, semantic money colours, the ink header | `src/theme/palette.ts` |
| Spacing, radius, typography; Inter 400-900 for text, Space Grotesk 500-700 for numbers and titles | `src/theme/tokens.ts`, `src/theme/fonts.ts` |
| Theme mode and accent (`useTheme()`) | `src/theme/theme-context.tsx` |
| Language, theme mode, accent kept on the device (AsyncStorage) | `src/preferences/preferences.ts` |
| UI primitives | `src/components/ui/` |
| INR formatting, categories, dates | `src/lib/currency.ts`, `src/lib/categories.ts`, `src/lib/dates.ts` |
| Query keys (the web's) and read hooks | `src/query/query-keys.ts`, `src/hooks/queries/` |
| What to refetch after each mutation | `invalidateAfter()` in `src/query/invalidate.ts` |
| `Idempotency-Key` for create POSTs | `newIdempotencyKey()` and the `idempotencyKey` option in `src/api/client.ts` |

### Rules the primitives encode

- **Money colours never follow the accent.** Owed to you is emerald (`positive`), what you
  owe is rose (`negative`), settled is neutral. Use `<AmountText tone="balance">`. Only
  buttons, tabs, headers and similar brand spots use `primary`.
- **Settled** means it rounds to 0 paise (`isSettled`, `|x| < 0.005`).
- **Dates:** show a `transactionDate` with `formatDate(iso, t, { utc: true })`; send
  `localDateString()`; limit pickers with `transactionDateBounds()`.
- **Sheets** use Expo UI's native `BottomSheet` (`<Sheet>`), with React Native content inside.
- Long lists render a `FlatList` of `ListItem`s, not a mapped `ScrollView`
  (`<Screen scroll={false}>`).

### The Phase 12 look ("B + Ledger")

Chosen by the user from three directions; the mockups are local only
(`docs/native-app/design-mockups/`, git-excluded). How the pieces fit:

- **Ink header** (`InkHeader`, `InkSheet`, `InkTile`, `InkChip` in `ui/ink.tsx`). The main
  screens (Home, Groups, Personal, Me, a group, Settle up, login) put their key number big
  (`variant="hero"`) on a deep ink block; the content sits on a sheet that overlaps its
  bottom edge by `Radius.sheet`. The ink is **never the accent**: money on it uses
  `inkPositive` / `inkNegative`, so a "+₹" never sits on red or orange in the Rose or Sunset
  accents.
- **Status bar.** One controller (`src/theme/status-bar.ts`) sets the icons: light over ink
  or in dark mode, dark otherwise. The stacks report it on focus (`screenListeners` in
  `app/_layout.tsx` and `app/(app)/_layout.tsx`; a new ink route goes in `INK_ROUTES`).
  Never render a `<StatusBar>` component: stacked ones didn't restore after a card push
  between the nested stacks. Tab screens pass `ink` to `<Screen>` (or paint their
  `SafeAreaView` ink) so the strip under the status bar is ink too. Stack screens with ink set
  `headerStyle` to `colors.ink`, so the header and the block read as one and the block
  scrolls away under it.
- **Android icons are a font** (`expo-symbols` draws Material Symbols as text). Each icon
  loads the font itself and stays blank for good if that load fails, which showed as missing
  icons on a fresh start; `src/theme/fonts.ts` now loads it with the app's fonts, under the
  splash.
- **Ledger rows** (`LedgerRow`, `LedgerMonth`, `withLedgerDates` in `ui/ledger.tsx`) for
  every list of money: a date column that shows the day once per day, the amount on the
  right with a short note under it, payments on a green band. `ledgerDate()` in `lib/dates.ts`
  follows the same UTC rule as `formatDate` (an expense's `transactionDate` is UTC midnight,
  a payment's `createdAt` is local).
- **Buttons** fill with the accent's darker `fill` shade (`ACCENTS[*].fill`), not the swatch
  colour, so white text passes 4.5:1 in every accent. `danger` buttons use `dangerFill`.
  `Button`, `Card`, `Fab` and `InkTile` press with a slight shrink (`PressableScale`), off
  when the system asks for reduced motion.
- **Switches** are `Toggle` (`components/ui/toggle.tsx`), never React Native's `Switch`:
  MIUI and other skins restyle the native one with custom colours, and it looked broken on a
  Redmi. The thumb has an outline, not a shadow (Android draws an elevation shadow as a
  polygon under the disabled opacity).
- **Group page panels** (Balances with the Settle buttons, Who Owes Whom, Insights) all start
  closed behind toggles on the ink header, one open at a time, so the expense list comes first;
  the net balance stays in the header. The toggles are one sideways-scrolling row; the open one
  is filled with the accent (`Button variant="onInk" expanded`), the closed ones are a faint tile.
- **People tab**: one row per person (net, first place "+N", owes you / you owe), biggest first;
  tap for the per-place lines (open the group, or Settle for individual payments). Friends is
  folded behind its heading; a friend row starts an individual payment.
- **New group** adds people in the same step: one field filters your friends (`/api/friends`,
  checklist), offers "Add <email>" (looked up first via `/api/users/find`) and "Add <name> as a
  guest". The group is created, then everyone is added (`useAddPeopleToNewGroup`: emails in one
  request, guests in another, 25 each); if that fails the group still opens, with an alert
  pointing at Members. The Create button is pinned above the keyboard, with the picked people
  as one fixed-height, sideways-scrolling line above it, newest first (a note while empty): the bar never
  changes height, so picking or removing people never resizes or moves the list. Scrolling the
  form closes the keyboard (`Screen dismissKeyboardOnScroll`).
- **Amounts** with paise always show two decimals ("₹565.60"); whole rupees show none
  (`formatAmount`, checked by `scripts/check-currency.mjs`). The web adopts this in its redesign.
- **Simplify payments** lives only in group settings (`group-settings.tsx`), with its own
  mutation that refetches after a refusal too (409 `FORMER_MEMBER_BALANCES`).
- Space Grotesk and Inter have no Devanagari or Odia glyphs; Android falls back to the
  system font for those characters, as before.

## 9. Groups screens (Phase 6)

### Navigation

`src/app/(app)/_layout.tsx` is a stack: the tabs, then `group/[groupId]` pushed on top (so the
tab bar hides on a group), then the dev-only kitchen sink. `src/app/(app)/(tabs)/_layout.tsx`
uses Expo Router's **native tabs** (`expo-router/native-tabs`, SDK 58): Home (`index`),
Groups, Personal and Me (profile, preferences, sign out, dev diagnostics).
Tabs have no stack header; each screen draws its own title under the status bar.

A group opens with `router.push({ pathname: '/group/[groupId]', params: { groupId } })`, or
from outside the app with `splitkaroai://group/<id>` (`solo-transactions` is Individual Payments).

### Data

| Screen | Query (key) | Endpoint |
|---|---|---|
| Home | `useOverview()` (`["analytics","overview"]`), `useMe()` | `/api/analytics/overview`, `/api/me` |
| Groups | `useGroups(archived)`, `useGroupAnalytics(open)` | `/api/groups`, `/api/analytics/groups` |
| Group | `useGroupSummary(id)` (`["group",id,"summary"]`) | `/api/groups/:id/summary` |
| Group feed | `useGroupFeed(id)` (`["group",id,"feed"]`, infinite, 30 a page) | `/api/groups/:id/feed` |

The feed is a **FlashList** (`@shopify/flash-list`), not a FlatList: on a Redmi 9 the FlatList dropped 21-26%
of frames on fast flings, FlashList 8-15%, and at normal speed it matches the phone's own Settings app
(numbers in PHASES.md, Phase 6). Keep long lists on FlashList, and keep rows light.

The group screen never loads the full detail: the summary carries the Insights numbers
(computed by the server over every expense), and the feed pages in with `onEndReached`.
Both keys sit under `["group", id]`, so `invalidateAfter()` covers them. A pull to refresh
trims the feed to its first page before refetching, so it doesn't replay every page already
scrolled through. A 403/404 shows "Group not available" (deleted, left or not yours).

### Pieces

| Piece | File |
|---|---|
| Icons (SF Symbols on iOS, Material Symbols on Android, via `expo-symbols`) | `src/components/ui/icon.tsx` |
| Category icons (the web's lucide choices mapped to both sets) | `src/components/category-icon.tsx` |
| Expense and payment ledger rows (`ExpenseRow`, `SettlementRow`) | `src/components/groups/feed-items.tsx` |
| Ink header (your net, members), balances, Who Owes Whom, Insights | `src/components/groups/group-summary.tsx` |
| Pull to refresh for `FlatList` screens (ignored offline) | `src/hooks/use-pull-refresh.ts` |
| "Individual Payments" translated (the server sends English) | `groupDisplayName()` in `src/lib/groups.ts` |

### Differences from the web, on purpose

- Money colours follow Q24: what you owe is rose, never orange, and owed is emerald, never the accent.
- Amounts use lakh grouping everywhere (`₹4,32,135`); the web's groups page uses the browser's grouping.
- Groups are sorted by name, with Individual Payments last; the server's order is undefined.
- The simplify switch is live (admins only). Since Phase 12 it is in group settings, as on the web.

## 10. Money screens (Phase 7)

### Routes (all in the `(app)` stack, above the tabs)

| Route | What | Opened from |
|---|---|---|
| `/new-group` | Create a group (modal) | Groups tab, "Create Group" |
| `/expense?groupId=<id>[&expenseId=<id>]` | Add or edit an expense; `groupId=solo-transactions` is an individual payment (modal) | the group's bottom bar, an expanded expense card's Edit, Groups tab "Individual Payment" |
| `/settle?groupId&payerId&receiverId&payerName&receiverName&amount[&cap&formerName]` | Record a payment, with the receiver's UPI ID and Copy when you pay (modal) | a balance chip; for admins, a guest row in Who Owes Whom |
| `/group-members?groupId=<id>` | Members, add by email, add guests (admins), a guest's balances with Mark settled (admins), leave | the people icon in the group header |

Edit reads the row from the feed already loaded (`["group",id,"feed"]`), once, so a background refetch can't swap it
mid-edit. Delete (expense) and undo (payment) are confirmed with a native `Alert` on the group screen.

### Rules the screens follow (the server enforces all of them)

- **Who may change what comes from the server** (Phase 7): Edit/Delete only when an expense's `canManage` is true
  (Q33: the person who added it), and a payment pill is tappable to undo only when `canUndo` is true (Q31).
- **Payments are recorded by their payer or receiver** (Q29), so Settle lives on your own balance chips. A guest
  can't sign in: admins record a guest's side, from Who Owes Whom or the members screen.
- **Idempotency:** every create sends an `Idempotency-Key`, one per logical submission (`useSubmitKey`), reused on
  retry and replaced only after a success or a 422 `IDEMPOTENCY_KEY_REUSED`. Buttons also guard double taps
  synchronously. A retried DELETE that gets 404 counts as done.
- **Money in whole paise:** `src/lib/money.ts` parses typed amounts (more than two decimals is refused, not
  rounded), applies the ₹10 crore cap, and builds equal splits whose leftover paise go to the payer, as the server
  does. Custom splits must add up exactly before the form sends them.
- **Dates:** the date picker is `@expo/ui`'s drop-in `DateTimePicker` (no extra native module); the form sends the
  chosen local day as `YYYY-MM-DD`, and an edit reopens a stored `transactionDate` as its UTC day.
- **Server validation errors show inline** under the field they name (`components/expense/form-errors.ts`); anything
  else is a banner at the top of the form.
- **UPI IDs** are copied with `expo-clipboard` marked sensitive (no clipboard preview on Android 13+). Native UPI
  intents are Phase 10.
- **The AI draft** ("Describe it") fills the form from `POST /api/groups/:id/parse`; nothing is saved until Save.
- **Keyboard:** Android draws edge to edge (RN 0.88), so the window doesn't shrink for the keyboard. Every form screen
  wraps its content in `KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={useHeaderHeight()}` (from
  `expo-router/react-navigation`); without it, buttons and lower fields sit under the keyboard (found on a Redmi 9).

### Pieces

| Piece | File |
|---|---|
| Mutations (create group, save/delete expense, record/undo payment, add member/guest, leave, solo guest, parse) | `src/hooks/mutations/use-ledger-mutations.ts` |
| One idempotency key per submission | `src/hooks/use-submit-key.ts` |
| Group and individual expense forms, category picker, date field, error routing | `src/components/expense/` |

## 11. Personal finance, activity, people, profile (Phase 8)

### Routes

| Route | What | Opened from |
|---|---|---|
| Personal tab | Month stepper, include-group switch, income/expense/net cards, AI insights, 6-month trend, category bars, the 8 most recent entries | tab bar |
| `/transactions?month&year` | One month's entries, All/Income/Expense filter, unpaged (the API has no paging) | Personal, "View All" |
| `/transaction[?id=]` | Add, or edit one of your own entries (modal) | Personal "Add Transaction", a row's pencil |
| `/personal-parse` | Paste a message → `/api/personal/parse` → edit the rows → one `/batch` save (modal) | Personal "Paste a Message" |
| `/group-settings?groupId=` | Rename, archive/unarchive, delete (admins; others see it read-only) | the gear in the group header |

The Groups tab has three segments: Groups, **Activity** (`/api/activities`) and **People** (every group's `debts`
summed per person, as on the web, with a chip per place the balance lives, then your friends with a name filter and
"Add payment"). `/expense` takes `friendId`/`friendName` to preselect who an individual payment is with. The members
screen gives admins "Make admin" (not for guests) and "Remove".

### Rules

- **Totals (Q14):** Home's overview leaves group shares out, as the web does, and says so; the Personal tab follows its
  include-group switch and says which. The switch lives on the device (`src/preferences/include-group.ts`, Q21).
- **Months (Q15):** every personal query and the overview send the device's month and year.
- **Activity text (Q17):** `src/lib/activity-text.ts` builds the sentence from `type` + `metadata` in the current
  language. A payer, receiver or member it can't name from `/api/friends` (guests, people outside your friends) falls
  back to the server's English text, as do legacy rows without metadata.
- **Your own rows only:** rows derived from a group expense (`source: "group"`) are read-only and link to the group.
  The edit form reads the row once from whichever personal list holds it.
- **Paste flow:** text is capped at 3000 characters; rows with an unknown category or no amount are tinted; a
  `dateReplaced` row says so; one `Idempotency-Key` covers the whole reviewed list, and `/batch` is all or nothing.
- **UPI ID (PII):** shown in full only inside its edit field, masked elsewhere (`maskUpi`, `aa•••@okhdfc`), never logged.
- **Sign out of all devices** calls `DELETE /api/mobile/auth/sessions`, then signs this device out as usual. The web's
  cookie sessions are not affected.
- Bot linking (Q25) stays on the website in the phone's browser.

### Pieces

| Piece | File |
|---|---|
| Personal mutations (save, delete, batch, parse) | `src/hooks/mutations/use-personal-mutations.ts` |
| Group admin mutations (rename/archive, delete, role, remove) | `src/hooks/mutations/use-group-admin-mutations.ts` |
| Profile, sign-out-everywhere and account deletion | `src/hooks/mutations/use-account-mutations.ts` |
| Month stepper, include-group switch, transaction row | `src/components/personal/` |
| Activity and People segments | `src/components/groups/activity-list.tsx`, `people-list.tsx` |

### Account deletion (Phase 11)

Both stores require it. **Delete account** sits at the bottom of the Me tab (danger colour, not the accent). A tap
first asks `GET /api/me/deletion` (`useAccountDeletionCheck`, a mutation so every tap asks afresh; the button shows
a spinner, no fingerprint yet), then one sheet opens in one of two views:

- **Not allowed** ("Settle up first"): one line, each unsettled group as a row (tap closes the sheet and opens the
  group; a group the user left, `isMember: false`, isn't tappable and says to ask a member), and, with
  `hasIndividualBalances`, a row that opens Groups › People (`/groups?segment=people&at=`, `at` new per tap). Only
  a Close button: nothing destructive is offered.
- **Allowed** ("Delete your account?"): two short lines (can't be undone; others see "Deleted user", personal data
  is removed), the red **Delete my account** button and Cancel. The button calls `DELETE /api/me` with
  `{"confirm": true}` (`useDeleteAccount`).

The copy never says "₹0": on a phone that read as the user's own balance.

- **App lock on:** the phone's owner confirms first (`confirmOwnerIfLocked` in `src/security/app-lock.tsx`), only in
  the allowed view. With no screen lock left on the phone it goes ahead, as turning the lock off does.
- **409 `ACCOUNT_UNSETTLED`** (a balance changed between the check and the delete): nothing is deleted, and the same
  sheet switches to the "Settle up first" view (`ApiError.body` carries the groups).
- **200:** the server has already ended every session, so the app signs out locally only:
  `signOut({ accountDeleted: true })` runs the normal sign-out (query cache, tokens, pending UPI payment, last
  notification tap, app-lock prompt state, the remembered Google account) but skips the logout call and the offline
  revoke queue. The login screen then shows "Your account has been deleted" until the next sign-in. A realtime
  `reauth: gone` signs out the same way.
- **Errors** (check or delete): offline (both run with `networkMode: 'always'`, so they fail at once instead of waiting
  to reconnect), 5xx and 429 show a message under the button (or in the sheet) and change nothing. A server without
  the check (404 that isn't the JSON "User not found", or 405) opens the allowed view and lets the `DELETE` decide; a
  405 from the `DELETE` says deletion isn't available. A 404 "User not found" from either counts as deleted; a 401
  after the client's refresh-and-retry signs out normally. Refs guard against a double tap sending two requests.
- **Not handled:** if the response is lost after the server deleted the account, the app shows a network error; the
  next request finds the session gone and signs out without the deletion notice.

## 12. Realtime (Phase 9)

While the app is in the foreground, online and signed in, it keeps one `GET /api/events`
stream open (API_CONTRACT §3) and refetches what each event changed. It closes on
background, offline and sign-out, and reopens on return. Personal transactions publish
nothing, so focus refetching still covers them.

| Piece | File |
|---|---|
| Opening the stream with the bearer token (refresh-and-retry, no 15 s timeout, 404 signs out) | `openEventStream()` in `src/api/client.ts` |
| Event-stream parser (`expo/fetch` chunks, `retry:`, comments) | `src/realtime/sse-parser.ts` |
| Event → query keys, 400 ms coalescing | `src/realtime/event-invalidation.ts` |
| Lifecycle, watchdogs, backoff, `useRealtimeStatus()` | `src/realtime/connection.ts` |
| Mounted once for signed-in users | `<RealtimeConnection />` in `src/app/(app)/_layout.tsx` |

- **Watchdogs:** no `connected` within 10 s, or no bytes for 40 s (the server pings every 15 s): drop and reconnect.
- **Backoff:** 1 s doubling to 30 s with jitter, never below the last `retry:` (15 s after a
  "reconnect later" frame); reset by a `connected`.
- **Tokens:** the stream reconnects 45 s before the access token expires, so the reopen
  refreshes it. `reauth` `expired`/`revoked` reconnects at once (a 401 from the refresh signs
  out); `gone` signs out.
- **After every `connected`:** everything that may be on screen is invalidated, except the
  personal insights (each refetch is an AI call).
- **A group deleted, or one we left or were removed from:** its cached queries are dropped; an
  open screen for it refetches once, gets the 403 and shows "Group not available".

## 13. Push notifications and deep links (Phase 9)

The server sends pushes through Expo's push service, which reaches Android through FCM
(Firebase on the Split-Karo project; see `docs/native-app/ACCOUNTS.md`). iOS needs the
Apple account and isn't set up.

| Piece | File |
|---|---|
| FCM config (public identifiers, committed) | `google-services.json`, `android.googleServicesFile` in `app.json` |
| Notification icon (`assets/images/notification-icon.png`, since Phase 11), colour, default channel | the `expo-notifications` plugin in `app.json` |
| Registration, the Me-tab permission state, tap routing | `src/notifications/push.ts` |
| Mounted once for signed-in users | `usePushRegistration()` and `useNotificationTaps()` in `src/app/(app)/_layout.tsx` |
| Retrying a logout that failed offline | `retryPendingRevokes()` in `src/api/client.ts` |

- **Registration:** after sign-in the app creates the Android channel `activity`, asks for
  permission once per install (Android 13+ only; see below), gets the Expo push token and `PUT`s it with
  the app language to `/api/mobile/push-token`. It re-registers when the language changes,
  when FCM rotates the token, and at least once a day. Registrations run one at a time.
- **Android 13+ reports a never-asked permission as "denied, can ask again"**, not "undetermined",
  so the one automatic ask is remembered in AsyncStorage (`push.permissionAsked`). It is made only
  while the app is active, 1.5 s after the signed-in screens mount: an ask during start-up shows
  no dialog (the dev launcher restarts the activity) but would still use up the one ask.
- **`addPushTokenListener` fires every time the token is read**, not only on a change: compare
  with the last value, or it loops (it did, once, at 14 requests a second).
- **Stopping pushes:** the server deletes the token with its session, so sign-out and "sign
  out of all devices" stop them. A sign-out that can't reach the server keeps the refresh
  token in a "pending revoke" list (SecureStore) and retries at the next start and whenever
  the phone comes back online.
- **Taps:** `data.path` is `/group/<id>`, `/group/solo-transactions` or `/groups`; anything
  else is ignored. The last tap is cleared on sign-in and sign-out, so it never replays for
  another user. In the foreground a push shows as a banner without sound.
- **Dev builds don't route a tap that cold-starts the app** (it lands on Home): the dev
  launcher restarts the activity and drops the notification. A release build routes it
  (checked on the Redmi in Phase 9). Test cold starts with a local release build (section 15).
- **expo-updates broke that in release builds (Phase 11), fixed by `plugins/with-updates-no-delay-load.js`.**
  After the process dies, the task stays in Recents, so a tap recreates `MainActivity` with the old launcher
  intent and hands the notification over as a *new intent*. expo-updates delays loading the app while it picks
  the bundle, and expo's `ReactActivityDelegateWrapper.onNewIntent` drops every new intent until loading is ready
  (still so in expo 58.0.25), so the tap was lost and the app opened on Home. The plugin sets
  `EX_UPDATES_ANDROID_DELAY_LOAD_APP=false`; a cold-start share or deep link took the same path. **Recheck this
  after every expo or expo-updates upgrade:** kill the app with `am kill` (not force-stop), send a push, tap it.
- **Deep links** use the custom scheme: `splitkaroai://group/<id>`. Verified https App Links
  wait for the Play signing key (Phase 11).
- After changing `app.json` or `google-services.json`, run `npx expo prebuild --clean -p android`
  and rebuild.


## 14. Native features (Phase 10)

New native modules: `expo-local-authentication`, `expo-sharing` (receiving shares, experimental
in SDK 58) and `expo-speech-recognition` (community; versioned with the SDK, 58.x). After pulling,
run `npx expo prebuild --clean -p android` and build a new dev build.

| Piece | File |
|---|---|
| UPI pay link and the iOS app list | `src/lib/upi.ts` |
| Pay with a UPI app, copy, "back from your UPI app?" | `src/app/(app)/settle.tsx` |
| Reopening Settle after the phone killed the app mid-payment | `src/payments/pending-upi.ts` |
| Shared text → Paste a Message | `src/sharing/incoming-share.ts`, `src/app/+native-intent.tsx` |
| Speech to text for the AI parsers | `src/hooks/use-voice-input.ts`, `src/components/voice-button.tsx` |
| App lock: setting, start-up state, lock screen | `src/security/app-lock.tsx` |

- **UPI (Q22):** on Android the Settle screen's "Pay with a UPI app" opens
  `upi://pay?pa=…&pn=…&am=…&cu=INR&tn=SplitKaro: <group>` with the amount in the field. Android
  shows its UPI app chooser (or the default app). The UPI ID's Copy button and Record stay, because
  apps may refuse a pre-filled payment to a person. iOS shows PhonePe, Google Pay and Paytm, opened
  bare (their schemes are in `LSApplicationQueriesSchemes`), like the web. Nothing is recorded
  automatically: the user taps Confirm Settlement after paying.
- **Pending payment:** just before a UPI app opens, the Settle values (never the UPI ID) are saved
  in AsyncStorage (`upi.pending`). Closing Settle or recording clears them (the navigation
  `removed` event, not unmount: Android may destroy the activity mid-payment). If the phone kills
  the app during the payment, the next start (within 10 minutes, same account) reopens Settle
  with the "back from your UPI app?" note.
- **Share sheet:** Android accepts `text/plain` (`ACTION_SEND`); iOS gets a share extension
  for text (`expo-sharing` plugin; unbuilt until there is an Apple account). The share opens the
  app with `splitkaroai://expo-sharing`; `+native-intent` sends a cold start to Home and makes a
  share into the running app navigate nowhere. `useIncomingShare()` in the signed-in layout then
  takes the text (once: it clears the payload), cuts it to 3000 characters and opens a new
  `/personal-parse` with it (always a new screen, so rows under review on an open one aren't
  lost). Nothing is parsed until the user taps Parse. Text shared while signed out waits in the
  native module until sign-in (same process only). Reopening the app from Recents after the
  phone killed it may prefill the last shared text again (the system replays the share intent).
- **Voice:** a Speak button under "Describe it" (group expense) and on Paste a Message, plus
  "Voice Note" on the Personal tab, which opens Paste a Message already listening. It uses the
  phone's recogniser (Google's on Android, which may send audio to Google, like Chrome on the web)
  in the app language (`en-IN`, `hi-IN`, `or-IN`), retrying once in `en-IN` if the phone lacks that
  language. When the user stops or goes quiet, the transcript goes straight to the parser, as on
  the web. The field keeps its text until speech replaces it, so a silent or failed session loses
  nothing. Leaving the screen or the app cancels without sending anything.
- **App lock:** off by default; the Me tab's switch asks for the fingerprint, face or screen lock
  both to turn it on and to turn it off. It needs a phone screen lock (PIN, pattern or password);
  the device PIN is always accepted as a fallback. When on, the app locks on every cold start, and
  on return after more than 1 minute in the background (or if the clock went backwards meanwhile).
  Time spent away while a prompt was open counts too, unless the prompt succeeded. The lock screen
  is a `Modal`, which on Android is its own window above everything, native-stack modals
  included; on iOS a `Modal` and a presented screen can stack the wrong way round, so check it
  (or switch to `FullWindowOverlay`) before an iOS release. It offers Unlock and Log out.
  **Signing in doesn't unlock:** Google sign-in offers the phone's own accounts with no password,
  so "Log out, sign back in" must still face the lock. If the phone's own screen lock is
  removed, the next unlock turns the app lock off.

## 15. Release builds, OTA updates and crash reporting (Phase 11)

Store accounts are deferred (free tier), so nothing here submits to a store. New native packages since
Phase 10: `expo-updates`, `@sentry/react-native`, `expo-screen-capture`, `expo-build-properties`. After
pulling, run `npx expo prebuild --clean -p android` and build a new dev build: an older dev build crashes at
start-up because `expo-screen-capture` isn't in it.

### EAS profiles (`eas.json`)

| Profile | Output | Distribution | Channel | Notes |
|---|---|---|---|---|
| `development` | dev client APK | internal | none (loads JS from Metro) | unchanged |
| `preview` | release **APK** (sideload) | internal | `preview` | |
| `production` | release **AAB** | store | `production` | `autoIncrement`: EAS bumps `versionCode`/`buildNumber` (`appVersionSource` is `remote`) |

- `preview` and `production` carry the **public** values in `env`: `EXPO_PUBLIC_API_URL`
  (`https://splitkaro.tristech.in`, the live site) and `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID`. Never secrets there:
  `eas.json` is committed. `EXPO_PUBLIC_SENTRY_DSN` is added when the Sentry project exists (a DSN is public).
- `submit.production` targets the Play **internal** track as a draft, for when the Play Console exists.
  iOS submit needs `ascAppId`/`appleTeamId`, added once the Apple account exists.
- Builds (only when you mean it; they use EAS build minutes):
  `npx eas-cli@latest build -p android --profile preview` or `--profile production`.
- EAS builds are signed with EAS's keystore (SHA-1 `DE:0E:AA:84:…`, already an Android OAuth client), so
  Google sign-in works in a preview APK. Play App Signing re-signs store installs with Google's key: register
  that SHA-1 as another Android OAuth client once the Play Console exists (section 6).

### OTA updates (`expo-updates`)

- `runtimeVersion` uses the **fingerprint** policy: a hash of everything native (packages, config, plugins,
  native module sources). An update reaches only builds with the same fingerprint, so a JS-only change can ship
  over the air and anything native needs a new build.
  `npx expo-updates runtimeversion:resolve --platform android` prints the current one.
- The app checks on every cold start (`ON_LOAD`) without waiting (`fallbackToCacheTimeout: 0`): it starts
  with what it has, downloads in the background, and runs the new update at the next cold start.
- Loading isn't delayed for expo-updates (`plugins/with-updates-no-delay-load.js`, see section 13): the bundle is
  picked on the main thread at start-up. With `fallbackToCacheTimeout: 0` that is a local read, but watch the
  start-up time and ANRs in Play's Android vitals once the app is in the store.
- **Publish only with the helper:** `node scripts/eas-update.mjs <preview|production> "<message>"` (add
  `--dry-run` to see what it would do). A plain `eas update` on this PC bundles `.env.local`, which gives an
  update that talks to the local test server. The helper uses the profile's values from `eas.json` and sets
  `EXPO_NO_DOTENV=1`.
- `app.config.js` must return `app.json` unchanged in normal shells: anything it read from the environment
  would change the fingerprint between `eas build` and `eas update`.
- Dev builds keep loading JS from Metro; updates don't apply to them.

### Crash reporting (Sentry)

| Piece | File |
|---|---|
| `Sentry.init`, privacy scrubbing, the dev test | `src/monitoring/crash-reporting.ts` |
| Init, `Sentry.wrap`, Expo Router `ErrorBoundary` reporting | `src/app/_layout.tsx` |
| Debug IDs for source maps | `metro.config.js` (`getSentryExpoConfig`) |
| Native setup | the `@sentry/react-native/expo` plugin in `app.json` |
| Source-map upload only with a token | `plugins/with-sentry-upload-needs-token.js` |

- **Off** without `EXPO_PUBLIC_SENTRY_DSN` (or with a malformed one), and in dev builds unless
  `EXPO_PUBLIC_SENTRY_DEV=1`.
- **Privacy:** `sendDefaultPii: false`; no tracing, profiling, session replay, logs, screenshots or view
  hierarchy; no user identity (the event's `user` and the device name are deleted). `beforeSend` and
  `beforeBreadcrumb` scrub emails and UPI IDs (anything `x@y`), `Bearer` tokens, access and refresh tokens and
  other long opaque strings, URL query strings and fragments (`upi://pay?…` included), and any field named like
  a token, password, email, UPI ID or phone. Console breadcrumbs are dropped; touch breadcrumbs keep only
  component names (Sentry would otherwise record button text such as names and amounts). Native crash reports
  skip these JS hooks: they carry Sentry's anonymous install id and the native exception text.
- **Errors caught by Expo Router's `ErrorBoundary`** (exported by the root layout) are reported. The boundary
  shows Expo Router's "Something went wrong" screen with Retry, and hides the splash first.
- **Builds without a token:** Android release builds upload JS source maps only when `SENTRY_AUTH_TOKEN` is set
  (and `SENTRY_DISABLE_AUTO_UPLOAD` isn't `true`), so local release builds and EAS builds before the account
  exists succeed and skip the upload. An iOS build needs the token, or `SENTRY_DISABLE_AUTO_UPLOAD=true` as an
  EAS environment variable.

**Left for the user (guided):**

1. Create the Sentry organisation and a React Native project (free plan).
2. Put the DSN in `eas.json` as `EXPO_PUBLIC_SENTRY_DSN` in the `preview` and `production` `env`.
3. Add `"organization"` and `"project"` (the slugs) to the `@sentry/react-native/expo` plugin options in
   `app.json` before the first store build (it changes the fingerprint), or set `SENTRY_ORG`/`SENTRY_PROJECT`
   as EAS environment variables.
4. Create an organisation auth token and store it as an EAS **secret** `SENTRY_AUTH_TOKEN` in the preview and
   production environments (`npx eas-cli@latest env:create`, visibility secret). Never in `eas.json` or `app.json`.
5. Check it: put the DSN and `EXPO_PUBLIC_SENTRY_DEV=1` in `.env.local`, then Me tab > Dev diagnostics >
   **Send test error**: the event id shows and the event appears in Sentry. Then a preview build: its events
   arrive under environment `preview` with readable stack traces.
6. Source maps for OTA updates: `npx sentry-expo-upload-sourcemaps dist` after an update (Sentry's EAS Update
   guide; not tried yet).

### Icons and splash

`node scripts/generate-app-assets.mjs` (from `mobile/`, after `npm install` in `expense-ai/`) draws every image
in `assets/images` from the web logo `expense-ai/assets/icons/logo.svg`, with the web app's `sharp` (no new app
dependency). The outputs are committed, because EAS uploads only `mobile/`.

| File | What |
|---|---|
| `icon.png` | 1024 px, opaque (iOS rejects transparency), full-bleed brand green `#16a34a`, white sparkles |
| `android-icon-foreground.png`, `-background.png`, `-monochrome.png` | adaptive icon layers, 1024 px; the glyph sits well inside the 66 dp safe circle; monochrome is for Android 13+ themed icons |
| `splash-icon.png` | 1024 px, white glyph on transparent, inside the circle Android 12+ clips splash icons to; shown at `imageWidth` 200 on green |
| `notification-icon.png` | 96 px white silhouette on transparent: the status-bar icon (`expo-notifications` plugin) |
| `google-g.png` (+ `@2x`, `@3x`) | Google's standard "G" for the sign-in button |

After regenerating, run `npx expo prebuild --clean -p android`: the images are copied at prebuild.

### Sign in with Google button

`src/components/google-sign-in-button.tsx` follows Google's branding guidelines: the standard "G" (20 dp,
unchanged), "Continue with Google" (translated), Google's light (`#FFFFFF`, `#747775` border, `#1F1F1F` text)
or dark (`#131314`, `#8E918F`, `#E3E3E3`) colours by the app's theme, pill shape, 12/10/12 dp padding, a
medium-weight system font at 14/20 (Roboto on Android; the guidelines name Google Sans, which the app doesn't bundle). The label doesn't
change while signing in (only Google's labels are allowed); the button dims.

### Release builds and R8

- Release builds are minified with R8 (`enableMinifyInReleaseBuilds` via `expo-build-properties`; resource
  shrinking stays off). Google sign-in's `ERR_*` codes survive renaming: the module passes each code explicitly
  (`CodedException` would otherwise derive it from the class name). `extraProguardRules` adds the Credential
  Manager rule from Android's docs (the library's own consumer rule keeps only one class).
- **Phone check still to do:** in a minified release build, cancel the account chooser (nothing shown), and
  sign in offline (the connection hint): both prove the codes reach JS.
- `android.blockedPermissions` removes the storage permissions and `SYSTEM_ALERT_WINDOW` (Expo's template), and
  `READ_MEDIA_IMAGES` (from `expo-screen-capture`; we don't use its screenshot listener). **Never block
  `DETECT_SCREEN_CAPTURE`:** on Android 14+ the module registers its screenshot callback when it is created,
  whether or not JS listens, and without that permission the app crashes at start. It is a normal
  install-time permission with no prompt.

### A local release build against the local test server

Release builds refuse plain HTTP, and the local test server is `http://localhost:3100`. `app.config.js` allows
cleartext **only** when `ALLOW_CLEARTEXT_HTTP=1` is set in the build shell, and then also turns OTA updates off
(updates are bundled for the live server). It refuses to run on EAS with it set; never put it in `eas.json`.

The release variant signs with the debug signing config (Expo's template), which `with-local-debug-keystore`
points at the private keystore from section 6. Its SHA-1 is a registered Android OAuth client, so Google sign-in
works. JDK 17 as in section 3. In Git Bash, from `mobile/`, with `.env.local` set to
`EXPO_PUBLIC_API_URL=http://localhost:3100` and the server from section 1 running:

```bash
export ALLOW_CLEARTEXT_HTTP=1          # PowerShell: $env:ALLOW_CLEARTEXT_HTTP = "1"
npx expo prebuild --clean -p android
adb reverse tcp:3100 tcp:3100
npx expo run:android --variant release --device <serial>    # builds, installs and opens it
# only the APK: cd android && ./gradlew assembleRelease     -> android/app/build/outputs/apk/release/app-release.apk
```

Keep `ALLOW_CLEARTEXT_HTTP` set for the whole build (the embedded update manifest is made during the Gradle
build). Afterwards run `npx expo prebuild --clean -p android` in a clean shell, so the cleartext flag doesn't
stay in `android/`. No `SENTRY_AUTH_TOKEN` is needed; the upload is skipped.

### Recents and screenshots (app lock)

With the app lock on (`pref.appLock`) and someone signed in (or start-up still reading the tokens), the app
keeps its content out of Recents. On Android that is `FLAG_SECURE` (`expo-screen-capture`), which **also blocks
screenshots and screen recording** of the app for app-lock users (accepted: they chose privacy). On iOS the
app-switcher snapshot is blurred and screenshots stay allowed. It turns on at start and when the switch is
turned on, and off when the lock is turned off or on sign-out. Without the app lock, screenshots work as before.
