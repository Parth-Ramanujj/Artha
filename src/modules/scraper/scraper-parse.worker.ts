import { parentPort } from 'worker_threads';
import { parsers, ParserName } from './scraper-parsers';

/** Runs one parser call per message, off the main thread. */
parentPort?.on('message', ({ name, args }: { name: ParserName; args: unknown[] }) => {
  void (async () => {
    try {
      const result = await (parsers[name] as (...a: unknown[]) => unknown)(...args);
      parentPort?.postMessage({ ok: true, result });
    } catch (err) {
      parentPort?.postMessage({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  })();
});
