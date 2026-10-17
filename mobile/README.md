# SplitKaro AI — native app

Android and iOS app built with Expo SDK 58 (expo-router, TypeScript, React Compiler).
It talks to the Next.js API in `../expense-ai` using bearer tokens.

The work is planned phase by phase in [`../docs/native-app/PHASES.md`](../docs/native-app/PHASES.md).
Endpoint shapes are in [`../docs/native-app/API_CONTRACT.md`](../docs/native-app/API_CONTRACT.md).
Read `AGENTS.md` before touching any Expo API: SDK 58 changed many of them.

Current state (Phase 1): dev login, a home screen showing `GET /api/me`, and sign-out,
with the full token lifecycle. Google sign-in arrives in Phase 2. The app targets Android
and iOS only; the web client is the PWA in `expense-ai`.

## 1. Run a local API server

Never point the app at production. Dev login only works against a local database, and
the app must only ever talk to the local test server.

Follow "Local test database" in `PHASES.md`. It starts a throwaway Postgres on port
55432, the in-memory Redis stand-in (`scripts/dev-redis.mjs`) and `next dev` on port 3100,
with `ALLOW_DEV_LOGIN=1`.

**Why plain HTTP.** A phone can't trust the self-signed certificate from
`next dev --experimental-https`, so the server for the app runs over plain HTTP:
`next dev -H 0.0.0.0 -p 3100`. Expo Go and debug builds allow cleartext HTTP; release
builds don't. We don't use a public tunnel (ngrok and similar), because it would put dev
login, which signs anyone in as any user, on the internet.

## 2. Configure the app

```bash
cp .env.example .env.local      # gitignored
```

Set `EXPO_PUBLIC_API_URL` in `.env.local`:

| Where the app runs | Value |
|---|---|
| Android emulator | `http://10.0.2.2:3100` (the emulator's alias for your PC) |
| Phone on the same Wi-Fi | `http://<your PC's LAN IP>:3100`. Allow Node through Windows Firewall on private networks. |

`EXPO_PUBLIC_*` values are baked in when the bundle is built. After changing one, reload
the app fully. If the value is missing or isn't an http(s) URL, the login screen says so.

## 3. Start the app

```bash
npm install
npx expo start            # then press "a" for Android
```

The CLI installs Expo Go for SDK 58 on an emulator automatically. The Play Store version
may still be SDK 57; if so, use the emulator, or a development build
(`npx expo run:android`, needed from Phase 2 anyway).

**Testing offline on an emulator.** Load the bundle over the adb tunnel so that
airplane mode cuts only the API, not Metro:

```bash
adb reverse tcp:8081 tcp:8081
adb shell "am start -a android.intent.action.VIEW -d 'exp://localhost:8081' host.exp.exponent"
adb shell cmd connectivity airplane-mode enable    # disable to go back online
```

## 4. Checks

```bash
npm run typecheck                     # regenerates typed routes, then tsc --noEmit
CI=1 npx expo lint --max-warnings 0
npx expo-doctor
```

`npm run typecheck` runs `expo customize tsconfig.json` first, because `expo-env.d.ts`
and `.expo/types` are generated and gitignored. Plain `tsc` fails on a fresh clone.

## 5. How auth works

| Piece | File |
|---|---|
| API client: bearer header, errors, token refresh, sign-in/out | `src/api/client.ts` |
| Token storage (one SecureStore key, JSON) | `src/auth/token-storage.ts` |
| Auth state (`loading` / `signedOut` / `signedIn`) | `src/auth/auth-context.tsx` |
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
- Sign-out clears local state first, so it works offline, then calls `/logout`.
- Every sign-in and sign-out bumps a generation counter. A refresh or retry from an older
  generation can never write tokens back or run as the next user.
- A cold start trusts stored tokens without checking the device clock. A dead session is
  caught by the first refresh.

## 6. Dev diagnostics

Dev builds (`__DEV__`) show a diagnostics card on the home screen:

- **Expire access token (local):** the next request refreshes first.
- **Corrupt access token (local):** the next request gets a 401, refreshes, and retries.
- **Fire 3 parallel /api/me:** reports the results and how many refresh calls the burst made.
  It should always be 1 after either of the buttons above.

The token changes are in memory only. Release builds hide the card and the dev-login form.
