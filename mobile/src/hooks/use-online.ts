import { onlineManager } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';

const subscribe = (onChange: () => void) => onlineManager.subscribe(onChange);
const isOnline = () => onlineManager.isOnline();

// Mirrors the connectivity TanStack Query uses to pause and resume queries.
export function useOnline() {
  return useSyncExternalStore(subscribe, isOnline);
}
