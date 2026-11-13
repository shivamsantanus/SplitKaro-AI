import * as Sentry from '@sentry/react-native';
import type { Breadcrumb, ErrorEvent } from '@sentry/react-native';
import * as Updates from 'expo-updates';

// Inlined by Expo at bundle time, so they must be read with this exact dot notation.
const rawDsn = process.env.EXPO_PUBLIC_SENTRY_DSN?.trim() ?? '';
const devOptIn = process.env.EXPO_PUBLIC_SENTRY_DEV === '1';

// A DSN is https://<public key>@<host>/<project id>. Anything else leaves reporting off rather than
// letting the SDK throw at start-up.
const DSN = /^https:\/\/[\w-]+@[\w.-]+(?::\d+)?\/\d+$/.test(rawDsn) ? rawDsn : '';

// Off without a DSN (until the Sentry account exists), and in dev builds unless asked for.
export const crashReportingEnabled = DSN !== '' && (!__DEV__ || devOptIn);

const REDACTED = '[redacted]';
// Keys whose values are never sent, whatever they look like.
const SENSITIVE_KEY = /authorization|cookie|token|secret|password|nonce|email|upi|phone|^pa$|^pn$/i;
const TEXT_RULES: [RegExp, string][] = [
  // Query strings and fragments of any URL, upi://pay?pa=… included; then of bare paths (/api/x?email=…).
  [/([a-z][\w+.-]*:\/\/[^\s?#"']*)[?#][^\s"']*/gi, '$1'],
  [/(\/[\w\-./%]*)\?[^\s"']*/g, '$1'],
  [/\bBearer\s+[^\s"',]+/gi, `Bearer ${REDACTED}`],
  // Access tokens (JWE/JWT), then our refresh tokens (<session uuid>.<43 base64url chars>).
  [/\beyJ[\w-]*(?:\.[\w-]*){1,4}/g, REDACTED],
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[\w-]{43}\b/gi, REDACTED],
  // Other long opaque strings: Google ID tokens, sign-in nonces, push tokens.
  [/[\w-]{40,}/g, REDACTED],
  // Emails and UPI IDs (name@bank) share the x@y shape.
  [/[\w.+-]+@[\w-]+(?:\.[\w-]+)*/g, REDACTED],
];

function scrubText(text: string) {
  return TEXT_RULES.reduce((out, [pattern, replacement]) => out.replace(pattern, replacement), text);
}

// Deeply nested values are dropped rather than walked forever (or sent unchecked).
function scrubValue(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return scrubText(value);
  if (value === null || typeof value !== 'object') return value;
  if (depth > 6) return REDACTED;
  if (Array.isArray(value)) return value.map((item) => scrubValue(item, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] = SENSITIVE_KEY.test(key) ? REDACTED : scrubValue(item, depth + 1);
  }
  return out;
}

function scrubRecord<T>(value: T | undefined): T | undefined {
  return value === undefined ? undefined : (scrubValue(value) as T);
}

function scrubEvent(event: ErrorEvent): ErrorEvent {
  // No user identity at all: not even an id or IP. Native crash reports keep Sentry's anonymous install id.
  delete event.user;
  delete event.server_name;
  if (event.request) event.request = { url: event.request.url ? scrubText(event.request.url) : undefined };
  if (event.message) event.message = scrubText(event.message);
  if (event.logentry) event.logentry = { message: event.logentry.message && scrubText(event.logentry.message) };
  for (const exception of event.exception?.values ?? []) {
    if (exception.value) exception.value = scrubText(exception.value);
  }
  // The fingerprint runtime version is a 40-char hash that the long-token rule would blank; it and the update
  // id/channel only identify the build, and crash reports are useless without them.
  const updates = event.contexts?.ota_updates;
  const buildTags = Object.fromEntries(
    Object.entries(event.tags ?? {}).filter(([key]) => key.startsWith('expo.updates.'))
  );
  event.extra = scrubRecord(event.extra);
  event.tags = scrubRecord(event.tags);
  event.contexts = scrubRecord(event.contexts);
  if (event.tags) Object.assign(event.tags, buildTags);
  if (event.contexts && updates) event.contexts.ota_updates = updates;
  // The phone's own name ("Asha's phone") is personal.
  if (event.contexts?.device) delete event.contexts.device.name;
  if (event.breadcrumbs) {
    event.breadcrumbs = event.breadcrumbs.map(scrubBreadcrumb).filter((crumb): crumb is Breadcrumb => crumb !== null);
  }
  return event;
}

function scrubBreadcrumb(crumb: Breadcrumb): Breadcrumb | null {
  // console.* output can hold anything the app printed.
  if (crumb.category === 'console') return null;
  // Touch breadcrumbs label a tap with the button's text or accessibility label (names, amounts): keep only
  // the component names.
  if (crumb.category === 'touch' || crumb.category?.startsWith('ui.')) {
    const path = Array.isArray(crumb.data?.path) ? (crumb.data.path as { name?: unknown }[]) : [];
    const names = path.map((item) => (typeof item?.name === 'string' ? item.name : '?'));
    return { ...crumb, message: `${crumb.category}: ${names[0] ?? '?'}`, data: { path: names.map((name) => ({ name })) } };
  }
  return { ...crumb, message: crumb.message && scrubText(crumb.message), data: scrubRecord(crumb.data) };
}

export function initCrashReporting() {
  if (!crashReportingEnabled) return;
  Sentry.init({
    dsn: DSN,
    environment: Updates.channel || (__DEV__ ? 'development' : 'local'),
    sendDefaultPii: false,
    // Errors and crashes only: no performance tracing, profiling, session replay or logs.
    tracesSampleRate: 0,
    enableAutoPerformanceTracing: false,
    tracePropagationTargets: [],
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: 0,
    enableLogs: false,
    attachScreenshot: false,
    attachViewHierarchy: false,
    enableCaptureFailedRequests: false,
    beforeSend: scrubEvent,
    beforeBreadcrumb: scrubBreadcrumb,
  });
}

// Dev diagnostics: the setup check. Returns the event id, or null when reporting is off.
export async function sendTestError() {
  if (!Sentry.getClient()) return null;
  const id = Sentry.captureException(new Error('SplitKaro test error from dev diagnostics'));
  await Sentry.flush();
  return id;
}

export const wrapRoot = Sentry.wrap;
export const wrapErrorBoundary = Sentry.wrapExpoRouterErrorBoundary;
