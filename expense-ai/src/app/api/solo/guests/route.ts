import { NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { getAuthSession } from "@/lib/session";
import prisma from "@/lib/prisma";
import { findUserByEmailWithSelect, lockUsersForWrite } from "@/lib/users";
import { RequestError, errorResponse, invalidBody, logRouteError, readJsonObject } from "@/lib/http";
import { beginIdempotent } from "@/lib/idempotency";
import { LIMITS, cleanText } from "@/lib/validation";

export async function GET() {
  try {
    const session = await getAuthSession();

    if (!session?.user?.email) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    const user = await findUserByEmailWithSelect(session.user.email, { id: true });

    if (!user) {
      return NextResponse.json({ message: "User not found" }, { status: 404 });
    }

    const guests = await prisma.user.findMany({
      where: { isPlaceholder: true, placeholderOwnerId: user.id },
      select: { id: true, name: true },
      orderBy: { createdAt: "asc" },
    });

    return NextResponse.json({ guests });
  } catch (error) {
    logRouteError("List solo guests error", error);
    return NextResponse.json({ message: "Something went wrong" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const session = await getAuthSession();

    if (!session?.user?.email) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    const body = await readJsonObject(req);
    if (!body) return invalidBody();

    const name = cleanText(body.name, { field: "Name", max: LIMITS.NAME_MAX, required: true });

    const user = await findUserByEmailWithSelect(session.user.email, { id: true });

    if (!user) {
      return NextResponse.json({ message: "User not found" }, { status: 404 });
    }

    const idem = await beginIdempotent(req, user.id, body);
    if (idem.kind === "respond") return idem.response;

    let guest;
    try {
      guest = await prisma.$transaction(async (tx) => {
        // Waits out an account deletion in flight: an anonymised row must not own new guests.
        if ((await lockUsersForWrite(tx, [user.id])).length > 0) throw new RequestError("User not found", 404);
        return tx.user.create({
          data: {
            name,
            email: `placeholder+${randomUUID()}@splitkaro.local`,
            isPlaceholder: true,
            placeholderOwnerId: user.id,
          },
          select: { id: true, name: true },
        });
      });
    } catch (error) {
      if (idem.kind === "claimed") await idem.release();
      throw error;
    }

    const responseBody = { guest };
    if (idem.kind === "claimed") await idem.complete(201, responseBody);

    return NextResponse.json(responseBody, { status: 201 });
  } catch (error) {
    return errorResponse("Create solo guest error", error);
  }
}
