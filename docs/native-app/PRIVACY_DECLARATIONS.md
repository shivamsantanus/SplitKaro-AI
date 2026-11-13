# SplitKaro — store privacy declarations

Answers for Google Play's **Data safety** form and Apple's **App Privacy** ("nutrition label")
questions, plus the app's permissions. Written in Phase 11 (2026-10-25) from the code, not from
memory: `mobile/app.json`, `mobile/src/{notifications,security,payments,sharing}`,
`mobile/src/hooks/use-voice-input.ts`, `mobile/src/api/client.ts`,
`expense-ai/src/lib/{push-service,mobile-auth-service,group-detail-service,rate-limit,ai-client}.ts`,
`expense-ai/src/app/api/groups/[groupId]/parse/route.ts`, `personal-insights-service.ts` and
`expense-ai/prisma/schema.prisma`, and the Phase 11 decisions (Sentry, account deletion, Recents).

The answers must agree with the public policy at https://splitkaro.tristech.in/privacy
(`expense-ai/src/app/(auth)/privacy/page.tsx`). **Change both together.**

Items marked **⚖ Judgement call** are choices someone could reasonably make differently; each one
says why this answer was picked. They are also listed in §4 for the user to confirm.

---

## 0. What leaves the phone, and where it goes

| Data | Sent by the app to | Stored? | Visible to other users? |
|---|---|---|---|
| Name, email (from Google sign-in) | our server (Vercel → Supabase) | Yes, with the account | Name and email: members of groups the user belongs to (group detail `members[].user`) and people they share individual payments with (`/api/friends`). Phase 3 removed emails from expense rows, the activity feed, user lookup and fallback labels. User-initiated (joining a group), so not "sharing". |
| Google ID token, nonce | our server (verified, not stored) | No | No |
| Expenses, splits, payments, groups, guests' names, personal income/expense entries, activity | our server | Yes | Group data: members of that group. Personal entries: nobody. |
| UPI ID (optional) | our server | Yes | Only to a member who currently owes the UPI ID's owner, and only once the owner has acted in the group (`group-detail-service.ts`). Never in pushes, logs or errors. |
| Text typed, pasted, shared into the app or spoken (as a transcript) for AI parsing | our server → **Google Gemini** | The parsed result only if the user saves it | No |
| Group members' display names (group parse only) | our server → Gemini, with opaque handles `m1`, `m2`… | No | — |
| Monthly totals by category (personal insights) | our server → Gemini | Cached up to 3 h | No |
| Mobile session: platform, phone model name (`expo-device` `modelName`), created/last used | our server | Until sign-out or expiry | No |
| Expo push token, platform, app language | our server; the token and notification text → **Expo** → **FCM** (Android) / **APNs** (iOS) | Until sign-out on that phone, or until Expo reports the token dead | No |
| Crash reports: error, stack trace, device model, OS and app version | **Sentry** | Sentry's retention period | No |
| App update checks: app/runtime version, platform, channel, a random install id (`EAS-Client-ID`) | **Expo (EAS Update)** | Expo's logs | No |
| Speech audio | **not by the app**: the phone's speech recogniser (Google on Android, Apple on iOS) | Not by SplitKaro | No |
| IP address | our server (every request) | Sign-in rate-limit counters in Redis, about 60 s; Vercel request logs | No |
| Biometrics | **nowhere**: checked by the OS (`expo-local-authentication`) | No | No |
| Sign-in tokens, preferences (`pref.*`), the pending UPI payment (never the UPI ID), the push-ask flag | stay **on the phone** (SecureStore / AsyncStorage; `allowBackup: false`) | On the device | No |
| A `upi://pay` link (receiver's UPI ID and name, amount, note) | **the user's UPI app**, on the phone, when the user taps Pay | Not by SplitKaro | No |

No ads, no analytics SDK, no advertising ID (the debug merged manifest has no `AD_ID`
permission), no location, contacts, photos, files, SMS or call-log access. Shared text arrives only
as `text/plain`, and only fills the parse screen until the user taps Parse.

---

## 1. Google Play — Data safety form

Play's definitions, which drive every answer below:
- **Collected** = transmitted off the device by the app or an SDK in it.
- **Shared** = transferred to a third party, **except** to service providers that process it on the
  developer's behalf, transfers the user initiates and reasonably expects (showing your name to a
  group you joined, opening your UPI app), legal requests, and fully anonymised data.
- **Processed ephemerally** = held only in memory to serve the request, not stored.

### 1.1 Data collection and security

| Question | Answer | Why |
|---|---|---|
| Does your app collect or share any of the required user data types? | **Yes** | Account, expense and device data (§1.2). |
| Is all of the user data collected by your app encrypted in transit? | **Yes** | The API, Expo, Sentry and Google endpoints are HTTPS only. Cleartext is allowed only in debug builds (`src/debug/AndroidManifest.xml`, for the local test server); release builds block plain HTTP (seen in Phase 9). |
| Do you provide a way for users to request that their data is deleted? | **Yes** | In-app (Me tab) and web (Me page) account deletion, plus email. |
| Account creation | **OAuth (Sign in with Google)** | Only Google sign-in in production. |
| Delete account URL | `https://splitkaro.tristech.in/privacy#delete-account` | The section explains the steps, what is deleted and what is kept. |
| Can users request that some data is deleted without deleting the account? | **Yes** | UPI ID (clear it in Me), personal entries (delete), bot links (`/unlink`), push token (sign out). |
| Independent security review (MASA) | No | Optional; not done. |
| Committed to Play Families policy | No | Not a children's app. |

### 1.2 Data types, one by one

"Shared" is **No** for every type: every recipient is a service provider working for SplitKaro
(Vercel, Supabase, Redis Labs, Google Gemini, Expo, Firebase Cloud Messaging, Apple Push, Sentry),
or the transfer is user-initiated (other group members seeing your name and expenses; your UPI app
receiving the pay link). See the Gemini caveat in §4.

| Category > type | Collected | Shared | Ephemeral | Required / optional | Purposes | Notes |
|---|---|---|---|---|---|---|
| **Personal info > Name** | Yes | No | No | Required | App functionality, Account management | From Google sign-in; editable. Guests' names typed by users are also names (of other people): same row. |
| **Personal info > Email address** | Yes | No | No | Required | App functionality, Account management | Identifies the account; used to add people to groups. |
| **Personal info > User IDs** | Yes | No | No | Required | App functionality, Account management | Our account id (a UUID), sent with every API call in the access token. |
| Personal info > Address, Phone number, Race, Political/religious beliefs, Sexual orientation, Other info | No | | | | | ⚖ The WhatsApp bot stores a phone number, and the Telegram bot a chat id, but those are collected by the **bots**, outside the app, and the app never sends them. Declared as not collected by the app; if Play's reviewer treats the account as a whole, add Phone number (optional, App functionality). |
| **Financial info > User payment info** | **Yes** | No | No | **Optional** | App functionality | ⚖ The **UPI ID**. A UPI ID is a payment address tied to a bank account, so it is declared as payment info rather than "other financial info", to be safe. Optional: only if the user adds one. Showing it to someone who owes the user money is user-initiated, not sharing. |
| Financial info > Purchase history | No | | | | | ⚖ Expenses are records of spending, but not purchases made in or through the app; they go under "Other financial info". Declaring Purchase history as well would also be acceptable. |
| Financial info > Credit score | No | | | | | |
| **Financial info > Other financial info** | Yes | No | No | Required | App functionality | Expenses, splits, balances, recorded payments, personal income and expense entries; monthly totals for AI insights (sent to Gemini as a service provider). |
| Health and fitness | No | | | | | |
| Messages (emails, SMS, other in-app messages) | No | | | | | ⚖ A bank SMS the user pastes or shares into the app is sent for parsing, but as text the user chose to submit, not by reading the SMS inbox (the app has no SMS permission). Declared under "Other user-generated content". |
| Photos and videos | No | | | | | Receipt photos were skipped (Phase 10). |
| **Audio > Voice or sound recordings** | **Yes** | No | **Yes** | **Optional** | App functionality | ⚖ **The careful one.** The app never touches the audio: `expo-speech-recognition` hands recognition to the OS speech service (Google's on Android, which may send the audio to Google's servers; Apple's on iOS), and the app receives only text. Strictly, Play's "collected" means sent off the device *by the app or its SDKs*, so "not collected" is defensible. It is declared anyway, as ephemeral and optional, because (1) the app holds `RECORD_AUDIO` and starts the recognition, (2) the user's voice does leave the phone because of a SplitKaro feature, and (3) Phase 10 recorded that Data safety "must list audio". Over-declaring an optional, ephemeral item costs little; a reviewer finding an undeclared microphone flow costs a rejection. The policy text says exactly what happens. |
| Audio > Music files, Other audio files | No | | | | | |
| Files and docs | No | | | | | Share accepts `text/plain` only. |
| Calendar, Contacts | No | | | | | Members are added by typing an email; the address book is never read. |
| **App activity > App interactions** | **Depends on Sentry** | No | No | Required | Analytics | ⚖ Declare **Yes** if the Sentry setup sends navigation or touch **breadcrumbs** with crash reports (the React Native SDK does by default); **No** if the Sentry agent turned them off. Ask the agent/lead who set up Sentry. Not linked to the user either way. |
| App activity > In-app search history | No | | | | | The friends filter runs on the phone. |
| App activity > Installed apps | No | | | | | The app *queries* for UPI apps and the speech service (package visibility), but sends nothing about them. |
| **App activity > Other user-generated content** | Yes | No | No | Required | App functionality | Expense descriptions, group names, guest names, and text typed, pasted, shared or spoken for AI parsing (sent to Gemini as a service provider). |
| App activity > Other actions | No | | | | | |
| Web browsing history | No | | | | | |
| **App info and performance > Crash logs** | Yes | No | No | Required | Analytics | Sentry. No name, email, UPI ID, tokens, user id, screenshots or replay. There is no in-app opt-out, so "required". |
| **App info and performance > Diagnostics** | Yes | No | No | Required | Analytics | ⚖ Device model, OS and app version in crash reports (and Sentry performance traces if tracing is turned on), plus the phone model name stored with each sign-in session. Declared to be safe; if Sentry tracing is off, the crash-log row alone arguably covers it. |
| App info and performance > Other app performance data | No | | | | | |
| **Device or other IDs** | Yes | No | No | **Optional** | App functionality | ⚖ The **Expo push token** (wraps the FCM token), stored with the session and the user's language; only after the user allows notifications. Also EAS Update's random install id (sent to Expo, not linked to the account). Optional because notifications can be refused and the app works without them. If Sentry assigns an installation id, it falls under this row too. |
| Location (approximate, precise) | No | | | | | The IP address is used only for sign-in rate limits, never to derive a location. |

### 1.3 What the Data safety section will show (expected summary)

- **No data shared with third parties.**
- **Data collected:** Personal info (name, email, user IDs), Financial info (user payment info, other
  financial info), Audio (voice recordings, optional), App activity (other user-generated content;
  app interactions if breadcrumbs stay on), App info and performance (crash logs, diagnostics),
  Device or other IDs.
- **Data is encrypted in transit. You can request that data be deleted.**

---

## 2. Apple — App Privacy (nutrition labels)

Apple's definitions: **collect** = transmit off the device in a way that lets the developer or its
third-party partners access it longer than needed to serve the request in real time. **Linked to
you** = tied to the user's identity (account, email, device id used with the account). **Tracking**
= linking data with other companies' data for advertising, or sharing with data brokers.

**Do you or your third-party partners use data for tracking? No.** No ads, no ad SDKs, no data
brokers, no IDFA (no App Tracking Transparency prompt needed).

### 2.1 Data linked to you

| Apple type | Collected | Purposes | Notes |
|---|---|---|---|
| Contact Info > **Name** | Yes | App Functionality | |
| Contact Info > **Email Address** | Yes | App Functionality | With Sign in with Apple, this can be a private-relay address (open decision, ACCOUNTS.md §2.3). |
| Financial Info > **Payment Info** | Yes | App Functionality | ⚖ The UPI ID, same reasoning as Play. Apple's description ("form of payment, card or bank account number") is close enough; declaring it is the safe side. |
| Financial Info > **Other Financial Info** | Yes | App Functionality | Expenses, income, balances, payments. |
| User Content > **Other User Content** | Yes | App Functionality | Descriptions, group and guest names, text submitted for AI parsing. |
| Identifiers > **User ID** | Yes | App Functionality | Our account id. |
| Identifiers > **Device ID** | Yes | App Functionality | The Expo push token (APNs token underneath), stored with the session. |

### 2.2 Data not linked to you

| Apple type | Collected | Purposes | Notes |
|---|---|---|---|
| Diagnostics > **Crash Data** | Yes | App Functionality, Analytics | Sentry, without any user identity. |
| Diagnostics > **Performance Data** | Only if Sentry tracing is on | Analytics | Ask the Sentry agent/lead. |
| Diagnostics > **Other Diagnostic Data** | Yes | Analytics | Device model, OS and app version in crash reports. |
| Usage Data > **Product Interaction** | Only if Sentry breadcrumbs are on | Analytics | Same question as Play's App interactions. |

### 2.3 Not collected on iOS

- **Audio Data: not collected.** ⚖ On iOS the recognition is Apple's own Speech framework (the
  `NSSpeechRecognitionUsageDescription` prompt tells the user Apple processes it). Apple is not a
  "third-party partner" of the app for its own OS service, and the app never receives or transmits
  the audio, so under Apple's definition it is not collected. This differs from the Play answer on
  purpose: Play's form has no notion of an OS service, Apple's definition clearly excludes it. If
  App Review asks, declare Audio Data (App Functionality, linked: no) rather than argue.
- Health, Fitness, Location, Sensitive Info, Contacts, Photos or Videos, Gameplay Content, Customer
  Support, Browsing History, Search History, Purchases (no in-app purchases), Advertising Data,
  Other Data: not collected.

### 2.4 Other iOS privacy items

- **Privacy manifest (`PrivacyInfo.xcprivacy`):** Expo generates one from the modules' own
  manifests; required-reason APIs (UserDefaults via AsyncStorage, file timestamps, system boot time)
  are declared by those modules. Check the generated file in the first iOS build, and add
  `ios.privacyManifests` in `app.json` only if App Store Connect reports a missing reason.
- **Purpose strings** (`app.json` plugins): microphone ("so you can say an expense instead of typing
  it"), speech recognition ("turn what you say into text for a new expense"), Face ID ("to unlock the
  app"). There is no camera, photos, contacts or location string, because none is used.
- `LSApplicationQueriesSchemes`: `phonepe`, `tez`, `paytmmp` (to open UPI apps). Not data collection.

---

## 3. Permissions

### 3.1 Android

Source: the **debug** merged manifest from the last local build
(`mobile/android/app/build/intermediates/merged_manifests/debug/processDebugManifest/AndroidManifest.xml`,
2026-10-25, with the manifest-merge blame file for the origin of each line). **A release build
differs** (no dev launcher, no debug manifest) and Phase 11 adds `expo-updates` and Sentry, so
**the lead must fill in the final list from the release AAB** (`bundletool dump manifest --bundle
app-release.aab` or `aapt2 dump permissions app-release.apk`) before the Data safety form is
submitted. Rows marked *debug only* should disappear in release; check.

| Permission | From | Runtime prompt? | Why the app has it |
|---|---|---|---|
| `INTERNET` | app (Expo template) | No | Everything: API, Google sign-in, push, updates, crash reports. |
| `RECORD_AUDIO` | `expo-speech-recognition` | **Yes** (dangerous) | Voice input: Speak / Voice Note. Asked the first time the user taps Speak; the mic is used only while listening. |
| `USE_BIOMETRIC` | `expo-local-authentication` | No (the OS shows its own prompt) | Optional app lock. |
| `USE_FINGERPRINT` | `expo-local-authentication` | No | Same, for Android 9 and older (deprecated API). |
| `POST_NOTIFICATIONS` | `expo-notifications` | **Yes** on Android 13+ | Push notifications; asked once per install after sign-in, then only from the Me tab. |
| `RECEIVE_BOOT_COMPLETED` | `expo-notifications` | No | Lets the notifications module restore scheduled notifications after a reboot. The app schedules none; harmless, kept by the library. |
| `VIBRATE` | Expo template / `expo-notifications` | No | Notification vibration. |
| `WAKE_LOCK` | `firebase-messaging` | No | FCM delivery (older Play services). |
| `com.google.android.c2dm.permission.RECEIVE` | `firebase-messaging` | No | Receive FCM messages. |
| `ACCESS_NETWORK_STATE`, `ACCESS_WIFI_STATE` | `expo-network` (and the dev launcher) | No | The online/offline check (`use-online.ts`) and the realtime stream's reconnect logic. |
| `com.google.android.finsky.permission.BIND_GET_INSTALL_REFERRER_SERVICE` | `expo-application` (a dependency of `expo-notifications`) | No | Install-referrer API; SplitKaro never calls it. Harmless; can be removed with `blockedPermissions` if Play asks. |
| `com.splitkaro.app.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION` | `androidx.core` | No | Internal signature permission for the app's own broadcast receivers. |
| Launcher badge permissions (`com.sec.android.provider.badge.*`, `com.htc.launcher.*`, `com.sonyericsson.home.*`, `com.sonymobile.home.*`, `com.anddoes.launcher.*`, `com.majeur.launcher.*`, `com.huawei.android.launcher.*`, `com.oppo.launcher.*`, `me.everything.badger.*`, `android.permission.READ_APP_BADGE`) | `ShortcutBadger` via `expo-notifications` | No | App-icon badge counts on OEM launchers. The app sets no badge (`shouldSetBadge: false`); harmless. |
| `SYSTEM_ALERT_WINDOW` | Expo's default template (`src/main`) and the debug manifest | Special (not granted by default) | **Not needed.** ⚖ Recommend `"blockedPermissions": ["android.permission.SYSTEM_ALERT_WINDOW", "android.permission.READ_EXTERNAL_STORAGE", "android.permission.WRITE_EXTERNAL_STORAGE"]` under `android` in `app.json` (another agent owns `app.json`; for the lead). Play asks questions about overlay permissions, and the app lock uses an RN `Modal`, not an overlay. |
| `READ_EXTERNAL_STORAGE`, `WRITE_EXTERNAL_STORAGE` (`maxSdkVersion` 32) | Expo's default template | Yes (on Android 12 and older) | **Not needed:** the app reads and writes no files. Block them as above. |
| `ACCESS_LOCAL_NETWORK` | `react-android` (debug) | — | *Debug only* (Metro). |
| `CHANGE_WIFI_MULTICAST_STATE` | `expo-dev-launcher` | — | *Debug only* (dev-server discovery). |

**Package visibility (`<queries>`), not permissions but listed in Play's review:**
- `android.intent.action.VIEW` + `BROWSABLE` + `https`: opening web links (bot linking in the system browser, the website).
- `android.speech.RecognitionService` and the package `com.google.android.googlequicksearchbox`: from `expo-speech-recognition`, to find the phone's speech recogniser (the Google app).
- No `QUERY_ALL_PACKAGES`. UPI apps aren't queried: the app calls `Linking.openURL('upi://pay?…')` and shows a message when nothing handles it.

**Intent filters that other apps can use:** `ACTION_SEND` `text/plain` (receiving shared text,
`expo-sharing`; the plugin also adds a `SEND_MULTIPLE` filter, whose payloads the app ignores except
for text), and `VIEW` for the `splitkaroai://` scheme (deep links from notifications).

### 3.2 iOS

| Item | Why |
|---|---|
| `NSMicrophoneUsageDescription` | Voice input. |
| `NSSpeechRecognitionUsageDescription` | Voice input through Apple's speech recognition. |
| `NSFaceIDUsageDescription` | App lock. |
| Push Notifications capability (`aps-environment`) | Pushes through APNs (needs the Apple account and an APNs key). |
| App Group (share extension ↔ app) | `expo-sharing`'s share extension passes text to the app; unbuilt and unchecked until there is an Apple account. |
| `LSApplicationQueriesSchemes` `phonepe`, `tez`, `paytmmp` | Opening UPI apps. |

---

## 4. Judgement calls and open checks (for the user and the lead)

1. **Audio / speech:** Play "collected, ephemeral, optional" vs Apple "not collected" (§1.2, §2.3).
2. **UPI ID as "User payment info" / "Payment Info"** rather than "Other financial info".
3. **WhatsApp phone number / Telegram chat id:** not declared, because only the bots (outside the
   app) collect them.
4. **App interactions / Product Interaction and Performance Data:** depend on the final Sentry
   configuration (breadcrumbs, tracing). Whoever set up Sentry must answer; while unsure, declare
   them (not linked, Analytics).
5. **Sentry project settings:** turn on *Settings > Security & Privacy > Prevent Storing of IP
   Addresses* and keep *Data Scrubber* on, so the "no identity" statement holds on the server side
   too. Note Sentry's data region (US or EU) in the policy if asked.
6. **Gemini API tier (important):** on the **free** tier, Google's Gemini API terms allow Google to
   use submitted prompts to improve its products (with human review). Then Google is not purely a
   service provider for that text, and Play's "shared" answer for user-generated content and
   financial info would arguably be **Yes**. Check whether the `GEMINI_API_KEY` project has billing
   enabled (paid tier: prompts are not used for training). If it stays free, either declare those
   two types as shared with Google (purpose: App functionality) or move to the paid tier. The privacy
   page says Google's Gemini API terms apply, without promising either way.
7. **Diagnostics** declared on top of crash logs, to be safe.
8. **`SYSTEM_ALERT_WINDOW` and the storage permissions** should be blocked in `app.json`
   (`android.blockedPermissions`) before the first store build.
9. **The release manifest** must be dumped from the actual release AAB and compared with §3.1.
10. **EAS Update's install id** and any Sentry installation id are declared under Device or other
    IDs (not linked to the account).
