import { useCallback, useEffect, useState } from 'react';
import { useMt } from '../../i18n/marketing';
import type { Mt } from '../../i18n/plainMt';
import { metaAdsApi } from '../../services/api';
import type { AdInCampaign } from '../../types/metaAds';
import { LoadError } from '../LoadError';

/** Meta's states of an ad. One that is not listed here shows as Meta sends it. */
const adStatus = (status: string, mt: Mt) =>
  ({
    ACTIVE: mt('active'),
    PAUSED: mt('paused'),
    CAMPAIGN_PAUSED: mt('campaign paused'),
    ADSET_PAUSED: mt('adset paused'),
    PENDING_REVIEW: mt('pending review'),
    PREAPPROVED: mt('preapproved'),
    PENDING_BILLING_INFO: mt('pending billing info'),
    IN_PROCESS: mt('in process'),
    WITH_ISSUES: mt('with issues'),
    DISAPPROVED: mt('Rejected by Meta'),
    ARCHIVED: mt('archived'),
    DELETED: mt('deleted'),
  })[status] ?? status.replace(/_/g, ' ').toLowerCase();

/** The ads inside one campaign with Meta's review result, so a rejected ad shows why. */
export function AdReviewList({ campaignId }: { campaignId: string }) {
  const mt = useMt();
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

  if (error) return <LoadError message={mt('Could not load the ads. {{reason}}', { reason: error })} onRetry={load} />;
  if (!ads) return <p className="sa-help">{mt('Loading ads…')}</p>;
  if (!ads.length) return <p className="sa-help">{mt('This campaign has no ads.')}</p>;
  return (
    <ul className="sa-list">
      {ads.map(a => (
        <li key={a.id}>
          <b>{a.name}</b> · {adStatus(a.effectiveStatus, mt)}
          {a.rejectionReasons.length > 0 && (
            <span className="sa-warn">
              {' '}
              {mt('Reason: {{reasons}}. Fix the text or image in a new ad, or appeal in Ads Manager.', {
                reasons: a.rejectionReasons.join('; '),
              })}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}
