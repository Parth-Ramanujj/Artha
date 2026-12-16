import * as path from 'path';
import { Worker, type WorkerOptions } from 'worker_threads';
import { parsers, ParserName } from './scraper-parsers';

const PARSE_TIMEOUT_MS = 20_000;
const IDLE_MS = 60_000;
const MEMORY_MB = 384;

/**
 * Parses pages and documents on one worker thread, one at a time. Their content is untrusted: whatever makes a
 * parser slow or eat memory ends with that worker, never with the API process.
 * shortcut: one page at a time, so a slow page delays other scrapes by up to the limit; add workers if that shows.
 */
export class PageParser {
  private worker: Worker | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private idle: NodeJS.Timeout | null = null;

  constructor(
    private readonly entry = path.join(__dirname, 'scraper-parse.worker.js'),
    private readonly options: WorkerOptions = {},
    private readonly timeoutMs = PARSE_TIMEOUT_MS,
  ) {}

  run<N extends ParserName>(
    name: N,
    ...args: Parameters<(typeof parsers)[N]>
  ): Promise<Awaited<ReturnType<(typeof parsers)[N]>>> {
    const result = this.queue.then(() => this.call(name, args));
    this.queue = result.catch(() => undefined);
    return result as Promise<Awaited<ReturnType<(typeof parsers)[N]>>>;
  }

  async close(): Promise<void> {
    if (this.idle) clearTimeout(this.idle);
    const worker = this.worker;
    this.worker = null;
    await worker?.terminate();
  }

  private call(name: ParserName, args: unknown[]): Promise<unknown> {
    if (this.idle) clearTimeout(this.idle);
    const worker = (this.worker ??= new Worker(this.entry, {
      resourceLimits: { maxOldGenerationSizeMb: MEMORY_MB },
      ...this.options,
    }));
    return new Promise<unknown>((resolve, reject) => {
      const done = (finish: () => void, broken: boolean) => {
        clearTimeout(timer);
        worker.removeAllListeners();
        if (broken) {
          this.worker = null;
          worker.on('error', () => undefined);
          void worker.terminate();
        } else {
          this.idle = setTimeout(() => void this.close(), IDLE_MS);
          this.idle.unref();
          worker.unref();
        }
        finish();
      };
      const timer = setTimeout(
        () => done(() => reject(new Error('This page took too long to read')), true),
        this.timeoutMs,
      );
      worker.ref();
      worker.on('message', (m: { ok: boolean; result?: unknown; error?: string }) =>
        done(() => (m.ok ? resolve(m.result) : reject(new Error(m.error))), false),
      );
      worker.on('error', (err: Error) =>
        done(() => reject(new Error(`This page could not be read: ${err.message}`)), true),
      );
      worker.on('exit', () => done(() => reject(new Error('This page could not be read')), true));
      try {
        worker.postMessage({ name, args });
      } catch (err) {
        done(() => reject(err as Error), false); // arguments that cannot cross the thread boundary
      }
    });
  }
}

/** The one parse worker of this process. */
export const pageParser = new PageParser();
