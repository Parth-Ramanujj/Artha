import { useQuery } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import { LoadError } from '../../LoadError';
import { useMt } from '../../../i18n/marketing';
import { query, useHub } from '../hub';
import { serverText } from '../texts/serverText';
import { LISTINGS, listingsApi } from './api';
import { MappingEditor } from './MappingEditor';

/** How the catalog becomes the file of one marketplace: its categories and its columns. */
export function MappingView({ platformId }: { platformId: string }) {
  const mt = useMt();
  const { open, platformName } = useHub();
  const { data, error, refetch } = useQuery({
    queryKey: [...LISTINGS, 'mapping', platformId],
    queryFn: () => listingsApi.mapping(platformId),
    gcTime: 0, // the form is filled in once, so never from an old answer
  });
  return (
    <>
      <div className="sh-row">
        <button
          type="button"
          className="btn btn-secondary sh-small"
          onClick={() => open(`listings${query({ platform: platformId })}`)}
        >
          <ArrowLeft size={14} aria-hidden="true" /> {mt('Back to the products')}
        </button>
        <h2>{mt('{{name}}: categories and columns', { name: platformName(platformId) })}</h2>
      </div>
      {data ? (
        <MappingEditor platformId={platformId} mapping={data} />
      ) : error ? (
        <LoadError
          message={mt('Could not load the listings: {{reason}}', { reason: serverText(mt, error.message) })}
          onRetry={() => void refetch()}
        />
      ) : (
        <p role="status">{mt('Loading…')}</p>
      )}
    </>
  );
}
