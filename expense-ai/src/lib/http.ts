import { NextResponse } from "next/server";

// Thrown by services for errors whose message is safe to show the caller. Anything else
// that reaches a route's catch is internal and becomes a logged, generic 500.
export class RequestError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = "RequestError";
  }
}

export async function readJsonObject(req: Request): Promise<Record<string, unknown> | null> {
  const body: unknown = await req.json().catch(() => null);
  return body !== null && typeof body === "object" && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : null;
}

export function invalidBody() {
  return NextResponse.json({ message: "Invalid request body" }, { status: 400 });
}

// Error messages, meta, stacks and causes can carry query arguments and user-entered text
// (emails, UPI IDs), so only the error's name and code are logged.
export function logRouteError(context: string, error: unknown) {
  const name = error instanceof Error ? error.name : typeof error;
  const fields = error as { code?: unknown; errorCode?: unknown } | null;
  const code =
    typeof fields?.code === "string"
      ? fields.code
      : typeof fields?.errorCode === "string"
        ? fields.errorCode
        : undefined;
  console.error(context, code ? { name, code } : { name });
}

export function errorResponse(context: string, error: unknown) {
  if (error instanceof RequestError) {
    return NextResponse.json({ message: error.message }, { status: error.status });
  }
  logRouteError(context, error);
  return NextResponse.json({ message: "Something went wrong" }, { status: 500 });
}
