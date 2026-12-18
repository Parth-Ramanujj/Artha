import { useCallback, useEffect, useId, useState } from 'react';
import { contactSegmentApi, type ContactSegment } from '../services/api';
import { useRole } from '../hooks/useRole';
import { useMt } from '../i18n/marketing';
import { isRouteAllowed } from '../utils/features';
import { LoadError } from './LoadError';

/** Chooses a contact segment whose people go into a campaign. Not shown to a key that may not read segments. */
export function CampaignSegmentPicker({
  value,
  onChange,
}: {
  value: ContactSegment | null;
  onChange: (segment: ContactSegment | null) => void;
}) {
  const mt = useMt();
  const id = useId();
  const { allowedFeatures } = useRole();
  const allowed = isRouteAllowed('/contact-segments', allowedFeatures);
  const [segments, setSegments] = useState<ContactSegment[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    if (!allowed) return;
    contactSegmentApi
      .list({ limit: 500 })
      .then(list => {
        setSegments(list);
        setError(null);
      })
      .catch((err: Error & { status?: number }) => {
        // 403: this key is limited to some numbers, and segments belong to the whole business.
        if (err.status !== 403) setError(err.message);
      });
  }, [allowed]);
  useEffect(load, [load]);

  if (error)
    return (
      <LoadError message={mt('Could not load the contact segments. {{reason}}', { reason: error })} onRetry={load} />
    );
  if (segments.length === 0) return null;
  return (
    <div className="form-group">
      <label className="form-label" htmlFor={id}>
        {mt('{{label}} (Optional)', { label: mt('Contact segment') })}
      </label>
      <select
        className="form-select"
        id={id}
        value={value?.id ?? ''}
        onChange={e => onChange(segments.find(s => s.id === e.target.value) ?? null)}
      >
        <option value="">{mt('-- No segment --')}</option>
        {segments.map(s => (
          <option key={s.id} value={s.id}>
            {mt('{{name}} ({{n}} contacts)', { name: s.name, n: s.contactCount })}
          </option>
        ))}
      </select>
      <span style={{ fontSize: '0.8rem', color: 'var(--color-muted, #6b7280)' }}>
        {mt('Adds everyone who is in the segment right now. People who join it later are not added.')}
      </span>
    </div>
  );
}
