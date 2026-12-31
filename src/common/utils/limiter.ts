import { ServiceUnavailableException } from '@nestjs/common';

/** Runs at most `max` jobs at a time; up to `queue` more wait, and the rest are told to try again. */
export function limiter(max: number, queue: number) {
  let running = 0;
  const waiting: Array<() => void> = [];
  return async <T>(job: () => Promise<T>): Promise<T> => {
    if (running >= max) {
      if (waiting.length >= queue) throw new ServiceUnavailableException('The server is busy. Try again in a minute.');
      await new Promise<void>(resolve => waiting.push(resolve)); // the finished job hands its place over
    } else running++;
    try {
      return await job();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  };
}
