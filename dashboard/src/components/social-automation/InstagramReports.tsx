import { useCallback, useEffect, useState } from 'react';
import { socialAutomationApi } from '../../services/api';
import type { SocialReportSettings, SocialReportSummary } from '../../types/socialAutomation';

/** Weekly/monthly report settings, "make it now" buttons, and past reports with View / PDF. */
export function InstagramReports({ accountId }: { accountId: string }) {
  const [settings, setSettings] = useState<SocialReportSettings>({});
  const [emails, setEmails] = useState('');
  const [reports, setReports] = useState<SocialReportSummary[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [s, list] = await Promise.all([
      socialAutomationApi.reportSettings(accountId),
      socialAutomationApi.reports(accountId),
    ]);
    setSettings(s);
    setEmails((s.emails ?? []).join(', '));
    setReports(list);
  }, [accountId]);

  useEffect(() => {
    load().catch((err: unknown) => setMessage(err instanceof Error ? err.message : 'Could not load reports'));
  }, [load]);

  const run = async (label: string, job: () => Promise<unknown>, done: string) => {
    setBusy(label);
    try {
      await job();
      setMessage(done);
      await load();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setBusy(null);
    }
  };

  const save = () =>
    run(
      'save',
      () =>
        socialAutomationApi.saveReportSettings(accountId, {
          ...settings,
          emails: emails.split(/[\s,;]+/).filter(Boolean),
        }),
      'Report settings saved.',
    );

  const open = async (id: string, kind: 'html' | 'pdf') => {
    const blob = await socialAutomationApi.reportFile(id, kind);
    const url = URL.createObjectURL(blob);
    window.open(url, '_blank', 'noopener');
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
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
          onChange={e => setSettings({ ...settings, telegramChatId: e.target.value })}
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
          onClick={() =>
            void run('week', () => socialAutomationApi.generateReport(accountId, 'week'), 'Weekly report made.')
          }
        >
          {busy === 'week' ? 'Making…' : 'Make last week’s report'}
        </button>
        <button
          className="btn btn-secondary"
          disabled={!!busy}
          onClick={() =>
            void run('month', () => socialAutomationApi.generateReport(accountId, 'month'), 'Monthly report made.')
          }
        >
          {busy === 'month' ? 'Making…' : 'Make last month’s report'}
        </button>
      </div>
      {message && <p className="sa-help">{message}</p>}
      {reports.length > 0 && (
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
            {reports.map(r => (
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
