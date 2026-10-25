import AsyncStorage from '@react-native-async-storage/async-storage';
import { router } from 'expo-router';
import { useEffect } from 'react';

import { subscribeToSession } from '@/api/client';

const KEY = 'upi.pending';
// Like the web's pending payment: a return after this long is probably not about this payment.
const MAX_AGE_MS = 10 * 60_000;

// The Settle screen's params, so it can be reopened as it was. Never the UPI ID: it's payment data.
export type PendingUpi = {
  groupId: string;
  payerId: string;
  receiverId: string;
  payerName: string;
  receiverName: string;
  amount: string;
  cap?: string;
  formerName?: string;
};

// Saved just before a UPI app opens: the phone may kill the app while the user pays (MIUI often does).
export function savePendingUpi(pending: PendingUpi) {
  AsyncStorage.setItem(KEY, JSON.stringify({ ...pending, savedAt: Date.now() })).catch(() => {});
}

// Recorded, or the Settle screen was closed: the user has decided.
export function clearPendingUpi() {
  AsyncStorage.removeItem(KEY).catch(() => {});
}

// Another account must never be asked about this payment.
subscribeToSession(clearPendingUpi);

async function readPendingUpi(): Promise<PendingUpi | null> {
  try {
    const stored = await AsyncStorage.getItem(KEY);
    if (!stored) return null;
    const { savedAt, ...pending } = JSON.parse(stored) as PendingUpi & { savedAt?: unknown };
    const fresh = typeof savedAt === 'number' && Date.now() - savedAt < MAX_AGE_MS && Date.now() >= savedAt;
    const complete = [pending.groupId, pending.payerId, pending.receiverId, pending.amount].every((v) => typeof v === 'string' && v);
    if (fresh && complete) return pending;
  } catch {
    // Unreadable or corrupt: drop it below.
  }
  clearPendingUpi();
  return null;
}

// Mounted in the signed-in layout: after the app was killed during a UPI payment, reopen Settle to record it.
// A Settle screen that survived handles the return itself, and this layout doesn't remount then.
export function useResumePendingUpi() {
  useEffect(() => {
    let cancelled = false;
    void readPendingUpi().then((pending) => {
      if (!cancelled && pending) router.push({ pathname: '/settle', params: { ...pending, returned: '1' } });
    });
    return () => {
      cancelled = true;
    };
  }, []);
}
