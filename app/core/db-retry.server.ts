/** SQLite allows one writer. Retry briefly when it reports busy/locked. */
export async function withBusyRetry<T>(fn: () => Promise<T>, tries = 8): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (i >= tries - 1 || !isBusy(err)) throw err;
      await new Promise((r) => setTimeout(r, 25 * 2 ** i + Math.random() * 25));
    }
  }
}

export function isBusy(err: unknown): boolean {
  const msg = String((err as Error)?.message ?? err);
  const code = (err as { code?: string })?.code;
  return (
    code === "P1008" || // operation timed out (lock wait)
    code === "P2034" || // transaction conflict
    /SQLITE_BUSY|database is locked|database is busy|Socket timeout/i.test(msg)
  );
}
