import { onlineManager } from '@tanstack/react-query';
import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';

import { GOOGLE_WEB_CLIENT_ID } from '@/constants/config';

// Our own Android Credential Manager module (modules/google-credential). The legacy Google
// Sign-In SDK behind the free React Native libraries is no longer supported by Google.
type GoogleCredentialModule = {
  signInAsync(webClientId: string, nonce: string | null): Promise<{ idToken: string }>;
  signOutAsync(): Promise<void>;
};

// Null in Expo Go and in any build made before the module was added.
const nativeModule =
  Platform.OS === 'android' ? requireOptionalNativeModule<GoogleCredentialModule>('GoogleCredential') : null;

export type GoogleSignInSupport = 'available' | 'unsupportedPlatform' | 'needsDevBuild' | 'notConfigured';

export function googleSignInSupport(): GoogleSignInSupport {
  // iOS waits for the Sign in with Apple decision (App Store rule 4.8); see docs/native-app/PHASES.md.
  if (Platform.OS !== 'android') return 'unsupportedPlatform';
  if (!nativeModule) return 'needsDevBuild';
  if (!GOOGLE_WEB_CLIENT_ID) return 'notConfigured';
  return 'available';
}

export type GoogleSignInFailure = 'playServices' | 'misconfigured' | 'reauthFailed' | 'network' | 'noAccount' | 'failed';

export class GoogleSignInError extends Error {
  readonly reason: GoogleSignInFailure;
  // The native error code (ERR_*), shown in dev builds to diagnose setup problems.
  readonly code: string;

  constructor(reason: GoogleSignInFailure, code = '', cause?: unknown) {
    super(`Google sign-in failed: ${reason}${code ? ` (${code})` : ''}`, { cause });
    this.name = 'GoogleSignInError';
    this.reason = reason;
    this.code = code;
  }
}

const REASON_BY_CODE: Record<string, GoogleSignInFailure> = {
  ERR_DEVELOPER_CONFIG: 'misconfigured',
  ERR_ACCOUNT_REAUTH_FAILED: 'reauthFailed',
  ERR_INTERRUPTED: 'network',
  ERR_NO_CREDENTIAL: 'noAccount',
  ERR_PROVIDER_MISSING: 'playServices',
  ERR_UNSUPPORTED: 'playServices',
};

// Resolves null when the user closes Google's account chooser. The server's nonce goes into
// the signed token unchanged (setNonce), which is what lets the server accept it only once.
export async function getGoogleIdToken(fetchNonce: () => Promise<string>): Promise<string | null> {
  if (!nativeModule || !GOOGLE_WEB_CLIENT_ID) throw new GoogleSignInError('failed', 'ERR_NOT_AVAILABLE');
  // Offline, Play services fails with an ambiguous "[16] Account reauth failed" after the
  // user has already picked an account, so say it up front instead.
  if (!onlineManager.isOnline()) throw new GoogleSignInError('network');

  // Outside the try, so a server or network failure keeps its own ApiError or NetworkError.
  const nonce = await fetchNonce();

  try {
    const { idToken } = await nativeModule.signInAsync(GOOGLE_WEB_CLIENT_ID, nonce);
    return idToken;
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
    if (code === 'ERR_CANCELED') return null;
    throw new GoogleSignInError(REASON_BY_CODE[code] ?? 'failed', code, error);
  }
}

// Best effort: clears Google's remembered account so the next sign-in starts fresh.
export async function forgetGoogleAccount() {
  try {
    await nativeModule?.signOutAsync();
  } catch {
    // Nothing to recover: the app's own session is already gone.
  }
}
