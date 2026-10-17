// Inlined by Expo at bundle time, so it must be read with this exact dot notation.
const rawApiUrl = process.env.EXPO_PUBLIC_API_URL?.trim() ?? '';

function normalizeApiUrl(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    return value.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

// Empty when unset or malformed; the login screen explains how to fix it.
export const API_URL = normalizeApiUrl(rawApiUrl);
