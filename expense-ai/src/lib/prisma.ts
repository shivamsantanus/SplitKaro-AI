import { PrismaClient } from "@/generated/prisma";

const prismaClientSingleton = () => {
  // The default format renders query arguments (user-entered text, emails) into error
  // messages; minimal keeps them out of anything that gets logged or echoed.
  return new PrismaClient({ errorFormat: "minimal" });
};

declare global {
  var prisma: undefined | ReturnType<typeof prismaClientSingleton>;
}

const prisma = globalThis.prisma ?? prismaClientSingleton();

export default prisma;

if (process.env.NODE_ENV !== "production") globalThis.prisma = prisma;
