import { useEffect, useState } from 'react';
import { scrapingApi } from '../../services/api';

let asked: Promise<boolean> | null = null;

/** Whether this server has a proxy set up; asked once, so proxy choices show only where they work. */
export function useHasProxy(): boolean {
  const [has, setHas] = useState(false);
  useEffect(() => {
    asked ??= scrapingApi.capabilities().then(
      c => c.proxy,
      () => false,
    );
    let live = true;
    void asked.then(v => live && setHas(v));
    return () => {
      live = false;
    };
  }, []);
  return has;
}
