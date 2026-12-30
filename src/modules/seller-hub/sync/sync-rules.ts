/** Pieces a marketplace may sell: what is there, less what the seller keeps back from it. */
export const channelQty = (stock: number, buffer: number): number => Math.max(0, Math.floor(stock) - buffer);

export const MAX_ATTEMPTS = 6;
const FIRST_WAIT_MS = 30_000;
const LONGEST_WAIT_MS = 60 * 60_000;

/** How long to wait after try number `attempt` failed. `jitter`, from -1 to 1, moves it by up to 20%. */
export const backoffMs = (attempt: number, jitter = 0): number =>
  Math.round(Math.min(LONGEST_WAIT_MS, FIRST_WAIT_MS * 2 ** (attempt - 1)) * (1 + 0.2 * jitter));
