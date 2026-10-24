import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useSyncExternalStore } from 'react';

// The Personal tab's "Include group expenses" switch: on by default and kept on this device (Q21), like the web's
// localStorage flag. One shared value, so the Personal tab and the transactions list always agree.
const KEY = 'pref.includeGroup';

let value = true;
let loaded = false;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

async function load() {
  if (loaded) return;
  loaded = true;
  try {
    const stored = await AsyncStorage.getItem(KEY);
    if (stored === '0' || stored === '1') {
      value = stored === '1';
      emit();
    }
  } catch {
    // Unreadable storage keeps the default.
  }
}

function setIncludeGroup(next: boolean) {
  value = next;
  loaded = true;
  emit();
  AsyncStorage.setItem(KEY, next ? '1' : '0').catch(() => {});
}

export function useIncludeGroup() {
  useEffect(() => {
    void load();
  }, []);
  return [useSyncExternalStore(subscribe, () => value), setIncludeGroup] as const;
}
