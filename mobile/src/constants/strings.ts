// English copy for the Phase 1 shell, kept in one place so Phase 5 can move it
// into the shared locale files without hunting through screens.
export const strings = {
  appName: 'SplitKaro AI',
  login: {
    title: 'Welcome to SplitKaro AI',
    devSubtitle: 'Dev login (local test server only)',
    email: 'Email',
    password: 'Password',
    submit: 'Sign in',
    submitting: 'Signing in…',
    comingSoon: 'Sign-in with Google is coming soon.',
    server: (url: string) => `Server: ${url}`,
    missingApiUrl:
      'EXPO_PUBLIC_API_URL is not set or is not a valid http(s) URL. Add it to mobile/.env.local (see mobile/README.md) and reload the app.',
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
