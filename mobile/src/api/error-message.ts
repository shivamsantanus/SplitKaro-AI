import { ApiError, NetworkError, SessionEndedError } from '@/api/client';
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
