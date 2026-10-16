import prisma from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma";

export function normalizeEmail(email: string) {
  return email.trim().toLowerCase();
}

export async function findUserByEmail(email: string) {
  const normalizedEmail = normalizeEmail(email);

  // Excludes placeholders so an OAuth sign-in can never attach to a guest row.
  return prisma.user.findFirst({
    where: {
      isPlaceholder: false,
      email: {
        equals: normalizedEmail,
        mode: "insensitive",
      },
    },
  });
}

export async function upsertSignedInUser(email: string, name: string) {
  const normalizedEmail = normalizeEmail(email);
  const existingUser = await findUserByEmail(normalizedEmail);

  return existingUser
    ? prisma.user.update({
        where: { id: existingUser.id },
        data: { email: normalizedEmail, name },
      })
    : prisma.user.create({ data: { email: normalizedEmail, name } });
}

export async function findUserByEmailWithSelect<T extends Prisma.UserSelect>(email: string, select: T) {
  const normalizedEmail = normalizeEmail(email);

  return prisma.user.findFirst({
    where: {
      email: {
        equals: normalizedEmail,
        mode: "insensitive",
      },
    },
    select,
  });
}
