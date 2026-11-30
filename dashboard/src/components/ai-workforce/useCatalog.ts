import { useCallback, useEffect, useState } from 'react';
import { workforceApi } from '../../services/api';
import { DEFAULT_CATALOG, applyCatalog, type WorkforceCatalog } from './agents';

/** The saved price list (or the built-in defaults until one is saved), plus the agents priced from it. */
export function useCatalog() {
  const [catalog, setCatalog] = useState<WorkforceCatalog>(DEFAULT_CATALOG);
  const [loaded, setLoaded] = useState(false);

  const reload = useCallback(() => {
    workforceApi
      .getCatalog()
      .then(r => r.catalog && setCatalog(r.catalog))
      // Offline or older server: the defaults still give a working page and brochure.
      .catch(() => {})
      .finally(() => setLoaded(true));
  }, []);

  useEffect(reload, [reload]);

  return { catalog, agents: applyCatalog(catalog), loaded, setCatalog };
}
