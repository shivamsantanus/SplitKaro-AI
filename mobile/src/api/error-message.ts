import { ApiError, NetworkError, SessionEndedError } from '@/api/client';
import { GoogleSignInError } from '@/auth/google-sign-in';
import { API_URL } from '@/constants/config';
import { strings } from '@/constants/strings';

// Server messages are English and not meant for display; map by status instead.
export function errorMessage(error: unknown) {
  if (error instanceof NetworkError) {
    return error.reason === 'timeout' ? strings.errors.timeout : strings.errors.unreachable(API_URL);
  }
  if (error instanceof SessionEndedError) return strings.errors.sessionEnded;
  if (error instanceof ApiError) {
    if (error.status === 429) return strings.errors.tooManyAttempts;
    if (error.status >= 500) return strings.errors.server;
  }
  return strings.errors.generic;
}

export function signInErrorMessage(error: unknown) {
  if (error instanceof ApiError) {
    if (error.status === 401) return strings.errors.invalidCredentials;
    // The dev route answers 404 whenever dev login is off on the server.
    if (error.status === 404) return strings.errors.devLoginDisabled;
  }
  if (error instanceof ApiError || error instanceof NetworkError || error instanceof SessionEndedError) {
    return errorMessage(error);
  }
  // Anything else came from SecureStore while saving the new session.
  return strings.errors.storage;
}

export function googleSignInErrorMessage(error: unknown) {
  if (error instanceof GoogleSignInError) {
    const message = googleFailureMessage(error);
    // Dev builds show the native code (ERR_*), which pins down setup problems without logcat.
    return __DEV__ && error.code ? `${message} [${error.code}]` : message;
  }
  if (error instanceof ApiError) {
    // The one 401 the user can fix by trying again: the single-use nonce expired (10 minutes
    // in the chooser) or was already used. Only the message tells it apart from a rejection.
    if (error.status === 401 && error.message === 'Sign-in expired, please try again') {
      return strings.errors.googleExpired;
    }
    // 401: the server rejected the Google token (bad signature, audience, or unverified email).
    if (error.status === 401) return strings.errors.googleRejected;
    // 503: the server couldn't fetch Google's signing keys or check the nonce.
    if (error.status === 503) return strings.errors.googleUnavailable;
  }
  if (error instanceof ApiError || error instanceof NetworkError || error instanceof SessionEndedError) {
    return errorMessage(error);
  }
  return strings.errors.storage;
}

function googleFailureMessage(error: GoogleSignInError) {
  switch (error.reason) {
    case 'playServices':
      return strings.errors.googlePlayServices;
    case 'network':
      return strings.errors.googleNetwork;
    case 'noAccount':
      return strings.errors.googleNoAccount;
    // A release build can't be fixed by the user; the setup hint only helps a developer.
    case 'misconfigured':
      return __DEV__ ? strings.errors.googleMisconfiguredDev : strings.errors.googleUnavailable;
    // Play services gives the same error offline and for an unregistered signing SHA-1.
    case 'reauthFailed':
      return __DEV__ ? strings.errors.googleReauthFailedDev : strings.errors.googleReauthFailed;
    default:
      return strings.errors.googleFailed;
  }
}
