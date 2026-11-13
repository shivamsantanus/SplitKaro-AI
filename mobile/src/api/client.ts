import * as Crypto from 'expo-crypto';
import * as Device from 'expo-device';
import { Platform } from 'react-native';

import { IDEMPOTENCY_KEY_HEADER, type AuthTokens, type AuthUser } from '@/api/types';
import {
  clearStoredSession,
  readPendingRevokes,
  readStoredSession,
  writePendingRevokes,
  writeStoredSession,
  type StoredSession,
} from '@/auth/token-storage';
import { API_URL } from '@/constants/config';

const REQUEST_TIMEOUT_MS = 15_000;
const LOGOUT_TIMEOUT_MS = 5_000;
// Refresh before sending when the access token has less than this left.
const REFRESH_MARGIN_MS = 60_000;

export class ApiError extends Error {
  readonly status: number;
  // Machine-readable reason some errors carry (API_CONTRACT §1.4); branch on it before the message.
  readonly code: string | undefined;
  // The whole JSON error body, for the few errors that carry details beyond the message (ACCOUNT_UNSETTLED's groups).
  readonly body: Record<string, unknown> | undefined;

  constructor(status: number, message: string, code?: string, body?: Record<string, unknown>) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

// The request never got an HTTP response (offline, server down, or timed out).
export class NetworkError extends Error {
  readonly reason: 'timeout' | 'unreachable';

  constructor(reason: 'timeout' | 'unreachable', cause: unknown) {
    super(reason === 'timeout' ? 'Request timed out' : 'Network request failed', { cause });
    this.name = 'NetworkError';
    this.reason = reason;
  }
}

// The refresh token was rejected (or the account is gone): the user is signed out.
export class SessionEndedError extends Error {
  constructor() {
    super('Session ended');
    this.name = 'SessionEndedError';
  }
}

type Session = StoredSession;

let session: Session | null = null;
// Bumped on every sign-in and sign-out. Async work started under an older value
// must not write tokens back, or a refresh finishing after sign-out would revive it.
let generation = 0;
let inflightRefresh: { generation: number; promise: Promise<Session> } | null = null;
// SecureStore calls are serialized so a late write can never land after a clear.
let storageQueue: Promise<void> = Promise.resolve();
const listeners = new Set<(signedIn: boolean) => void>();
let refreshCallCount = 0;

function enqueueStorage(operation: () => Promise<void>) {
  const run = storageQueue.then(operation);
  storageQueue = run.catch(() => {});
  return run;
}

function notify(signedIn: boolean) {
  for (const listener of listeners) listener(signedIn);
}

export function subscribeToSession(listener: (signedIn: boolean) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function msUntilAccessExpiry(current: Session) {
  return current.accessTokenExpiresAt - (Date.now() + current.clockSkewMs);
}

type SendOptions = {
  method?: string;
  body?: unknown;
  token?: string;
  signal?: AbortSignal;
  // null: no total timeout, for the event stream, which lives as long as the caller's signal.
  timeoutMs?: number | null;
  idempotencyKey?: string;
  accept?: string;
};

async function send(
  path: string,
  {
    method = 'GET',
    body,
    token,
    signal,
    timeoutMs = REQUEST_TIMEOUT_MS,
    idempotencyKey,
    accept = 'application/json',
  }: SendOptions,
) {
  // Native fetch has no default timeout, so a black-holed server would hang forever.
  const timeout = timeoutMs === null ? null : AbortSignal.timeout(timeoutMs);
  const headers: Record<string, string> = { Accept: accept };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  if (idempotencyKey) headers[IDEMPOTENCY_KEY_HEADER] = idempotencyKey;

  try {
    return await fetch(`${API_URL}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: signal && timeout ? AbortSignal.any([signal, timeout]) : (signal ?? timeout ?? undefined),
      // Bearer only: a stray cookie session would mask bugs in the token path.
      credentials: 'omit',
    });
  } catch (error) {
    // Caller cancellation (e.g. TanStack Query) must surface as-is so it is ignored.
    if (signal?.aborted) throw error;
    // expo/fetch rejects with an unexported FetchError, so classify by state, not type.
    throw new NetworkError(timeout?.aborted ? 'timeout' : 'unreachable', error);
  }
}

async function readError(res: Response) {
  let message = '';
  let code: string | undefined;
  let details: Record<string, unknown> | undefined;
  try {
    const body: unknown = await res.json();
    if (body && typeof body === 'object' && !Array.isArray(body)) {
      details = body as Record<string, unknown>;
      const { message: m, error: e, code: c } = details;
      message = typeof m === 'string' ? m : typeof e === 'string' ? e : '';
      code = typeof c === 'string' ? c : undefined;
    }
  } catch {
    // Non-JSON error body (e.g. a proxy page): fall back to the status text below.
  }
  return new ApiError(res.status, message || `Request failed with status ${res.status}`, code, details);
}

// A 2xx that isn't JSON means EXPO_PUBLIC_API_URL points at something other than the API.
async function readJson<T>(res: Response): Promise<T> {
  try {
    return (await res.json()) as T;
  } catch {
    throw new ApiError(502, 'Unexpected response from server');
  }
}

async function readTokens(res: Response): Promise<{ tokens: AuthTokens; next: Session }> {
  const tokens = await readJson<AuthTokens>(res);
  const accessTokenExpiresAt = Date.parse(tokens?.accessTokenExpiresAt);
  const refreshTokenExpiresAt = Date.parse(tokens?.refreshTokenExpiresAt);
  if (
    typeof tokens?.accessToken !== 'string' ||
    typeof tokens.refreshToken !== 'string' ||
    !Number.isFinite(accessTokenExpiresAt) ||
    !Number.isFinite(refreshTokenExpiresAt)
  ) {
    throw new ApiError(502, 'Unexpected token response');
  }
  // The Date header has 1 s resolution, which is plenty against a 60 s margin.
  const serverNow = Date.parse(res.headers.get('date') ?? '');
  const clockSkewMs = Number.isFinite(serverNow) ? serverNow - Date.now() : 0;
  return {
    tokens,
    next: {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      accessTokenExpiresAt,
      refreshTokenExpiresAt,
      clockSkewMs,
    },
  };
}

async function endSession(expectedGeneration: number) {
  if (expectedGeneration !== generation) return;
  generation++;
  session = null;
  inflightRefresh = null;
  notify(false);
  await enqueueStorage(clearStoredSession);
}

// Single flight: every caller during a refresh shares one request, so parallel
// requests at expiry rotate the refresh token exactly once.
function refreshSession(): Promise<Session> {
  if (inflightRefresh && inflightRefresh.generation === generation) return inflightRefresh.promise;

  const current = session;
  if (!current) return Promise.reject(new SessionEndedError());
  const startedIn = generation;

  const promise = (async () => {
    refreshCallCount++;
    // Any failure other than a 401 (network error, 5xx, a proxy's 400) propagates and
    // keeps the tokens, so a later retry reuses the same refresh token (the server's
    // 5-minute grace covers a lost response).
    const res = await send('/api/mobile/auth/refresh', {
      method: 'POST',
      body: { refreshToken: current.refreshToken },
    });
    if (res.status === 401) {
      await endSession(startedIn);
      throw new SessionEndedError();
    }
    if (!res.ok) throw await readError(res);

    const { next } = await readTokens(res);
    if (generation !== startedIn) throw new SessionEndedError();
    session = next;
    // A failed write only costs a sign-in after the next cold start; the in-memory
    // session stays valid, so it is not worth failing every waiting request over.
    await enqueueStorage(async () => {
      if (generation === startedIn) await writeStoredSession(next);
    }).catch(() => {});
    return next;
  })();

  const clear = () => {
    if (inflightRefresh?.promise === promise) inflightRefresh = null;
  };
  promise.then(clear, clear);
  inflightRefresh = { generation: startedIn, promise };
  return promise;
}

async function sessionForRequest(): Promise<Session> {
  const current = session;
  if (!current) throw new SessionEndedError();
  if (msUntilAccessExpiry(current) > REFRESH_MARGIN_MS) return current;

  try {
    return await refreshSession();
  } catch (error) {
    // A transient refresh failure shouldn't block a request whose token still works.
    if (!(error instanceof SessionEndedError) && session === current && msUntilAccessExpiry(current) > 0) {
      return current;
    }
    throw error;
  }
}

export type RequestOptions = {
  method?: string;
  body?: unknown;
  signal?: AbortSignal;
  // GET /api/me answers 404 "User not found" when the account was deleted. Other
  // routes use the same text for unrelated lookups, so this is opt-in per call.
  signOutIfUserMissing?: boolean;
  // Create POSTs only (API_CONTRACT §1.10): one key per logical submission, reused with the same
  // body on every retry, so a retry after a lost response can't save a second copy.
  idempotencyKey?: string;
};

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method, body, signal, signOutIfUserMissing, idempotencyKey } = options;
  const startedIn = generation;

  let current = await sessionForRequest();
  // Requests never cross a sign-out or sign-in: they would run as whoever is signed in now.
  if (generation !== startedIn) throw new SessionEndedError();
  let res = await send(path, { method, body, signal, idempotencyKey, token: current.accessToken });

  if (res.status === 401) {
    // Retry once: with the token another caller already refreshed, or after our own refresh.
    const latest = session;
    if (generation !== startedIn || !latest) throw new SessionEndedError();
    current = latest.accessToken !== current.accessToken ? latest : await refreshSession();
    if (generation !== startedIn) throw new SessionEndedError();
    res = await send(path, { method, body, signal, idempotencyKey, token: current.accessToken });
  }

  if (!res.ok) {
    const error = await readError(res);
    if (signOutIfUserMissing && res.status === 404 && error.message === 'User not found') {
      await endSession(startedIn);
      throw new SessionEndedError();
    }
    throw error;
  }

  if (res.status === 204) return undefined as T;
  return readJson<T>(res);
}

// GET /api/events (API_CONTRACT §3.1): the same token rules as apiRequest, but no total timeout,
// so the caller's signal and watchdogs bound it. The caller owns (and must cancel) the body.
export async function openEventStream(
  signal: AbortSignal,
): Promise<{ response: Response; accessExpiresInMs: number }> {
  const startedIn = generation;
  const open = (token: string) =>
    send('/api/events', { token, signal, timeoutMs: null, accept: 'text/event-stream' });

  let current = await sessionForRequest();
  if (generation !== startedIn) throw new SessionEndedError();
  let res = await open(current.accessToken);

  if (res.status === 401) {
    await res.body?.cancel().catch(() => {});
    const latest = session;
    if (generation !== startedIn || !latest) throw new SessionEndedError();
    current = latest.accessToken !== current.accessToken ? latest : await refreshSession();
    if (generation !== startedIn) throw new SessionEndedError();
    res = await open(current.accessToken);
  }

  if (!res.ok) {
    const error = await readError(res);
    // The stream answers 404 "User not found" only when the account itself is gone.
    if (res.status === 404 && error.message === 'User not found') {
      await endSession(startedIn);
      throw new SessionEndedError();
    }
    throw error;
  }
  if (generation !== startedIn) {
    await res.body?.cancel().catch(() => {});
    throw new SessionEndedError();
  }
  return { response: res, accessExpiresInMs: msUntilAccessExpiry(current) };
}

// A fresh key for one logical create; keep it until that submission succeeds or is abandoned.
export function newIdempotencyKey() {
  return Crypto.randomUUID();
}

export async function restoreSession() {
  const stored = await readStoredSession();
  // Optimistic: the refresh token's expiry is not checked against the device clock,
  // which may be wrong. A dead session is caught by the first refresh's 401.
  session = stored;
  return stored !== null;
}

export async function signInWithDevLogin(email: string, password: string): Promise<AuthUser> {
  const res = await send('/api/mobile/auth/dev', {
    method: 'POST',
    body: { email, password, platform: Platform.OS, deviceName: Device.modelName ?? undefined },
  });
  return completeSignIn(res);
}

// Single use and valid for 10 minutes: fetched right before each account chooser, never stored.
export async function fetchGoogleSignInNonce(): Promise<string> {
  const res = await send('/api/mobile/auth/google/nonce', { method: 'POST' });
  if (!res.ok) throw await readError(res);
  const body = await readJson<{ nonce?: unknown } | null>(res);
  if (typeof body?.nonce !== 'string' || !body.nonce) throw new ApiError(502, 'Unexpected response from server');
  return body.nonce;
}

// The ID token is exchanged once, straight away, and never stored or retried: the server
// consumes its nonce, so a second attempt with the same token is always rejected.
export async function signInWithGoogleIdToken(idToken: string): Promise<AuthUser> {
  const res = await send('/api/mobile/auth/google', {
    method: 'POST',
    body: { idToken, platform: Platform.OS, deviceName: Device.modelName ?? undefined },
  });
  return completeSignIn(res);
}

async function completeSignIn(res: Response): Promise<AuthUser> {
  if (!res.ok) throw await readError(res);
  const { tokens, next } = await readTokens(res);

  generation++;
  const signedInAs = generation;
  inflightRefresh = null;
  try {
    await enqueueStorage(async () => {
      if (generation === signedInAs) await writeStoredSession(next);
    });
  } catch (error) {
    // Without persisted tokens the user would be silently signed out on the next
    // launch, so fail loudly and revoke the server session we just created.
    void revokeOnServer(next.refreshToken);
    throw error;
  }
  if (generation !== signedInAs) throw new SessionEndedError();

  session = next;
  notify(true);
  return tokens.user;
}

// True once the server has answered for the token (any non-5xx: revoked, or already unknown to it).
async function revokeOnServer(refreshToken: string) {
  try {
    const res = await send('/api/mobile/auth/logout', {
      method: 'POST',
      body: { refreshToken },
      timeoutMs: LOGOUT_TIMEOUT_MS,
    });
    await res.body?.cancel();
    return res.status < 500;
  } catch {
    return false;
  }
}

let pendingRevokeRun: Promise<void> | null = null;

// Retries logouts that failed offline: until the server revokes them, that session keeps the
// phone's push token, so a signed-out phone would keep getting notifications.
export function retryPendingRevokes() {
  pendingRevokeRun ??= enqueueStorage(async () => {
    const pending = await readPendingRevokes();
    if (pending.length === 0) return;
    const left: string[] = [];
    for (const token of pending) {
      if (!(await revokeOnServer(token))) left.push(token);
    }
    // Read again: a sign-out may have queued another token meanwhile.
    const latest = await readPendingRevokes();
    await writePendingRevokes([...left, ...latest.filter((token) => !pending.includes(token))]);
  }).finally(() => {
    pendingRevokeRun = null;
  });
  return pendingRevokeRun;
}

// Clears local state first so signing out always works, even offline, then tells
// the server. Any token the session ever issued revokes it, so a refresh racing
// this call can't leave the session alive.
// serverRevoked: the server already ended every session (the account was deleted), so there is nothing to
// revoke, and queuing the token for a retry would only send it to the server again later.
export async function signOut({ serverRevoked = false }: { serverRevoked?: boolean } = {}) {
  const current = session;
  await endSession(generation);
  if (serverRevoked) return;
  if (current && !(await revokeOnServer(current.refreshToken))) {
    await enqueueStorage(async () => writePendingRevokes([...(await readPendingRevokes()), current.refreshToken]));
  }
}

// Only the dev diagnostics card calls these, and it renders under __DEV__. They touch
// in-memory state only, so they can't corrupt stored tokens even if called.
export const devSessionTools = {
  refreshCallCount: () => refreshCallCount,
  expireAccessToken() {
    if (session) session = { ...session, accessTokenExpiresAt: Date.now() + session.clockSkewMs };
  },
  corruptAccessToken() {
    if (session) session = { ...session, accessToken: `invalid.${session.accessToken.slice(8)}` };
  },
};
