import { useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import { useMt } from '../../i18n/marketing';
import { growthApi } from '../../services/api';
import { escapeCsvCell } from '../../utils/csv';
import type { ComplianceReport, GrowthSettings } from '../../types/growth';
import type { SaveSettings } from '../../pages/Growth';
import { LoadError } from '../LoadError';
import { useSaver } from './useSaver';

const when = (d: string | null) => (d ? new Date(d).toLocaleString() : '');

/** Estimated sender health plus the opt-in proof you would need if a number gets reported. */
export function ComplianceTab({ settings, onSave }: { settings: GrowthSettings | null; onSave: SaveSettings }) {
  const mt = useMt();
  const [days, setDays] = useState(30);
  const [report, setReport] = useState<ComplianceReport | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const { busy, run, messages } = useSaver();

  useEffect(() => {
    let stale = false;
    growthApi
      .compliance(days)
      .then(r => {
        if (stale) return;
        setReport(r);
        setLoadError(null);
      })
      .catch((err: Error) => !stale && setLoadError(err.message));
    return () => {
      stale = true;
    };
  }, [days, attempt]);

  const exportCsv = () => {
    if (!report) return;
    // The file stays in English: it is proof for WhatsApp, not a screen.
    const rows = [
      ['Contact', 'Status', 'Source', 'Opted in', 'Opted out'],
      ...report.proof.map(p => [p.waContactId, p.status, p.source ?? '', when(p.consentedAt), when(p.revokedAt)]),
    ];
    const url = URL.createObjectURL(
      new Blob([rows.map(r => r.map(escapeCsvCell).join(',')).join('\n')], { type: 'text/csv' }),
    );
    const a = document.createElement('a');
    a.href = url;
    a.download = 'opt-in-proof.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const r = report;
  const levels = {
    good: mt('Estimated health: Healthy'),
    watch: mt('Estimated health: Needs care'),
    risk: mt('Estimated health: At risk'),
  };
  return (
    <section className="sa-panel">
      {messages}
      <div className="sa-toolbar">
        <label className="sa-grow">
          {mt('Period')}{' '}
          <select
            className="input"
            value={days}
            onChange={e => {
              // Numbers of another period must not stand under this one.
              setReport(null);
              setLoadError(null);
              setDays(Number(e.target.value));
            }}
            style={{ width: 140 }}
          >
            <option value={7}>{mt('Last 7 days')}</option>
            <option value={30}>{mt('Last 30 days')}</option>
            <option value={90}>{mt('Last 90 days')}</option>
          </select>
        </label>
        {settings && (
          <label className="sa-check">
            <input
              type="checkbox"
              disabled={busy}
              checked={settings.autoStopEnabled}
              onChange={e =>
                void run(async () => {
                  await onSave({ autoStopEnabled: e.target.checked });
                  return mt('Saved.');
                })
              }
            />
            {mt('Auto opt-out when a customer replies STOP (bandh, રદ…)')}
          </label>
        )}
      </div>

      {loadError !== null && (
        <LoadError
          message={mt('Could not load the report: {{reason}}', { reason: loadError })}
          onRetry={() => setAttempt(n => n + 1)}
        />
      )}
      {!r && loadError === null && <p className="sa-help">{mt('Loading…')}</p>}
      {r && (
        <>
          <section className="sa-stats" aria-label={mt('Sender health')}>
            <div className={`sa-stat ${r.health.level === 'good' ? 'ok' : ''}`}>
              <span className="sa-stat-value">{r.health.score}/100</span>
              <span className="sa-stat-label">{levels[r.health.level]}</span>
            </div>
            <Stat label={mt('Messages sent')} value={r.sent} />
            <Stat
              label={mt('Failed')}
              value={r.sent ? `${r.failed} (${((r.failed / r.sent) * 100).toFixed(1)}%)` : r.failed}
            />
            <Stat label={mt('New opt-ins')} value={r.optIns} />
            <Stat label={mt('Opt-outs')} value={r.optOuts} />
            <Stat label={mt('Most sent in 1 hour')} value={r.peakPerHour} />
          </section>
          {r.health.warnings.map(w => (
            <p key={w} className="sa-warn">
              {w}
            </p>
          ))}
          <p className="sa-help">
            {mt(
              "An estimate from your own sending data, not Meta's official quality rating. {{n}} chats are on do-not-disturb.",
              { n: r.dndChats },
            )}
            {r.truncated ? ` ${mt('Very high volume: only the most recent messages were counted.')}` : ''}
          </p>

          <div className="sa-toolbar">
            <h3 className="sa-grow">{mt('Opt-in proof ({{n}})', { n: r.proof.length })}</h3>
            <button className="btn btn-secondary" disabled={!r.proof.length} onClick={exportCsv}>
              <Download size={14} /> {mt('Export CSV')}
            </button>
          </div>
          {!r.proof.length ? (
            <p className="sa-help">
              {mt('No recorded opt-ins with a source yet. Forms and campaigns that collect consent fill this.')}
            </p>
          ) : (
            <div className="sa-table-wrap">
              <table className="sa-table">
                <thead>
                  <tr>
                    <th>{mt('Contact')}</th>
                    <th>{mt('Status')}</th>
                    <th>{mt('Source')}</th>
                    <th>{mt('Opted in')}</th>
                    <th>{mt('Opted out')}</th>
                  </tr>
                </thead>
                <tbody>
                  {r.proof.slice(0, 100).map(p => (
                    <tr key={p.waContactId}>
                      <td>{p.waContactId.replace(/@.*$/, '')}</td>
                      <td>{p.status === 'opted_in' ? mt('Opted in') : mt('Opted out')}</td>
                      <td>{p.source}</td>
                      <td>{when(p.consentedAt)}</td>
                      <td>{when(p.revokedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="sa-stat">
      <span className="sa-stat-value">{value}</span>
      <span className="sa-stat-label">{label}</span>
    </div>
  );
}
