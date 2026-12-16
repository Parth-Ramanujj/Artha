import * as path from 'path';
import { ChildProcess, fork, type ForkOptions } from 'child_process';
import { parsers, ParserName } from './scraper-parsers';

const PARSE_TIMEOUT_MS = 20_000;
const IDLE_MS = 60_000;
const MEMORY_MB = 384;

/**
 * Parses pages and documents in one child process, one at a time. Their content is untrusted: whatever makes a
 * parser slow or eat memory ends with that child, never with the API process. Not a worker thread: a thread that
 * runs out of memory can abort the whole process with it.
 * shortcut: one page at a time, so a slow page delays other scrapes by up to the limit; add workers if that shows.
 */
export class PageParser {
  private child: ChildProcess | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private idle: NodeJS.Timeout | null = null;

  constructor(
    private readonly entry = path.join(__dirname, 'scraper-parse.worker.js'),
    private readonly execArgv: string[] = [],
    private readonly env = process.env,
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
    const child = this.child;
    if (!child) return;
    this.child = null;
    await new Promise(resolve => child.once('exit', resolve).kill('SIGKILL'));
  }

  private start(): ChildProcess {
    const options: ForkOptions = {
      execArgv: [...this.execArgv, `--max-old-space-size=${MEMORY_MB}`],
      env: this.env,
      serialization: 'advanced',
    };
    const child = fork(this.entry, options);
    // Stays for the child's whole life, so one that dies between two pages is replaced too.
    const gone = () => {
      if (this.child === child) this.child = null;
    };
    child.on('exit', gone).on('error', gone);
    return child;
  }

  private call(name: ParserName, args: unknown[]): Promise<unknown> {
    if (this.idle) clearTimeout(this.idle);
    const child = (this.child ??= this.start());
    return new Promise<unknown>((resolve, reject) => {
      const done = (finish: () => void, broken: boolean) => {
        clearTimeout(timer);
        child.off('message', onMessage).off('exit', onGone).off('error', onGone);
        if (broken) {
          if (this.child === child) this.child = null;
          child.kill('SIGKILL');
        } else {
          this.idle = setTimeout(() => void this.close(), IDLE_MS);
          this.idle.unref();
          child.unref();
          child.channel?.unref();
        }
        finish();
      };
      const onMessage = (m: { ok: boolean; result?: unknown; error?: string }) =>
        done(() => (m.ok ? resolve(m.result) : reject(new Error(m.error))), false);
      const onGone = () => done(() => reject(new Error('This page could not be read')), true);
      const timer = setTimeout(
        () => done(() => reject(new Error('This page took too long to read')), true),
        this.timeoutMs,
      );
      child.ref();
      child.channel?.ref();
      child.on('message', onMessage).on('exit', onGone).on('error', onGone);
      try {
        child.send({ name, args });
      } catch (err) {
        done(() => reject(err as Error), false); // arguments that cannot cross the process boundary
      }
    });
  }
}

/** The one parse worker of this process. */
export const pageParser = new PageParser();
