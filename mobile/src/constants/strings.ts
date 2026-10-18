// English copy for the Phase 1 shell, kept in one place so Phase 5 can move it
// into the shared locale files without hunting through screens.
export const strings = {
  appName: 'SplitKaro AI',
  login: {
    title: 'Welcome to SplitKaro AI',
    google: 'Continue with Google',
    googleSigningIn: 'Signing in…',
    iosComingSoon: 'Sign-in on iPhone is coming soon.',
    devSubtitle: 'Dev login (local test server only)',
    email: 'Email',
    password: 'Password',
    submit: 'Sign in',
    submitting: 'Signing in…',
    server: (url: string) => `Server: ${url}`,
    missingApiUrl:
      'EXPO_PUBLIC_API_URL is not set or is not a valid http(s) URL. Add it to mobile/.env.local (see mobile/README.md) and reload the app.',
    // Shown in dev builds only; a release build always has the module and the client ID.
    googleNeedsDevBuild: 'Google sign-in needs a development build (npx expo run:android), not Expo Go.',
    missingGoogleClientId:
      'EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID is not set or is not a web client ID. Add it to mobile/.env.local (see mobile/README.md) and reload the app.',
  },
  home: {
    signedInAs: 'Signed in as',
    name: 'Name',
    nameNotSet: '—',
    email: 'Email',
    upiId: 'UPI ID',
    upiNotSet: 'Not set',
    memberSince: 'Member since',
    signOut: 'Sign out',
    signingOut: 'Signing out…',
    retry: 'Try again',
    offlineNoData: "You're offline. Your profile will load when you reconnect.",
    offlineStale: "You're offline. Showing the last loaded profile.",
    refreshFailed: "Couldn't refresh your profile.",
  },
  errors: {
    invalidCredentials: 'Invalid email or password.',
    devLoginDisabled:
      'Dev login is turned off on this server. Start it with ALLOW_DEV_LOGIN=1 and a local DATABASE_URL.',
    tooManyAttempts: 'Too many attempts. Wait a minute and try again.',
    unreachable: (url: string) => `Can't reach the server at ${url}. Check that it's running and that you're online.`,
    timeout: 'The server took too long to respond. Try again.',
    sessionEnded: 'Your session has ended. Please sign in again.',
    storage: "Couldn't save your sign-in on this device. Please try again.",
    server: 'Something went wrong on the server. Try again shortly.',
    generic: 'Something went wrong. Try again.',
    googleRejected: "Google couldn't confirm this account. Make sure its email is verified, or try another account.",
    googleUnavailable: 'Google sign-in is temporarily unavailable. Try again in a few minutes.',
    googleExpired: 'Sign-in took too long. Try again.',
    googleNetwork: "Couldn't reach Google. Check your connection and try again.",
    googlePlayServices: 'Google Play services is missing or out of date on this device. Update it and try again.',
    googleNoAccount:
      "Google sign-in isn't available on this device yet. Make sure a Google account is added and Google Play services is up to date, then try again.",
    googleFailed: "Google sign-in didn't complete. Try again.",
    googleReauthFailed: "Google couldn't sign in with this account. Check your connection and try again, or pick another account.",
    // Dev builds only: the usual cause is this build's signing SHA-1 not being registered.
    googleMisconfiguredDev:
      "Google rejected this build's configuration. Check that an Android OAuth client exists for this package and signing SHA-1, in the same project as the web client ID. Never register the public React Native debug key (SHA-1 5E:8F:16…); see mobile/README.md, \"Google sign-in\".",
    googleReauthFailedDev:
      "Google reported \"account reauth failed\". Offline, that's expected; online, it usually means this build's signing SHA-1 isn't registered (see mobile/README.md).",
  },
  dev: {
    title: 'Dev diagnostics',
    expireToken: 'Expire access token (local)',
    corruptToken: 'Corrupt access token (local)',
    parallel: 'Fire 3 parallel /api/me',
    ok: 'ok',
    refreshCount: (count: number) => `Refresh calls this run: ${count}`,
    parallelResult: (results: string[], refreshes: number) =>
      `3 parallel requests: ${results.join(', ')} · refresh calls during burst: ${refreshes}`,
  },
} as const;
