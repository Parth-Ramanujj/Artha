import { useQuery } from '@tanstack/react-query';
import { LoadError } from '../../LoadError';
import { useMt } from '../../../i18n/marketing';
import { query, useFilters, useHub } from '../hub';
import { keysOf } from '../labels';
import { serverText } from '../texts/serverText';
import { LISTINGS, listingsApi } from './api';
import { Matrix } from './Matrix';
import { NoProducts } from './NoProducts';
import { STATE_LABEL } from './labels';

/** Every marketplace with how many SKUs are ready, refused and so on. */
export function Summary() {
  const mt = useMt();
  const { get } = useFilters();
  const { open } = useHub();
  const { data, error, refetch } = useQuery({ queryKey: [...LISTINGS, 'summary'], queryFn: listingsApi.summary });

  if (!data)
    return error ? (
      <LoadError
        message={mt('Could not load the listings: {{reason}}', { reason: serverText(mt, error.message) })}
        onRetry={() => void refetch()}
      />
    ) : (
      <p role="status">{mt('Loading…')}</p>
    );
  if (!data.skus) return <NoProducts />;
  return (
    <>
      <p className="sh-note">
        {mt(
          "Artha makes the file; you upload it in the marketplace's own seller panel. Then bring its answer file back here.",
        )}
      </p>
      <p>{mt('Choose a marketplace. The numbers count SKUs.')}</p>
      <div className="sh-table-wrap" role="region" aria-label={mt('Listings')} tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th scope="col">{mt('Marketplace')}</th>
              {keysOf(STATE_LABEL).map(s => (
                <th key={s} scope="col" className="sh-num">
                  {mt(STATE_LABEL[s])}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.platforms.map(p => (
              <tr key={p.platformId}>
                <th scope="row">
                  <button
                    type="button"
                    className="sh-link"
                    // An alert can lead here with a state, such as the refused ones: it goes along.
                    onClick={() => open(`listings${query({ platform: p.platformId, state: get('state') })}`)}
                  >
                    {p.name}
                  </button>{' '}
                  {p.byHand && <span className="sh-chip">{mt('By hand')}</span>}
                </th>
                {keysOf(STATE_LABEL).map(s => (
                  <td key={s} className="sh-num">
                    {p[s].toLocaleString('en-IN')}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Matrix />
    </>
  );
}
