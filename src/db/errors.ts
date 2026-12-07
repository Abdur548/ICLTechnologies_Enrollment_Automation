/**
 * True when `e` (or an error it wraps) is Postgres's unique-violation error (23505),
 * optionally for one named constraint or index. Drizzle wraps driver errors in `cause`.
 */
export function isUniqueViolation(e: unknown, constraint?: string): boolean {
  for (let err = e as { code?: unknown; constraint?: unknown; message?: unknown; cause?: unknown } | undefined; err; err = err.cause as typeof err) {
    if (err.code === "23505") {
      if (!constraint) return true;
      return err.constraint === constraint || (typeof err.message === "string" && err.message.includes(constraint));
    }
  }
  return false;
}
