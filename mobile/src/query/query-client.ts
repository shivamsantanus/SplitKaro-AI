import { focusManager, onlineManager, QueryClient } from '@tanstack/react-query';
import * as Network from 'expo-network';
import { AppState } from 'react-native';

import { ApiError, SessionEndedError } from '@/api/client';

// Same defaults as the web app (staleTime 30 s, gcTime 5 min, retry 1), except
// errors a retry can't fix: the API client already did its one refresh-and-retry.
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 5 * 60_000,
      retry: (failureCount, error) =>
        failureCount < 1 &&
        !(error instanceof SessionEndedError) &&
        !(error instanceof ApiError && error.status < 500),
    },
    mutations: { retry: false },
  },
});

// Only a definite "no network" pauses queries. expo-network reports UNKNOWN as
// disconnected, and a LAN dev server can be reachable while internet checks fail.
function isOnline(state: Network.NetworkState) {
  return state.type !== Network.NetworkStateType.NONE;
}

// React Native has no window focus/online events, so TanStack's defaults never fire.
focusManager.setEventListener((setFocused) => {
  const subscription = AppState.addEventListener('change', (state) => setFocused(state === 'active'));
  return () => subscription.remove();
});

onlineManager.setEventListener((setOnline) => {
  let received = false;
  const subscription = Network.addNetworkStateListener((state) => {
    received = true;
    setOnline(isOnline(state));
  });
  Network.getNetworkStateAsync()
    .then((state) => {
      if (!received) setOnline(isOnline(state));
    })
    .catch(() => {});
  return () => subscription.remove();
});
