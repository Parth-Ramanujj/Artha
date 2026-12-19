import { useCallback, useEffect, useState } from 'react';
import { workforceApi } from '../../services/api';
import { DEFAULT_CATALOG, applyCatalog, type WorkforceCatalog } from './agents';

/**
 * The saved price list (or the built-in defaults until one is saved), plus the agents priced from it. After `failed`
 * the prices are only the defaults: do not show them as yours and never save them.
 */
export function useCatalog() {
  const [catalog, setCatalog] = useState<WorkforceCatalog>(DEFAULT_CATALOG);
  const [loaded, setLoaded] = useState(false);

  const [failed, setFailed] = useState(false);

  const reload = useCallback(() => {
    workforceApi
      .getCatalog()
      .then(r => {
        if (r.catalog) setCatalog(r.catalog);
        setFailed(false);
      })
      .catch(() => setFailed(true))
      .finally(() => setLoaded(true));
  }, []);

  useEffect(reload, [reload]);

  return { catalog, agents: applyCatalog(catalog), loaded, failed, reload, setCatalog };
}
