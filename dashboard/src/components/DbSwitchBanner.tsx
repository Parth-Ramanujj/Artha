import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { infraApi } from '../services/api';

/** Admin-only: shown from 24h before the Render DB expires until the switch to Supabase is done. */
export function DbSwitchBanner() {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const { data } = useQuery({
    queryKey: ['db-switch'],
    queryFn: infraApi.dbSwitchStatus,
    refetchInterval: 5 * 60 * 1000,
    retry: false,
  });

  if (!data?.showBanner) return null;

  const auto = data.autoSwitchAt ? new Date(data.autoSwitchAt).toLocaleString() : '';
  const switchNow = async () => {
    if (!window.confirm('Copy all data to Supabase now and restart the server on it?')) return;
    setBusy(true);
    setMsg('Copying data to Supabase… do not close this page.');
    try {
      const res = await infraApi.dbSwitchNow();
      setMsg(res.message);
      setTimeout(() => window.location.reload(), 30000);
    } catch (e) {
      setMsg(`Switch failed: ${e instanceof Error ? e.message : 'unknown error'}`);
      setBusy(false);
    }
  };

  return (
    <div
      role="alert"
      style={{
        display: 'flex',
        gap: 12,
        alignItems: 'center',
        flexWrap: 'wrap',
        margin: '12px 24px 0',
        padding: '12px 16px',
        borderRadius: 10,
        border: '1px solid #f59e0b',
        background: 'rgba(245, 158, 11, 0.12)',
      }}
    >
      <div style={{ flex: 1, minWidth: 240 }}>
        <strong>Your Render database expires soon. Switch your database to Supabase.</strong>
        <div style={{ fontSize: 13, opacity: 0.85 }}>
          {msg ?? data.lastError ?? `If you do nothing, it switches automatically at ${auto}.`}
        </div>
      </div>
      <button className="btn-primary" onClick={switchNow} disabled={busy || data.switching}>
        {busy || data.switching ? 'Switching…' : 'Switch now'}
      </button>
    </div>
  );
}
