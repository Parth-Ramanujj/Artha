import { useCallback, useEffect, useRef, useState } from 'react';
import { useMt } from '../../i18n/marketing';
import { errText } from './socialLogic';

/**
 * Loads once and on demand. `data` stays null until a load worked, so "nothing here" is only said when it is true;
 * a failed reload keeps the last good data. `fetcher` must be stable (useCallback).
 */
export function useLoad<T>(fetcher: () => Promise<T>, failed: string) {
  const mt = useMt();
  const [data, setData] = useState<T | null>(null);
  // Only the reason: the sentence is made at display, so a language change never reloads over unsaved typing.
  const [reason, setReason] = useState<string | null>(null);
  const latest = useRef(0);
  const reload = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const got = await fetcher();
      if (mine !== latest.current) return;
      setData(got);
      setReason(null);
    } catch (err) {
      if (mine === latest.current) setReason(errText(err, ''));
    }
  }, [fetcher]);
  useEffect(() => {
    void reload();
  }, [reload]);
  const error = reason === null ? null : `${failed}: ${reason || mt('no answer from the server')}`;
  return { data, setData, error, reload };
}
