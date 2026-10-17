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

const rawGoogleWebClientId = process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID?.trim() ?? '';

// The backend's WEB OAuth client (its GOOGLE_CLIENT_ID), not an Android or iOS one: it
// becomes the ID token's audience, which the server checks. Empty when unset or malformed.
export const GOOGLE_WEB_CLIENT_ID = /^[\w-]+\.apps\.googleusercontent\.com$/.test(rawGoogleWebClientId)
  ? rawGoogleWebClientId
  : '';
