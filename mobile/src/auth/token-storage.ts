import * as SecureStore from 'expo-secure-store';

// One key holding everything, so each write is atomic (two setItemAsync calls are not).
// The user profile stays out of it: names have no length cap, and some iOS versions
// reject values over ~2 KB.
const KEY = 'splitkaro.session.v1';

export type StoredSession = {
  accessToken: string;
  refreshToken: string;
  // Server-clock epoch ms, as issued.
  accessTokenExpiresAt: number;
  refreshTokenExpiresAt: number;
  // serverNow - deviceNow when the tokens were issued; corrects a wrong device clock.
  clockSkewMs: number;
};

function isStoredSession(value: unknown): value is StoredSession {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.accessToken === 'string' &&
    v.accessToken.length > 0 &&
    typeof v.refreshToken === 'string' &&
    v.refreshToken.length > 0 &&
    Number.isFinite(v.accessTokenExpiresAt) &&
    Number.isFinite(v.refreshTokenExpiresAt) &&
    Number.isFinite(v.clockSkewMs)
  );
}

export async function readStoredSession(): Promise<StoredSession | null> {
  try {
    const raw = await SecureStore.getItemAsync(KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (isStoredSession(parsed)) return parsed;
  } catch {
    // Unreadable after a restore or a Keystore reset: the ciphertext can't be recovered.
  }
  await clearStoredSession();
  return null;
}

export async function writeStoredSession(session: StoredSession) {
  await SecureStore.setItemAsync(KEY, JSON.stringify(session));
}

export async function clearStoredSession() {
  try {
    await SecureStore.deleteItemAsync(KEY);
  } catch {
    // Nothing more to do: a failed delete leaves tokens the server will reject or revoke.
  }
}
