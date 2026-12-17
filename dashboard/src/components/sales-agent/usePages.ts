import { useCallback, useEffect, useRef, useState } from 'react';
import type { SalesPage } from '../../types/salesAgent';

/** A long list loaded page by page. `fetchPage` must be stable; when it changes, the list starts again. */
export function usePages<T>(fetchPage: (page: number) => Promise<SalesPage<T>>, onError: (message: string) => void) {
  const [rows, setRows] = useState<T[] | null>(null);
  const [total, setTotal] = useState(0);
  const pages = useRef(1);
  const latest = useRef(0);

  /** Reads the pages on screen again, so an action on one row does not jump back to the top. */
  const reload = useCallback(() => {
    const mine = ++latest.current;
    Promise.all(Array.from({ length: pages.current }, (_, i) => fetchPage(i + 1)))
      .then(all => {
        // An answer to an older filter or search that came late is dropped.
        if (mine !== latest.current) return;
        setRows(all.flatMap(p => p.items));
        setTotal(all[0].total);
      })
      .catch((err: Error) => {
        if (mine === latest.current) onError(err.message);
      });
  }, [fetchPage, onError]);
  useEffect(() => {
    pages.current = 1;
    reload();
  }, [reload]);

  const more = () => {
    pages.current++;
    reload();
  };
  return { rows, total, reload, more };
}
