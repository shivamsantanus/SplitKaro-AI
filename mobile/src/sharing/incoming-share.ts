import { router } from 'expo-router';
import { clearSharedPayloads, getSharedPayloads } from 'expo-sharing';
import { useEffect } from 'react';
import { AppState, Linking } from 'react-native';

import { isShareUrl } from '@/sharing/share-url';

// What /api/personal/parse accepts (API_CONTRACT §2.2F).
export const SHARED_TEXT_MAX = 3000;

// Takes the text shared into the app, once: the payload is cleared as it's read, so a later foreground can't
// reopen it. Files never arrive (app.json accepts text/plain only), and an empty share is ignored.
function takeSharedText() {
  let payloads;
  try {
    payloads = getSharedPayloads();
  } catch {
    return null;
  }
  if (payloads.length === 0) return null;
  clearSharedPayloads();
  const text = payloads
    .filter((payload) => payload.shareType === undefined || payload.shareType === 'text' || payload.shareType === 'url')
    .map((payload) => payload.value ?? '')
    .join('\n')
    .trim();
  return text ? Array.from(text).slice(0, SHARED_TEXT_MAX).join('') : null;
}

// Mounted in the signed-in layout only: text shared while signed out waits in the native module until sign-in.
export function useIncomingShare() {
  useEffect(() => {
    // Always a new screen: one already open may hold rows under review or a parse in flight, which a
    // replaced text would lose or mix up. Back returns to it.
    const open = () => {
      const text = takeSharedText();
      if (text) router.push({ pathname: '/personal-parse', params: { text } });
    };
    open();
    const appState = AppState.addEventListener('change', (state) => {
      if (state === 'active') open();
    });
    const links = Linking.addEventListener('url', ({ url }) => {
      if (isShareUrl(url)) open();
    });
    return () => {
      appState.remove();
      links.remove();
    };
  }, []);
}
