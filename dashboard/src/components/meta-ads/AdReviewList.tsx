import { useCallback, useEffect, useState } from 'react';
import { metaAdsApi } from '../../services/api';
import type { AdInCampaign } from '../../types/metaAds';
import { LoadError } from '../LoadError';

/** The ads inside one campaign with Meta's review result, so a rejected ad shows why. */
export function AdReviewList({ campaignId }: { campaignId: string }) {
  const [ads, setAds] = useState<AdInCampaign[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    metaAdsApi
      .ads(campaignId)
      .then(list => {
        setAds(list);
        setError(null);
      })
      .catch((err: Error) => setError(err.message));
  }, [campaignId]);
  useEffect(load, [load]);

  if (error) return <LoadError message={`Could not load the ads. ${error}`} onRetry={load} />;
  if (!ads) return <p className="sa-help">Loading ads…</p>;
  if (!ads.length) return <p className="sa-help">This campaign has no ads.</p>;
  return (
    <ul className="sa-list">
      {ads.map(a => (
        <li key={a.id}>
          <b>{a.name}</b> ·{' '}
          {a.effectiveStatus === 'DISAPPROVED'
            ? 'Rejected by Meta'
            : a.effectiveStatus.replace(/_/g, ' ').toLowerCase()}
          {a.rejectionReasons.length > 0 && (
            <span className="sa-warn">
              {' '}
              Reason: {a.rejectionReasons.join('; ')}. Fix the text or image in a new ad, or appeal in Ads Manager.
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}
