const LOCAL_DB_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

// Prisma connects to a ?host= query parameter in preference to the URL's host, so
// both must be local. Socket paths are refused: a proxy socket can front a remote DB.
export function isLocalDatabase() {
  try {
    const url = new URL(process.env.DATABASE_URL ?? "");
    const hostParams = url.searchParams.getAll("host");
    return (
      LOCAL_DB_HOSTS.has(url.hostname) &&
      hostParams.length <= 1 &&
      hostParams.every((host) => LOCAL_DB_HOSTS.has(host))
    );
  } catch {
    return false;
  }
}
