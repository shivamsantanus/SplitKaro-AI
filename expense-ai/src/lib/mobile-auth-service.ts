import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createRemoteJWKSet, errors as joseErrors, jwtVerify, type JWTVerifyGetKey } from "jose";
import { decode, encode } from "next-auth/jwt";
import type { Session } from "next-auth";
import prisma from "@/lib/prisma";
import { isDevCredentialsEnabled } from "@/lib/auth";
import { ensureRedis } from "@/lib/redis";
import { RequestError } from "@/lib/http";
import { lockUsersForWrite, normalizeEmail, upsertSignedInUser } from "@/lib/users";

const ACCESS_TOKEN_MAX_AGE = 15 * 60;
const REFRESH_TOKEN_MAX_AGE = 30 * 24 * 60 * 60;
// Sliding refreshes can never keep a session alive past this.
const SESSION_ABSOLUTE_MAX_AGE = 180 * 24 * 60 * 60;
// How long a just-rotated token is still honoured: covers parallel refreshes
// and a retry after a lost response on a flaky mobile connection.
const ROTATION_GRACE_MS = 5 * 60 * 1000;
// Upper bound on rotations a session can have (180 days of 15-minute refreshes),
// so proving an old token's ancestry is bounded work.
const MAX_ANCESTRY_STEPS = 20_000;
const MAX_DEVICE_NAME_LENGTH = 100;
const REFRESH_TOKEN_PATTERN = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([A-Za-z0-9_-]{43})$/;

// A distinct salt derives a different key from NEXTAUTH_SECRET, so a web
// session cookie is never accepted as a bearer token and vice versa.
const ACCESS_TOKEN_SALT = "splitkaro.mobile-access-token";

const GOOGLE_ISSUERS = ["https://accounts.google.com", "accounts.google.com"];
// Long enough for the account chooser to add an account with a password and 2FA.
const GOOGLE_NONCE_TTL_SECONDS = 10 * 60;
// Fails closed, so the bound must still fit a cold TLS connect to the cloud Redis.
const GOOGLE_NONCE_REDIS_TIMEOUT_MS = 2000;
// A nonce is random(16) || expiry(u32 BE seconds) || tag(16): 36 bytes, 48 base64url chars.
const GOOGLE_NONCE_BODY_BYTES = 20;
const GOOGLE_NONCE_TAG_BYTES = 16;
const GOOGLE_NONCE_PATTERN = /^[A-Za-z0-9_-]{48}$/;
const GOOGLE_NONCE_KEY_LABEL = "mobile-google-nonce-v1";
const GOOGLE_SIGN_IN_UNAVAILABLE = "Google sign-in is temporarily unavailable";
const INVALID_GOOGLE_TOKEN = "Invalid Google sign-in token";
const GOOGLE_SIGN_IN_EXPIRED = "Sign-in expired, please try again";
const googleJwks = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));

// Only these come from the token's own header; any other key-fetch failure
// means Google is unreachable, which is a 503 rather than a bad token.
const getGoogleKey: JWTVerifyGetKey = async (header, token) => {
  try {
    return await googleJwks(header, token);
  } catch (error) {
    if (
      error instanceof joseErrors.JOSENotSupported ||
      error instanceof joseErrors.JWKSNoMatchingKey ||
      error instanceof joseErrors.JWKSMultipleMatchingKeys
    ) {
      throw error;
    }
    throw new MobileAuthError(GOOGLE_SIGN_IN_UNAVAILABLE, 503);
  }
};

export type MobilePlatform = "ios" | "android";

export type MobileAuthProvider = "google" | "dev";

export type MobileAuthUser = { id: string; email: string; name: string | null };

export type MobileDeviceInfo = { platform: MobilePlatform | null; deviceName: string | null };

export class MobileAuthError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

const sessionExpired = () => new MobileAuthError("Session expired, please sign in again", 401);

function getSecret() {
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret) throw new Error("NEXTAUTH_SECRET is not configured");
  return secret;
}

function hashRefreshToken(refreshToken: string) {
  return createHash("sha256").update(refreshToken).digest("hex");
}

function sameHash(a: string, b: string | null) {
  return b !== null && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

function parseRefreshToken(refreshToken: string) {
  const match = REFRESH_TOKEN_PATTERN.exec(refreshToken);
  return match ? { sessionId: match[1], secret: match[2] } : null;
}

// Deterministic per session, so a retried or parallel refresh with the same
// token gets the same successor instead of forking the session. Keyed by a
// per-session random key, not NEXTAUTH_SECRET, so a leaked app secret plus an
// old token cannot be walked forward to the current one.
function successorRefreshToken(sessionId: string, rotationKey: string, refreshToken: string) {
  const secret = createHmac("sha256", rotationKey).update(refreshToken).digest("base64url");
  return `${sessionId}.${secret}`;
}

function googleAudiences() {
  return [process.env.GOOGLE_CLIENT_ID, ...(process.env.GOOGLE_MOBILE_CLIENT_IDS ?? "").split(",")]
    .map((id) => id?.trim())
    .filter((id): id is string => Boolean(id));
}

export function parseDeviceInfo(body: Record<string, unknown>): MobileDeviceInfo {
  const platform = body.platform === "ios" || body.platform === "android" ? body.platform : null;
  const deviceName =
    typeof body.deviceName === "string" && body.deviceName.trim()
      ? body.deviceName.trim().slice(0, MAX_DEVICE_NAME_LENGTH)
      : null;
  return { platform, deviceName };
}

const googleNonceUsedKey = (nonce: string) => `google-nonce-used:${nonce}`;

function googleNonceTag(body: Buffer) {
  const key = createHmac("sha256", getSecret()).update(GOOGLE_NONCE_KEY_LABEL).digest();
  return createHmac("sha256", key).update(body).digest().subarray(0, GOOGLE_NONCE_TAG_BYTES);
}

async function withNonceRedis<T>(operation: (redis: Awaited<ReturnType<typeof ensureRedis>>) => Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new MobileAuthError(GOOGLE_SIGN_IN_UNAVAILABLE, 503)), GOOGLE_NONCE_REDIS_TIMEOUT_MS);
  });

  try {
    // Fail closed: any Redis failure, a missing REDIS_URL or a hung reconnect is a 503,
    // because skipping the nonce check would reopen token replay.
    const run = (async () => operation(await ensureRedis()))().catch(() => {
      throw new MobileAuthError(GOOGLE_SIGN_IN_UNAVAILABLE, 503);
    });
    return await Promise.race([run, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

// Stateless: anonymous callers can't create Redis keys. Only a used nonce is
// recorded, and only after a token carrying it passed Google's signature check.
export function issueGoogleNonce() {
  const expiresAtSeconds = Math.floor(Date.now() / 1000) + GOOGLE_NONCE_TTL_SECONDS;
  const body = Buffer.alloc(GOOGLE_NONCE_BODY_BYTES);
  randomBytes(GOOGLE_NONCE_BODY_BYTES - 4).copy(body);
  body.writeUInt32BE(expiresAtSeconds, GOOGLE_NONCE_BODY_BYTES - 4);
  return {
    nonce: Buffer.concat([body, googleNonceTag(body)]).toString("base64url"),
    expiresAt: new Date(expiresAtSeconds * 1000).toISOString(),
  };
}

async function consumeGoogleNonce(nonce: unknown) {
  // Checked before Redis so arbitrary claim values never become key names. 48 chars decode
  // to exactly 36 bytes with no spare bits, so a nonce has one spelling and the used
  // marker can't be dodged by re-encoding it.
  if (typeof nonce !== "string" || !GOOGLE_NONCE_PATTERN.test(nonce)) {
    throw new MobileAuthError(INVALID_GOOGLE_TOKEN, 401);
  }
  const raw = Buffer.from(nonce, "base64url");
  const body = raw.subarray(0, GOOGLE_NONCE_BODY_BYTES);
  if (!timingSafeEqual(raw.subarray(GOOGLE_NONCE_BODY_BYTES), googleNonceTag(body))) {
    throw new MobileAuthError(INVALID_GOOGLE_TOKEN, 401);
  }
  const remainingSeconds = body.readUInt32BE(GOOGLE_NONCE_BODY_BYTES - 4) - Math.floor(Date.now() / 1000);
  if (remainingSeconds <= 0) throw new MobileAuthError(GOOGLE_SIGN_IN_EXPIRED, 401);
  // SET NX is atomic: of several requests carrying one nonce, exactly one gets OK. The
  // marker outlives the nonce by a second, so it can't lapse while the nonce is still valid.
  const marked = await withNonceRedis((redis) =>
    redis.set(googleNonceUsedKey(nonce), "1", {
      expiration: { type: "EX", value: remainingSeconds + 1 },
      condition: "NX",
    }),
  );
  if (marked !== "OK") throw new MobileAuthError(GOOGLE_SIGN_IN_EXPIRED, 401);
}

export async function verifyGoogleIdToken(idToken: string) {
  const audience = googleAudiences();
  if (audience.length === 0) throw new Error("GOOGLE_CLIENT_ID is not configured");

  let payload;
  try {
    ({ payload } = await jwtVerify(idToken, getGoogleKey, { issuer: GOOGLE_ISSUERS, audience }));
  } catch (error) {
    if (error instanceof joseErrors.JOSEError) {
      throw new MobileAuthError(INVALID_GOOGLE_TOKEN, 401);
    }
    throw error;
  }

  if (typeof payload.email !== "string" || payload.email_verified !== true) {
    throw new MobileAuthError("Google account email is not verified", 401);
  }

  // Consumed only after the signature and email checks, so a forged token can't burn a
  // real nonce, and before any user or session write, so a replay changes nothing.
  await consumeGoogleNonce(payload.nonce);

  return upsertSignedInUser(normalizeEmail(payload.email), payload.name);
}

// sid ties the access token to its MobileSession row (constant across rotations), so a
// long-lived consumer such as the SSE stream can notice the session being revoked.
async function issueTokens(
  user: MobileAuthUser,
  provider: string,
  sessionId: string,
  refreshToken: string,
  refreshTokenExpiresAt: Date,
) {
  const accessToken = await encode({
    secret: getSecret(),
    salt: ACCESS_TOKEN_SALT,
    maxAge: ACCESS_TOKEN_MAX_AGE,
    token: { sub: user.id, id: user.id, email: user.email, name: user.name, provider, sid: sessionId },
  });

  return {
    accessToken,
    accessTokenExpiresAt: new Date(Date.now() + ACCESS_TOKEN_MAX_AGE * 1000).toISOString(),
    refreshToken,
    refreshTokenExpiresAt: refreshTokenExpiresAt.toISOString(),
    user: { id: user.id, email: user.email, name: user.name },
  };
}

export async function createMobileSession(
  user: MobileAuthUser,
  device: MobileDeviceInfo,
  provider: MobileAuthProvider,
) {
  const sessionId = randomUUID();
  const refreshToken = `${sessionId}.${randomBytes(32).toString("base64url")}`;
  const now = new Date();
  const expiresAt = new Date(now.getTime() + REFRESH_TOKEN_MAX_AGE * 1000);

  await prisma.$transaction(async (tx) => {
    // A sign-in that resolved the account just before its deletion committed must not open a session on the anonymised row.
    if ((await lockUsersForWrite(tx, [user.id])).length > 0) throw new RequestError("Session expired, please sign in again", 401);
    // Pruning expired rows here keeps the table bounded without a cron job.
    await tx.mobileSession.deleteMany({ where: { userId: user.id, expiresAt: { lt: now } } });
    await tx.mobileSession.create({
      data: {
        id: sessionId,
        userId: user.id,
        refreshTokenHash: hashRefreshToken(refreshToken),
        rotationKey: randomBytes(32).toString("base64url"),
        provider,
        platform: device.platform,
        deviceName: device.deviceName,
        expiresAt,
      },
    });
  });

  return issueTokens(user, provider, sessionId, refreshToken, expiresAt);
}

const sessionSelect = {
  id: true,
  refreshTokenHash: true,
  previousRefreshTokenHash: true,
  rotationKey: true,
  generation: true,
  rotatedAt: true,
  provider: true,
  expiresAt: true,
  createdAt: true,
  user: { select: { id: true, email: true, name: true } },
} as const;

type SessionRow = NonNullable<Awaited<ReturnType<typeof findSession>>>;

function findSession(sessionId: string) {
  return prisma.mobileSession.findUnique({ where: { id: sessionId }, select: sessionSelect });
}

// True only for a token this session really issued before its previous one.
// A forged "<id>.<garbage>" never walks forward to a stored hash, so knowing
// a session id alone cannot be used to revoke someone else's session.
function isOlderTokenOfSession(session: SessionRow, refreshToken: string) {
  const steps = Math.min(session.generation, MAX_ANCESTRY_STEPS);
  let token = refreshToken;
  for (let i = 0; i < steps; i++) {
    token = successorRefreshToken(session.id, session.rotationKey, token);
    const tokenHash = hashRefreshToken(token);
    if (sameHash(tokenHash, session.previousRefreshTokenHash) || sameHash(tokenHash, session.refreshTokenHash)) {
      return true;
    }
  }
  return false;
}

export async function rotateMobileSession(refreshToken: string) {
  const parsed = parseRefreshToken(refreshToken);
  if (!parsed) throw sessionExpired();

  let session = await findSession(parsed.sessionId);
  if (!session) throw sessionExpired();

  const now = new Date();
  // Dev sessions share the DB with production when .env points at it; they must never refresh there.
  if (session.expiresAt <= now || (session.provider === "dev" && !isDevCredentialsEnabled)) {
    await prisma.mobileSession.deleteMany({ where: { id: session.id } });
    throw sessionExpired();
  }

  const presentedHash = hashRefreshToken(refreshToken);
  const nextRefreshToken = successorRefreshToken(session.id, session.rotationKey, refreshToken);
  const nextRefreshTokenHash = hashRefreshToken(nextRefreshToken);

  if (sameHash(presentedHash, session.refreshTokenHash)) {
    const expiresAt = new Date(
      Math.min(
        now.getTime() + REFRESH_TOKEN_MAX_AGE * 1000,
        session.createdAt.getTime() + SESSION_ABSOLUTE_MAX_AGE * 1000,
      ),
    );
    const { count } = await prisma.mobileSession.updateMany({
      where: { id: session.id, refreshTokenHash: presentedHash },
      data: {
        refreshTokenHash: nextRefreshTokenHash,
        previousRefreshTokenHash: presentedHash,
        generation: { increment: 1 },
        rotatedAt: now,
        expiresAt,
        lastUsedAt: now,
      },
    });

    if (count === 1) return issueTokens(session.user, session.provider, session.id, nextRefreshToken, expiresAt);

    // A parallel refresh with the same token won the update; re-read and take the grace path below.
    session = await findSession(parsed.sessionId);
    if (!session) throw sessionExpired();
  }

  const isPreviousToken = sameHash(presentedHash, session.previousRefreshTokenHash);
  const withinGrace =
    session.rotatedAt !== null && now.getTime() - session.rotatedAt.getTime() <= ROTATION_GRACE_MS;

  if (isPreviousToken && withinGrace && sameHash(nextRefreshTokenHash, session.refreshTokenHash)) {
    return issueTokens(session.user, session.provider, session.id, nextRefreshToken, session.expiresAt);
  }

  // A genuine older token replayed means two parties hold this session (e.g. a
  // stolen token), so end it for both. Anything else is not from this session.
  if (isPreviousToken || isOlderTokenOfSession(session, refreshToken)) {
    await prisma.mobileSession.deleteMany({ where: { id: session.id } });
  }
  throw sessionExpired();
}

// Any token this session ever issued signs it out, so a client whose last
// refresh response was lost can still log out.
export async function revokeMobileSession(refreshToken: string) {
  const parsed = parseRefreshToken(refreshToken);
  if (!parsed) return;

  const session = await findSession(parsed.sessionId);
  if (!session) return;

  const presentedHash = hashRefreshToken(refreshToken);
  if (
    sameHash(presentedHash, session.refreshTokenHash) ||
    sameHash(presentedHash, session.previousRefreshTokenHash) ||
    isOlderTokenOfSession(session, refreshToken)
  ) {
    await prisma.mobileSession.deleteMany({ where: { id: session.id } });
  }
}

export async function revokeAllMobileSessions(userId: string) {
  const { count } = await prisma.mobileSession.deleteMany({ where: { userId } });
  return count;
}

export type BearerAuth = {
  session: Session;
  expiresAtMs: number;
  // Null for tokens minted before the sid claim existed; those can only be checked for expiry.
  mobileSessionId: string | null;
};

export async function verifyBearerToken(accessToken: string): Promise<BearerAuth | null> {
  if (!accessToken) return null;

  try {
    const token = await decode({ token: accessToken, secret: getSecret(), salt: ACCESS_TOKEN_SALT });
    const userId = token?.sub ?? token?.id;
    if (!token || !userId || typeof token.email !== "string" || typeof token.exp !== "number") {
      return null;
    }
    if (token.provider === "dev" && !isDevCredentialsEnabled) return null;

    return {
      session: {
        user: { id: userId, email: token.email, name: token.name ?? null },
        expires: new Date(token.exp * 1000).toISOString(),
      },
      expiresAtMs: token.exp * 1000,
      mobileSessionId: typeof token.sid === "string" && token.sid ? token.sid : null,
    };
  } catch {
    return null;
  }
}

// REST only (the stream re-checks on its own). A deleted account keeps its anonymised row under a
// new email, so a still-unexpired token for it must stop resolving: it gets 401, never data.
export async function getBearerSession(accessToken: string): Promise<Session | null> {
  const session = (await verifyBearerToken(accessToken))?.session ?? null;
  if (!session?.user?.email) return session;
  const row = await prisma.user.findUnique({ where: { id: session.user.id }, select: { email: true } });
  return row && normalizeEmail(row.email) === normalizeEmail(session.user.email) ? session : null;
}

// An expired row that has not been pruned yet counts as revoked.
export async function isMobileSessionActive(sessionId: string, userId: string): Promise<boolean> {
  const row = await prisma.mobileSession.findFirst({
    where: { id: sessionId, userId, expiresAt: { gt: new Date() } },
    select: { id: true },
  });
  return row !== null;
}
