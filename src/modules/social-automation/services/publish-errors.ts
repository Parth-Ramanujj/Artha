/** No answer, or a server error: the other side may have done it all the same. */
export class UnclearError extends Error {}

/** Refused for now (rate limit, still processing): nothing was done, so it is safe to try again. */
export class BusyError extends Error {}

/** fetch() itself failed: no connection, a dropped connection or a timeout. */
export const isUnclear = (err: unknown): boolean =>
  err instanceof UnclearError ||
  (err instanceof Error &&
    (err.name === 'TimeoutError' || err.name === 'AbortError' || /fetch failed/i.test(err.message)));
