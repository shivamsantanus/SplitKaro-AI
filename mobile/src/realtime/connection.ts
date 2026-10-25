import { onlineManager, type QueryClient } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

import { openEventStream, SessionEndedError, subscribeToSession } from '@/api/client';
import type { MeProfile } from '@/api/types';
import { queryKeys } from '@/query/query-keys';
import {
  CONNECTED_EFFECT,
  createInvalidationBatcher,
  effectOf,
  parseUpdate,
} from '@/realtime/event-invalidation';
import { createSseParser } from '@/realtime/sse-parser';

// API_CONTRACT §3.1 "React Native client".
const CONNECT_TIMEOUT_MS = 10_000;
// The server pings every 15 s.
const IDLE_TIMEOUT_MS = 40_000;
const BACKOFF_MIN_MS = 1_000;
const BACKOFF_MAX_MS = 30_000;
// Under client.ts's 60 s refresh margin, so the reopen refreshes the token instead of reusing it.
const TOKEN_RECONNECT_MARGIN_MS = 45_000;

export type RealtimeStatus = 'closed' | 'connecting' | 'connected' | 'backoff';

let status: RealtimeStatus = 'closed';
const statusListeners = new Set<() => void>();

function setStatus(next: RealtimeStatus) {
  if (status === next) return;
  status = next;
  for (const listener of statusListeners) listener();
}

function subscribeToStatus(listener: () => void) {
  statusListeners.add(listener);
  return () => {
    statusListeners.delete(listener);
  };
}

// For the dev diagnostics card.
export function useRealtimeStatus() {
  return useSyncExternalStore(subscribeToStatus, () => status);
}

function reauthReason(data: string) {
  try {
    const body: unknown = JSON.parse(data);
    return body && typeof body === 'object' ? (body as Record<string, unknown>).reason : undefined;
  } catch {
    return undefined;
  }
}

// 'now': reconnect without waiting (fresh token); 'retry': back off; 'gone': the account no longer exists.
type Outcome = 'retry' | 'now' | 'gone' | 'stop';

// One stream at a time, open only while signed in, in the foreground and online. Returns a stop function.
export function startRealtime(queryClient: QueryClient, onAccountGone: () => void) {
  let signedIn = true;
  let appActive = AppState.currentState !== 'background';
  let online = onlineManager.isOnline();
  // The live attempt; any async step that finds a different value here was superseded and bails.
  let attempt: AbortController | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;
  let retryFloorMs = 0;
  const batcher = createInvalidationBatcher(queryClient);

  const wanted = () => signedIn && appActive && online;

  function sync() {
    if (!wanted()) {
      clearTimeout(retryTimer);
      retryTimer = undefined;
      const current = attempt;
      attempt = null;
      current?.abort();
      setStatus('closed');
      return;
    }
    if (!attempt && retryTimer === undefined) void connect();
  }

  function backoffDelay() {
    const base = Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * 2 ** Math.min(failures, 10));
    failures++;
    return Math.max(base / 2 + (Math.random() * base) / 2, retryFloorMs);
  }

  async function connect() {
    const controller = new AbortController();
    attempt = controller;
    setStatus('connecting');

    let outcome: Outcome = 'retry';
    let healthy = false;
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    let tokenTimer: ReturnType<typeof setTimeout> | undefined;
    // Covers the token refresh and response headers too, so a black-holed server can't hang us.
    const connectTimer = setTimeout(() => controller.abort(), CONNECT_TIMEOUT_MS);

    try {
      const { response, accessExpiresInMs } = await openEventStream(controller.signal);
      const tokenDeadline = Date.now() + accessExpiresInMs;
      // Aborted while the response was on its way (backgrounded, offline, superseded or timed out).
      if (attempt !== controller || controller.signal.aborted || !response.body) {
        await response.body?.cancel().catch(() => {});
        return finish(controller, outcome, healthy);
      }
      if (!response.headers.get('content-type')?.includes('text/event-stream')) {
        await response.body.cancel().catch(() => {});
        return finish(controller, outcome, healthy);
      }

      const reader = response.body.getReader();
      // Whatever ends the attempt (watchdog, token timer, stop) also ends the pending read.
      controller.signal.addEventListener('abort', () => {
        reader.cancel().catch(() => {});
      });
      const armIdle = () => {
        clearTimeout(idleTimer);
        idleTimer = setTimeout(() => controller.abort(), IDLE_TIMEOUT_MS);
      };
      armIdle();

      const parser = createSseParser({
        onRetry: (ms) => {
          retryFloorMs = ms;
        },
        onEvent: ({ event, data }) => {
          if (event === 'connected') {
            clearTimeout(connectTimer);
            healthy = true;
            failures = 0;
            setStatus('connected');
            batcher.add(CONNECTED_EFFECT);
            // Reconnect with a fresh token before the server has to end the stream with reauth: expired.
            const delay = tokenDeadline - TOKEN_RECONNECT_MARGIN_MS - Date.now();
            if (delay > 0) {
              tokenTimer = setTimeout(() => {
                outcome = 'now';
                controller.abort();
              }, delay);
            }
          } else if (event === 'update') {
            const payload = parseUpdate(data);
            const me = queryClient.getQueryData<MeProfile>(queryKeys.me);
            if (payload) batcher.add(effectOf(payload, me?.id));
          } else if (event === 'reauth') {
            // expired/revoked: the reopen refreshes the token, and a 401 from the refresh signs out in client.ts.
            outcome = reauthReason(data) === 'gone' ? 'gone' : 'now';
          }
        },
      });

      for (;;) {
        const { done, value } = await reader.read();
        if (attempt !== controller) return;
        if (done) break;
        armIdle();
        parser.push(value);
      }
    } catch (error) {
      if (attempt !== controller) return;
      if (error instanceof SessionEndedError) outcome = 'stop';
      // Anything else (network, 5xx, a 401 after the refresh-retry, a broken frame) backs off.
    } finally {
      clearTimeout(connectTimer);
      clearTimeout(idleTimer);
      clearTimeout(tokenTimer);
    }
    finish(controller, outcome, healthy);
  }

  function finish(controller: AbortController, outcome: Outcome, healthy: boolean) {
    if (attempt !== controller) return;
    attempt = null;
    controller.abort();

    // The session listener closes everything on a real sign-out; this only stops the retries.
    if (outcome === 'stop' || outcome === 'gone') {
      setStatus('closed');
      if (outcome === 'gone') onAccountGone();
      return;
    }
    if (!wanted()) {
      setStatus('closed');
      return;
    }
    // Only a stream that reached `connected` reconnects at once, so a server that keeps closing can't spin us.
    if (outcome === 'now' && healthy) {
      void connect();
      return;
    }
    setStatus('backoff');
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      sync();
    }, backoffDelay());
  }

  const appStateSubscription = AppState.addEventListener('change', (state) => {
    // iOS reports 'inactive' for the app switcher and Control Center: not worth a reconnect.
    if (state === 'active') appActive = true;
    else if (state === 'background') appActive = false;
    sync();
  });
  const unsubscribeOnline = onlineManager.subscribe((isOnline) => {
    online = isOnline;
    sync();
  });
  const unsubscribeSession = subscribeToSession((isSignedIn) => {
    signedIn = isSignedIn;
    sync();
  });

  sync();

  return () => {
    appStateSubscription.remove();
    unsubscribeOnline();
    unsubscribeSession();
    signedIn = false;
    sync();
    batcher.dispose();
  };
}
