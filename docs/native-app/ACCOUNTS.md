# SplitKaro — accounts and credentials

What exists, what the native app still needs, and in what order to set it up. Work through
it **one account at a time**: Claude guides each console step by step. You do the clicks and
type your own passwords, then the resulting IDs and fingerprints go into the repo or the
consoles and get verified before moving on. Never paste passwords, private keys, client
secrets or tokens into chat. Client IDs, project numbers and SHA-1 fingerprints are not secret.

Start a chat with: *"Read `docs/native-app/ACCOUNTS.md` and set up the remaining accounts."*

---

## 1. What we have (as of 2026-10-18)

### Native app (set up in Phase 2 / 2A)

| Account | Details | Used for |
|---|---|---|
| **Google Cloud project "Split-Karo"** | Number `701058166095`, ID `split-karo-491319`. You can open it with your Google account. The git history suggests Anurag set up Google login (`441d9db`); **check who the Owner is** (step 2.1). | Google sign-in, web and app |
| OAuth web client "Split-Karo" | `701058166095-pv52…` = `GOOGLE_CLIENT_ID` | Website login, and the audience of every app token |
| OAuth Android client "SplitKaro Android" | package `com.splitkaro.app`, SHA-1 `9D:05:27:7C:08:F4:AD:3E:89:EA:2F:EA:92:DB:53:26:6A:30:FB:23` (the private debug key on this PC, `%USERPROFILE%\.android\splitkaro-debug.keystore`) | Local `npx expo run:android` builds |
| OAuth Android client "SplitKaro Android (EAS)" | package `com.splitkaro.app`, SHA-1 `DE:0E:AA:84:21:BB:7D:28:62:29:C6:2C:96:5F:18:D9:2C:E6:2A:54` | EAS cloud builds |
| **Expo account** | User `luckythesinner`; team **`luckythesinners-team`** owns project `splitkaro-ai` (`ef9d6f71-9fcb-4d0f-a50f-2dadeeb35551`). Free plan. EAS holds the Android keystore. | EAS builds, and later EAS Submit, Update and push |
| Google Cloud project `94765799379` | Auto-created by Firebase; has an auto-created web client. **Not used by the app.** | Nothing yet; candidate for cleanup (step 2.1) |

### Web app (already live, untouched by the native work)

| Service | Env vars / notes |
|---|---|
| GitHub repo | `shivamsantanus/SplitKaro-AI` |
| Vercel | Hosts the web app; runs `npm run build:vercel` (applies migrations) |
| Supabase | Production Postgres (`DATABASE_URL`, `DIRECT_URL`, `NEXT_PUBLIC_SUPABASE_*`) |
| Redis Labs | `REDIS_URL` (probably shared with production) |
| Google AI (Gemini) | `GEMINI_API_KEY`; Grok (xAI) is queued as a fallback |
| Meta WhatsApp Business | `WHATSAPP_*` (access token, phone number ID, business account ID, webhook and app secrets) |
| Telegram bot | `TELEGRAM_BOT_TOKEN` |

---

## 2. What we still need

Ordered by **lead time**: some accounts take days to verify, so start those first even though
later phases use them.

### 2.1 Google Cloud access check (minutes, no cost) — do first

- In Split-Karo, IAM & Admin > IAM: confirm **your** Google account has the **Owner** role. If
  only Anurag is Owner, ask him to grant you Owner too. Losing access to this project would
  lock everyone out of Google sign-in, web included.
- Decide whether to delete the unused Firebase project `94765799379`. Or keep it only if we use
  it for Firebase (see 2.4); better to add Firebase to Split-Karo instead.
- Fill in Google Auth Platform > Branding (app name, support email, logo, privacy policy URL).
  Brand verification is only needed for the app name and logo to show on Google's sign-in
  sheet; it can wait for the privacy policy (Phase 11).

### 2.2 Google Play Console (USD 25 one-time; verification takes days) — start early

- https://play.google.com/console/signup. First choose **Personal or Organization**: an
  Organization needs a **D-U-N-S number** (free, can take 1–2 weeks). Identity verification
  takes 1–3 days.
- ⚠️ New **personal** developer accounts must run a **closed test with at least 12 testers for
  14 days** before they can publish to production. Line up testers early.
- Create the app with package **`com.splitkaro.app`**. It can't be changed after the first upload.
- Later (Phase 11): after the first upload, Play App Integrity shows the **app signing key
  SHA-1**. Register it as a 3rd Android OAuth client in Split-Karo. Then create a **service
  account** with Play API access, so `eas submit` can upload builds.

### 2.3 Apple Developer Program (USD 99 per year; approval 1–2 days, longer for organizations)

Needed for any iOS build, TestFlight, the App Store and **Sign in with Apple**.
- https://developer.apple.com/programs/enroll. Again **Individual or Organization**; an
  Organization needs a D-U-N-S number. The choice decides the seller name shown on the App Store.
- An Apple ID with two-factor authentication is required. Enrolling from a Mac or iPhone (the
  Apple Developer app) is usually faster.
- Afterwards, with Claude: App ID `com.splitkaro.app` (Sign in with Apple, Push), an App Store
  Connect app record, an **APNs key** (.p8, for push), and an **App Store Connect API key** for
  `eas submit`. The iOS OAuth client goes into Split-Karo.
- **Open decision first:** how to handle Sign in with Apple's hidden (private relay) emails
  (Phase 2's iOS question).

### 2.4 Firebase in the Split-Karo project (free) — needed for Android push (Phase 9)

- Expo push notifications on Android go through **FCM**, which needs a Firebase project. Add
  Firebase to the **existing Split-Karo** Google Cloud project, so everything stays in one place.
- Register the Android app `com.splitkaro.app`, create an **FCM v1 service account key**, and
  upload it to EAS (`eas credentials`). The key file is secret: never commit it, never paste it.

### 2.5 Crash reporting (free tier) — Phase 11 decision

- **Sentry** (works with Expo, generous free tier) or **Firebase Crashlytics** (which would
  reuse 2.4). Decide, then create the project and its auth token (the token becomes an EAS secret).

### 2.6 Smaller items for store listings (Phase 11)

- A **support email** and a public **privacy policy URL** (it can live on the web app), required
  by both stores and by Google's branding page.
- Expo: the free plan is fine for now. Check the build quota before release.

---

## 3. Order for the accounts session

1. 2.1 Google Cloud Owner check (quick, protects everything).
2. 2.2 Google Play Console: **start now** (verification, and the 14-day / 12-tester rule).
3. 2.3 Apple Developer: start now if iOS is planned this year; it needs the Apple-email decision.
4. 2.4 Firebase: when Phase 9 is close (it's quick).
5. 2.5 Crash reporting: decide during Phase 11 prep.

After each account, update section 1 of this file, with IDs and fingerprints only, never secrets.
