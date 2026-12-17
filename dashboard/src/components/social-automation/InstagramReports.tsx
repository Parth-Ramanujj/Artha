import { useCallback, useState } from 'react';
import { socialAutomationApi } from '../../services/api';
import type { SocialReportSettings } from '../../types/socialAutomation';
import { LoadError } from '../LoadError';
import { errText } from './socialLogic';
import { useLoad } from './useLoad';

/** Weekly/monthly report settings, "make it now" buttons, and past reports with View / PDF. */
export function InstagramReports({ accountId }: { accountId: string }) {
  const saved = useLoad<SocialReportSettings>(
    useCallback(() => socialAutomationApi.reportSettings(accountId), [accountId]),
    'Could not load the report settings',
  );
  const list = useLoad(
    useCallback(() => socialAutomationApi.reports(accountId), [accountId]),
    'Could not load the reports',
  );
  const settings = saved.data;
  const setSettings = saved.setData;
  const [typedEmails, setEmails] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const run = async (label: string, job: () => Promise<unknown>, done: string) => {
    setBusy(label);
    setMessage(null);
    try {
      await job();
      setMessage(done);
    } catch (err) {
      setMessage(errText(err, 'Something went wrong'));
    } finally {
      setBusy(null);
    }
  };

  if (!settings) {
    return (
      <div className="sa-panel">
        <h3 style={{ margin: 0, fontSize: '1rem' }}>Weekly and monthly reports</h3>
        {saved.error ? (
          <LoadError message={saved.error} onRetry={() => void saved.reload()} />
        ) : (
          <p className="sa-help">Loading…</p>
        )}
      </div>
    );
  }
  const emails = typedEmails ?? (settings.emails ?? []).join(', ');

  const save = () =>
    run(
      'save',
      async () => {
        const emailList = emails.split(/[\s,;]+/).filter(Boolean);
        const answer = await socialAutomationApi.saveReportSettings(accountId, { ...settings, emails: emailList });
        // Keeps what was typed while saving.
        setSettings(now => (now === settings ? answer : now));
        setEmails(now => (now === typedEmails ? null : now));
      },
      'Report settings saved.',
    );

  const make = (period: 'week' | 'month', done: string) =>
    run(
      period,
      async () => {
        await socialAutomationApi.generateReport(accountId, period);
        await list.reload();
      },
      done,
    );

  const open = async (id: string, kind: 'html' | 'pdf') => {
    try {
      const url = URL.createObjectURL(await socialAutomationApi.reportFile(id, kind));
      window.open(url, '_blank', 'noopener');
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) {
      setMessage(errText(err, 'Could not open the report'));
    }
  };

  return (
    <div className="sa-panel" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
      <h3 style={{ margin: 0, fontSize: '1rem' }}>Weekly and monthly reports</h3>
      <p className="sa-help">
        Sent every Monday and on the 1st at 9:00. The summary is written by AI and checked: if it uses any number that
        is not in your data, a plain summary is used instead.
      </p>
      <label style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
        <input
          type="checkbox"
          checked={!!settings.enabled}
          onChange={e => setSettings({ ...settings, enabled: e.target.checked })}
        />
        Send reports automatically
      </label>
      <label>
        Language{' '}
        <select
          value={settings.language ?? 'gu'}
          onChange={e => setSettings({ ...settings, language: e.target.value as 'gu' | 'en' })}
        >
          <option value="gu">Gujarati (English letters)</option>
          <option value="en">English</option>
        </select>
      </label>
      <label>
        Email to (comma separated)
        <input
          className="form-input"
          value={emails}
          onChange={e => setEmails(e.target.value)}
          placeholder="client@example.com, me@agency.com"
        />
      </label>
      <label>
        Telegram chat id (uses your connected Telegram bot)
        <input
          className="form-input"
          value={settings.telegramChatId ?? ''}
          onChange={e => setSettings({ ...settings, telegramChatId: e.target.value.trim() || undefined })}
          placeholder="123456789"
        />
      </label>
      <div className="sa-actions">
        <button className="btn btn-primary" onClick={() => void save()} disabled={!!busy}>
          Save settings
        </button>
        <button
          className="btn btn-secondary"
          disabled={!!busy}
          onClick={() => void make('week', 'Weekly report made.')}
        >
          {busy === 'week' ? 'Making…' : 'Make last week’s report'}
        </button>
        <button
          className="btn btn-secondary"
          disabled={!!busy}
          onClick={() => void make('month', 'Monthly report made.')}
        >
          {busy === 'month' ? 'Making…' : 'Make last month’s report'}
        </button>
      </div>
      {message && (
        <p className="sa-help" role="status">
          {message}
        </p>
      )}
      {list.error && <LoadError message={list.error} onRetry={() => void list.reload()} />}
      {list.data && list.data.length > 0 && (
        <table className="social-table">
          <thead>
            <tr>
              <th>Report</th>
              <th>Summary</th>
              <th>Sent to</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.data.map(r => (
              <tr key={r.id}>
                <td>
                  {r.period === 'week' ? 'Weekly' : 'Monthly'} {r.start} – {r.end}
                </td>
                <td>{r.narrativeSource === 'ai' ? 'AI (numbers checked)' : 'Plain (no AI)'}</td>
                <td>
                  {r.sentTo || '—'}
                  {r.sendError && <div className="sa-help">{r.sendError}</div>}
                </td>
                <td className="sa-actions">
                  <button className="btn btn-secondary btn-sm" onClick={() => void open(r.id, 'html')}>
                    View
                  </button>
                  <button className="btn btn-secondary btn-sm" onClick={() => void open(r.id, 'pdf')}>
                    PDF
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
