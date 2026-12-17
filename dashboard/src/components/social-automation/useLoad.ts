import { useCallback, useEffect, useRef, useState } from 'react';
import { errText } from './socialLogic';

/**
 * Loads once and on demand. `data` stays null until a load worked, so "nothing here" is only said when it is true;
 * a failed reload keeps the last good data. `fetcher` must be stable (useCallback).
 */
export function useLoad<T>(fetcher: () => Promise<T>, failed: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);
  const reload = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const got = await fetcher();
      if (mine !== latest.current) return;
      setData(got);
      setError(null);
    } catch (err) {
      if (mine === latest.current) setError(`${failed}: ${errText(err, 'no answer from the server')}`);
    }
  }, [fetcher, failed]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { data, setData, error, reload };
}
