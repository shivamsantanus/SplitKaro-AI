import { NextResponse } from "next/server";
import { getAuthSession } from "@/lib/session";
import prisma from "@/lib/prisma";
import { errorResponse, invalidBody, readJsonObject } from "@/lib/http";
import { findUserByEmailWithSelect, MAX_USER_NAME_LENGTH, refreshProfileForOthers } from "@/lib/users";
import { isRateLimited } from "@/lib/rate-limit";
import { AccountUnsettledError, deleteAccount } from "@/lib/account-deletion-service";

const UPI_REGEX = /^[\w.-]+@[\w.-]+$/
const MAX_UPI_LENGTH = 100;
const INVALID_UPI = "Invalid UPI ID format (e.g. name@bank)";
const DELETE_ATTEMPTS_PER_10_MIN = 10;

export async function GET() {
  try {
    const session = await getAuthSession();
    if (!session?.user?.email) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    const user = await findUserByEmailWithSelect(session.user.email, {
      id: true, name: true, email: true, upiId: true, createdAt: true,
    });

    if (!user) {
      return NextResponse.json({ message: "User not found" }, { status: 404 });
    }

    return NextResponse.json(user);
  } catch (error) {
    return errorResponse("Profile fetch error", error);
  }
}

export async function PUT(req: Request) {
  try {
    const session = await getAuthSession();
    if (!session?.user?.email) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    const body = await readJsonObject(req);
    if (!body) return invalidBody();
    const { name, upiId } = body;

    if (name === undefined && upiId === undefined) {
      return NextResponse.json({ message: "Nothing to update" }, { status: 400 });
    }

    const data: { name?: string; upiId?: string | null } = {};

    if (name !== undefined) {
      if (typeof name !== "string" || !name.trim()) {
        return NextResponse.json({ message: "Name cannot be empty" }, { status: 400 });
      }
      if (name.trim().length > MAX_USER_NAME_LENGTH) {
        return NextResponse.json({ message: "Name is too long" }, { status: 400 });
      }
      data.name = name.trim();
    }

    if (upiId !== undefined) {
      // null, "" and whitespace all clear the UPI ID; messages never echo the value (PII).
      if (upiId !== null && typeof upiId !== "string") {
        return NextResponse.json({ message: INVALID_UPI }, { status: 400 });
      }
      const trimmedUpi = upiId?.trim() ?? "";
      if (trimmedUpi && (trimmedUpi.length > MAX_UPI_LENGTH || !UPI_REGEX.test(trimmedUpi))) {
        return NextResponse.json({ message: INVALID_UPI }, { status: 400 });
      }
      data.upiId = trimmedUpi || null;
    }

    const currentUser = await findUserByEmailWithSelect(session.user.email, { id: true, email: true, name: true, upiId: true });
    if (!currentUser) {
      return NextResponse.json({ message: "User not found" }, { status: 404 });
    }

    // Matching the address read above makes an account deletion committed in between a miss, so the
    // anonymised row never gets the name or UPI ID back; the re-read sits under the update's row lock.
    const updated = await prisma.$transaction(async (tx) => {
      const { count } = await tx.user.updateMany({ where: { id: currentUser.id, email: currentUser.email }, data });
      if (count === 0) return null;
      return tx.user.findUnique({
        where: { id: currentUser.id },
        select: { id: true, name: true, email: true, upiId: true, createdAt: true },
      });
    });
    if (!updated) {
      return NextResponse.json({ message: "User not found" }, { status: 404 });
    }

    const nameChanged = updated.name !== currentUser.name;
    // Repeated saves of the same values must not fan out cache deletes and events.
    if (nameChanged || updated.upiId !== currentUser.upiId) {
      await refreshProfileForOthers(updated.id, nameChanged);
    }

    return NextResponse.json(updated);
  } catch (error) {
    return errorResponse("Profile update error", error);
  }
}

export async function DELETE(req: Request) {
  try {
    const session = await getAuthSession();
    if (!session?.user?.email) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    // Only an explicit {"confirm": true} deletes: an empty, malformed or truthy-but-not-true body never does.
    const body = await readJsonObject(req);
    if (!body || body.confirm !== true) {
      return NextResponse.json({ message: 'Confirm the deletion with {"confirm": true}' }, { status: 400 });
    }

    const user = await findUserByEmailWithSelect(session.user.email, { id: true });
    if (!user) {
      return NextResponse.json({ message: "User not found" }, { status: 404 });
    }

    // Each refused attempt reads every ledger the user is in, so repeats are bounded.
    if (await isRateLimited(`account-delete:${user.id}`, DELETE_ATTEMPTS_PER_10_MIN, 600)) {
      return NextResponse.json({ message: "Too many attempts, try again in a few minutes" }, { status: 429 });
    }

    await deleteAccount(user.id);
    return NextResponse.json({ message: "Account deleted" });
  } catch (error) {
    if (error instanceof AccountUnsettledError) {
      return NextResponse.json(
        {
          message: error.message,
          code: error.code,
          groups: error.groups,
          hasIndividualBalances: error.hasIndividualBalances,
        },
        { status: 409 }
      );
    }
    return errorResponse("Account deletion error", error);
  }
}
