import { parsers, ParserName } from './scraper-parsers';

/** Runs one parser call per message, in a process of its own (see PageParser). */
process.on('message', ({ name, args }: { name: ParserName; args: unknown[] }) => {
  void (async () => {
    try {
      const result = await (parsers[name] as (...a: unknown[]) => unknown)(...args);
      process.send?.({ ok: true, result });
    } catch (err) {
      process.send?.({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  })();
});
