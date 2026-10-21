import { NextResponse } from "next/server";

export const BODY_MAX_BYTES = 256_000;

// Thrown by services for errors whose message is safe to show the caller. Anything else
// that reaches a route's catch is internal and becomes a logged, generic 500.
export class RequestError extends Error {
  constructor(
    message: string,
    readonly status = 400,
    readonly code?: string
  ) {
    super(message);
    this.name = "RequestError";
  }
}

async function readBoundedText(req: Request, maxBytes: number): Promise<string | null> {
  const declared = req.headers.get("content-length");
  if (declared !== null && /^\s*\d+\s*$/.test(declared) && Number(declared) > maxBytes) return null;
  if (!req.body) return "";

  // Content-Length can be absent (chunked) or wrong, so the cap is enforced on the bytes read.
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

export async function readJsonObject(
  req: Request,
  maxBytes = BODY_MAX_BYTES
): Promise<Record<string, unknown> | null> {
  try {
    const text = await readBoundedText(req, maxBytes);
    if (text === null) return null;
    const body: unknown = JSON.parse(text);
    return body !== null && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function invalidBody() {
  return NextResponse.json({ message: "Invalid request body" }, { status: 400 });
}

function errorCode(error: unknown): string | undefined {
  const fields = error as { code?: unknown; errorCode?: unknown } | null;
  return typeof fields?.code === "string"
    ? fields.code
    : typeof fields?.errorCode === "string"
      ? fields.errorCode
      : undefined;
}

// Error messages, meta, stacks and causes can carry query arguments and user-entered text
// (emails, UPI IDs), so only the error's name and code are logged.
export function logRouteError(context: string, error: unknown) {
  const name = error instanceof Error ? error.name : typeof error;
  const code = errorCode(error);
  console.error(context, code ? { name, code } : { name });
}

// Matched by name rather than instanceof so the check survives duplicated module instances
// of the generated client (dev hot reload, separate route bundles).
function prismaKnownErrorCode(error: unknown): string | undefined {
  return error instanceof Error && error.name === "PrismaClientKnownRequestError" ? errorCode(error) : undefined;
}

// P2028: interactive transaction timed out / could not start in maxWait (lock wait);
// P2024: connection pool exhausted; P2034: write conflict or deadlock. All are retryable.
const BUSY_CODES = new Set(["P2024", "P2028", "P2034"]);
// Postgres lock_timeout (55P03) and deadlock (40P01): raw queries raise them as P2010 with
// meta.code, other queries as an unknown request error that only names the code in its message.
const BUSY_PG_CODES = new Set(["55P03", "40P01"]);
const BUSY_PG_MESSAGE = /\bcode: "(55P03|40P01)"/;

function isPostgresBusy(error: unknown, prismaCode: string | undefined): boolean {
  if (!(error instanceof Error)) return false;
  if (prismaCode === "P2010") {
    const meta = (error as { meta?: { code?: unknown } | null }).meta;
    return typeof meta?.code === "string" && BUSY_PG_CODES.has(meta.code);
  }
  return error.name === "PrismaClientUnknownRequestError" && BUSY_PG_MESSAGE.test(error.message);
}

export function errorResponse(context: string, error: unknown) {
  if (error instanceof RequestError) {
    return NextResponse.json(
      error.code ? { message: error.message, code: error.code } : { message: error.message },
      { status: error.status }
    );
  }
  logRouteError(context, error);
  const prismaCode = prismaKnownErrorCode(error);
  // A row removed by a concurrent request between the check and the write.
  if (prismaCode === "P2025") {
    return NextResponse.json({ message: "Not found" }, { status: 404 });
  }
  if ((prismaCode && BUSY_CODES.has(prismaCode)) || isPostgresBusy(error, prismaCode)) {
    return NextResponse.json(
      { message: "The server is busy, please try again" },
      { status: 503, headers: { "Retry-After": "1" } }
    );
  }
  return NextResponse.json({ message: "Something went wrong" }, { status: 500 });
}
