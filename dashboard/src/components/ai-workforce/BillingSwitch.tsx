import { useCallback, useEffect, useState } from 'react';
import { LoadError } from '../LoadError';
import { useToast } from '../Toast';
import { workforceApi } from '../../services/api';

/** Pricing on = partners pay wholesale from their wallet. Off = test mode: every partner hire is free. */
export function BillingSwitch() {
  const toast = useToast();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);

  const [failed, setFailed] = useState(false);
  const load = useCallback(() => {
    setFailed(false);
    workforceApi
      .getBilling()
      .then(r => setEnabled(r.enabled))
      .catch(() => setFailed(true));
  }, []);
  useEffect(load, [load]);

  if (failed) return <LoadError message="Could not load whether pricing is ON or OFF." onRetry={load} />;

  if (enabled === null) return null;

  const toggle = async () => {
    const next = !enabled;
    if (!next && !window.confirm('Switch pricing OFF? Every partner can then hire and renew agents for free until you switch it back on.')) {
      return;
    }
    setSaving(true);
    try {
      setEnabled((await workforceApi.setBilling(next)).enabled);
      toast.success(next ? 'Pricing is ON: partners pay from their wallet' : 'Pricing is OFF: hires are free (test mode)');
    } catch (err) {
      toast.error('Could not change pricing', err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={`aw-billing ${enabled ? 'on' : 'off'}`}>
      <label className="aw-switch">
        <input type="checkbox" role="switch" checked={enabled} disabled={saving} onChange={toggle} />
        <span className="aw-switch-track" aria-hidden="true" />
        <strong>Pricing {enabled ? 'ON' : 'OFF'}</strong>
      </label>
      <span className="aw-muted">
        {enabled
          ? 'Partners pay your wholesale price from their wallet for every hire and renewal.'
          : 'Test mode: partner hires and renewals are free, for at most 30 days ahead. Switch on before real partners start.'}
      </span>
    </div>
  );
}
