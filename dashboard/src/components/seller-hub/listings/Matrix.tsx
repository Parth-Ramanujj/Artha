import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { LoadError } from '../../LoadError';
import { useMt } from '../../../i18n/marketing';
import { query, useFilters, useHub } from '../hub';
import { Pager, SearchBox } from '../kit';
import { serverText } from '../texts/serverText';
import { LISTINGS, listingsApi } from './api';
import { CHIP, STATE_LABEL } from './labels';

/** Each SKU on every marketplace at once. A cell opens that SKU there, with its problems and where to fix them. */
export function Matrix() {
  const mt = useMt();
  const { get, page, set } = useFilters();
  const { open } = useHub();
  const values = { search: get('q').slice(0, 100), page };
  const { data, error, refetch } = useQuery({
    queryKey: [...LISTINGS, 'matrix', values],
    queryFn: () => listingsApi.matrix(values),
    placeholderData: keepPreviousData,
  });
  return (
    <section aria-labelledby="sh-matrix">
      <h2 id="sh-matrix">{mt('Every product on every marketplace')}</h2>
      <SearchBox value={get('q')} onSearch={q => set({ q })} label={mt('Search SKU, name or brand')} />
      {error && (
        <LoadError
          message={mt('Could not load the listings: {{reason}}', { reason: serverText(mt, error.message) })}
          onRetry={() => void refetch()}
        />
      )}
      {!data && !error && <p role="status">{mt('Loading…')}</p>}
      {data && !data.rows.length && <p role="status">{mt('Nothing found')}</p>}
      {data && data.rows.length > 0 && (
        <div className="sh-table-wrap" role="region" aria-labelledby="sh-matrix" tabIndex={0}>
          <table>
            <thead>
              <tr>
                <th scope="col">SKU</th>
                {data.platforms.map(p => (
                  <th key={p.platformId} scope="col">
                    {p.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.rows.map(row => (
                <tr key={row.skuId}>
                  <th scope="row">
                    {row.sku}
                    <br />
                    <small>{row.name}</small>
                  </th>
                  {data.platforms.map(({ platformId, name }, i) => {
                    const { state, problems } = row.cells[i];
                    const text = state === 'problems' ? mt('Problems: {{n}}', { n: problems }) : mt(STATE_LABEL[state]);
                    return (
                      <td key={platformId}>
                        <button
                          type="button"
                          className={`sh-chip ${CHIP[state]}`}
                          aria-label={`${row.sku}, ${name}: ${text}`}
                          onClick={() => open(`listings${query({ platform: platformId, q: row.sku })}`)}
                        >
                          {text}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && <Pager page={page} limit={data.pageSize} total={data.total} onPage={p => set({ page: p })} />}
    </section>
  );
}
