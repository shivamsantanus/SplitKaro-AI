import { NextResponse } from "next/server";
import { getAuthSession } from "@/lib/session";
import prisma from "@/lib/prisma";
import { errorResponse, invalidBody, readJsonObject } from "@/lib/http";
import { findUserByEmailWithSelect, MAX_USER_NAME_LENGTH, refreshProfileForOthers } from "@/lib/users";

const UPI_REGEX = /^[\w.-]+@[\w.-]+$/
const MAX_UPI_LENGTH = 100;
const INVALID_UPI = "Invalid UPI ID format (e.g. name@bank)";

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

    const currentUser = await findUserByEmailWithSelect(session.user.email, { id: true, name: true, upiId: true });
    if (!currentUser) {
      return NextResponse.json({ message: "User not found" }, { status: 404 });
    }

    const updated = await prisma.user.update({
      where: { id: currentUser.id },
      data,
      select: { id: true, name: true, email: true, upiId: true, createdAt: true },
    });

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
