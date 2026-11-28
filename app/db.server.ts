import { PrismaClient } from "@prisma/client";

declare global {
  // eslint-disable-next-line no-var
  var prismaGlobal: PrismaClient;
}

function create() {
  const client = new PrismaClient();
  // Wait up to 5s for SQLite's single writer instead of failing straight away.
  client.$queryRawUnsafe("PRAGMA busy_timeout=5000;").catch(() => {});
  return client;
}

if (process.env.NODE_ENV !== "production") {
  if (!global.prismaGlobal) {
    global.prismaGlobal = create();
  }
}

const prisma = global.prismaGlobal ?? create();

export default prisma;
