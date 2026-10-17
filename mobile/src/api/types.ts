// Minimal shapes for Phase 1. Phase 5 replaces this with the verified types from
// docs/native-app/api-types.ts.

export type AuthUser = {
  id: string;
  email: string;
  name: string | null;
};

// POST /api/mobile/auth/{dev,google,refresh}
export type AuthTokens = {
  accessToken: string;
  accessTokenExpiresAt: string;
  refreshToken: string;
  refreshTokenExpiresAt: string;
  user: AuthUser;
};

// GET /api/me. upiId is PII: never log it.
export type MeProfile = {
  id: string;
  name: string | null;
  email: string;
  upiId: string | null;
  createdAt: string;
};
