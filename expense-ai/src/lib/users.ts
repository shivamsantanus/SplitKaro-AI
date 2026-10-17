import prisma from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma";

export function normalizeEmail(email: string) {
  return email.trim().toLowerCase();
}

// Prisma compiles an insensitive `equals` to ILIKE without escaping, so `_` and `%` in
// an address matched other users (a_rav@x.com found aarav@x.com). The escaped pattern
// keeps case-insensitive matching for legacy mixed-case rows; the exact branch still
// matches the normal lowercase rows if a future Prisma escapes wildcards itself.
export function emailMatches(email: string): Prisma.UserWhereInput {
  const normalizedEmail = normalizeEmail(email);

  return {
    OR: [
      { email: normalizedEmail },
      { email: { equals: normalizedEmail.replace(/[\\%_]/g, "\\$&"), mode: "insensitive" } },
    ],
  };
}

export async function findUserByEmail(email: string) {
  const normalizedEmail = normalizeEmail(email);
  // Excludes placeholders so an OAuth sign-in can never attach to a guest row. The exact
  // lowercase row is looked up first: some addresses also have a legacy mixed-case row, and
  // picking that one would make upsertSignedInUser's email rewrite hit the unique index.
  return (
    (await prisma.user.findFirst({ where: { isPlaceholder: false, email: normalizedEmail } })) ??
    prisma.user.findFirst({ where: { isPlaceholder: false, ...emailMatches(normalizedEmail) } })
  );
}

export async function upsertSignedInUser(email: string, name: string) {
  const normalizedEmail = normalizeEmail(email);
  const existingUser = await findUserByEmail(normalizedEmail);

  if (existingUser) {
    return prisma.user.update({
      where: { id: existingUser.id },
      data: { email: normalizedEmail, name },
    });
  }

  try {
    return await prisma.user.create({ data: { email: normalizedEmail, name } });
  } catch (error) {
    // Two first sign-ins for one email (a double tap, a retried request, web and app at
    // once) race on the unique email; the loser signs in to the winner's row.
    const created = await findUserByEmail(normalizedEmail);
    if (created) return created;
    throw error;
  }
}

export async function findUserByEmailWithSelect<T extends Prisma.UserSelect>(email: string, select: T) {
  return prisma.user.findFirst({
    where: emailMatches(email),
    select,
  });
}
