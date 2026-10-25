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

// Refresh tokens whose logout never reached the server (signed out offline). Until the server revokes
// them their session, and that device's push token, stay alive, so the revoke is retried later.
const PENDING_REVOKE_KEY = 'splitkaro.pendingRevoke.v1';
const PENDING_REVOKE_MAX = 5;

export async function readPendingRevokes(): Promise<string[]> {
  try {
    const parsed: unknown = JSON.parse((await SecureStore.getItemAsync(PENDING_REVOKE_KEY)) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((token): token is string => typeof token === 'string' && token.length > 0) : [];
  } catch {
    return [];
  }
}

export async function writePendingRevokes(tokens: string[]) {
  try {
    if (tokens.length === 0) await SecureStore.deleteItemAsync(PENDING_REVOKE_KEY);
    else await SecureStore.setItemAsync(PENDING_REVOKE_KEY, JSON.stringify(tokens.slice(-PENDING_REVOKE_MAX)));
  } catch {
    // Best effort: the server session still expires on its own.
  }
}
