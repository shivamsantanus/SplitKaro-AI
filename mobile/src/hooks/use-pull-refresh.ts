import { useState } from 'react';

import { useOnline } from '@/hooks/use-online';

// Pull to refresh for lists that own their RefreshControl. Offline, a refetch pauses and the
// spinner would never stop, so the pull is ignored (the same rule as <Screen onRefresh>).
export function usePullRefresh(refresh: () => Promise<unknown>) {
  const online = useOnline();
  const [refreshing, setRefreshing] = useState(false);

  const onRefresh = async () => {
    if (!online) return;
    setRefreshing(true);
    try {
      await refresh();
    } finally {
      setRefreshing(false);
    }
  };

  return { refreshing: refreshing && online, onRefresh };
}
