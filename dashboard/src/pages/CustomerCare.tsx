import { useCallback, useEffect, useState } from 'react';
import { Loader2, Save, PhoneMissed } from 'lucide-react';
import { Trans, useTranslation } from 'react-i18next';
import { aiCallingApi, customerCareApi, API_BASE_URL } from '../services/api';
import type { CustomerCareSettings, MissedCallRow, VoiceAgent } from '../services/api';
import { useSessionsQuery } from '../hooks/queries';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { PageHeader } from '../components/PageHeader';
import { errorText } from '../components/ai-calling/callMeta';
import './SalesAgent.css';

export function CustomerCare() {
  const { t, i18n } = useTranslation();
  useDocumentTitle(t('customerCare.title'));
  const sessions = useSessionsQuery().data ?? [];
  const [cfg, setCfg] = useState<CustomerCareSettings | null>(null);
  const [agents, setAgents] = useState<VoiceAgent[]>([]);
  const [rows, setRows] = useState<MissedCallRow[]>([]);
  const [testPhone, setTestPhone] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Kept apart from `error`: they go away by themselves once loading works again.
  const [rowsError, setRowsError] = useState<string | null>(null);
  const [agentsError, setAgentsError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'save' | 'test' | null>(null);

  const refresh = useCallback(() => {
    customerCareApi
      .missedCalls()
      .then(list => {
        setRows(list);
        setRowsError(null);
      })
      .catch(e => setRowsError(errorText(e, '?')));
  }, []);

  useEffect(() => {
    customerCareApi
      .settings()
      .then(setCfg)
      .catch(e => setError(errorText(e, '')));
    aiCallingApi
      .agents()
      .then(setAgents)
      .catch(e => setAgentsError(errorText(e, '?')));
    refresh();
    const timer = setInterval(refresh, 30_000);
    return () => clearInterval(timer);
  }, [refresh]);

  if (!cfg) {
    return error === null ? (
      <p className="sa-help">{t('common.loading')}</p>
    ) : (
      <p className="sa-error" role="alert">
        {t('customerCare.loadFailed')}
        {error && `: ${error}`}
      </p>
    );
  }

  const setMissed = (p: Partial<CustomerCareSettings['missedCall']>) =>
    setCfg({ ...cfg, missedCall: { ...cfg.missedCall, ...p } });
  const setAssistant = (p: Partial<CustomerCareSettings['assistant']>) =>
    setCfg({ ...cfg, assistant: { ...cfg.assistant, ...p } });

  const run = async (what: 'save' | 'test', failed: string, work: () => Promise<string>) => {
    setError(null);
    setNotice(null);
    setBusy(what);
    try {
      setNotice(await work());
    } catch (e) {
      setError(errorText(e, failed));
    } finally {
      setBusy(null);
    }
  };

  const save = () =>
    run('save', t('customerCare.saveFailed'), async () => {
      // Only the editable fields: the API rejects unknown ones such as id or createdAt.
      const { ownerName, missedCall, assistant } = cfg;
      setCfg(await customerCareApi.saveSettings({ ownerName, missedCall, assistant }));
      return t('customerCare.saved');
    });

  const test = async () => {
    const question = cfg.missedCall.callOnNoReply ? 'customerCare.confirmTestCall' : 'customerCare.confirmTest';
    if (!window.confirm(t(question, { phone: testPhone.trim() }))) return;
    await run('test', t('customerCare.testFailed'), async () => {
      const row = await customerCareApi.reportMissedCall(testPhone);
      refresh();
      const status = t(`customerCare.statuses.${row.status}`) + (row.error ? ` (${row.error})` : '');
      return t('customerCare.testResult', { status });
    });
  };

  const sessionSelect = (value: string, onChange: (v: string) => void, anyLabel: string, name: string) => (
    <select aria-label={name} className="input" value={value} onChange={e => onChange(e.target.value)}>
      <option value="">{anyLabel}</option>
      {sessions.map(s => (
        <option key={s.id} value={s.id}>
          {s.name} ({s.status})
        </option>
      ))}
    </select>
  );

  return (
    <div className="sa-page">
      <PageHeader title={t('customerCare.title')} icon={<PhoneMissed size={24} />} />
      {error && (
        <p className="sa-error" role="alert">
          {error}
        </p>
      )}
      {agentsError && (
        <p className="sa-error" role="alert">
          {t('customerCare.agentsFailed', { reason: agentsError })}
        </p>
      )}
      {notice && (
        <p className="sa-notice" role="status">
          {notice}
        </p>
      )}

      <section className="sa-panel sa-form">
        <fieldset>
          <legend>{t('customerCare.you')}</legend>
          <label>
            {t('customerCare.ownerName')}
            <input
              className="input"
              value={cfg.ownerName}
              onChange={e => setCfg({ ...cfg, ownerName: e.target.value })}
            />
          </label>
        </fieldset>

        <fieldset>
          <legend>{t('customerCare.missedTitle')}</legend>
          <label className="sa-check">
            <input
              type="checkbox"
              checked={cfg.missedCall.enabled}
              onChange={e => setMissed({ enabled: e.target.checked })}
            />
            {t('customerCare.missedEnabled')}
          </label>
          <label className="sa-check">
            <input
              type="checkbox"
              checked={cfg.missedCall.includeWhatsappCalls}
              onChange={e => setMissed({ includeWhatsappCalls: e.target.checked })}
            />
            {t('customerCare.whatsappCalls')}
          </label>
          <div className="sa-grid">
            <label>
              {t('customerCare.sendFrom')}
              {sessionSelect(
                cfg.missedCall.sessionId,
                sessionId => setMissed({ sessionId }),
                t('customerCare.anyNumber'),
                t('customerCare.sendFrom'),
              )}
            </label>
          </div>
          <label>
            {t('customerCare.message')}
            <textarea
              className="input"
              rows={3}
              value={cfg.missedCall.message}
              onChange={e => setMissed({ message: e.target.value })}
            />
          </label>
          <label className="sa-check">
            <input
              type="checkbox"
              checked={cfg.missedCall.callOnNoReply}
              onChange={e => setMissed({ callOnNoReply: e.target.checked })}
            />
            {t('customerCare.callOnNoReply')}
          </label>
          <div className="sa-grid">
            <label>
              {t('customerCare.waitMinutes')}
              <input
                className="input"
                type="number"
                min={1}
                value={cfg.missedCall.waitMinutes}
                onChange={e => setMissed({ waitMinutes: Number(e.target.value) })}
              />
            </label>
            <label>
              {t('customerCare.voiceAgent')}
              <select
                className="input"
                value={cfg.missedCall.voiceAgentId}
                onChange={e => setMissed({ voiceAgentId: e.target.value })}
              >
                <option value="">{t('customerCare.defaultAgent')}</option>
                {agents.map(a => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label>
            {t('customerCare.callGreeting')}
            <textarea
              className="input"
              rows={2}
              value={cfg.missedCall.callGreeting}
              onChange={e => setMissed({ callGreeting: e.target.value })}
            />
          </label>
          <p className="sa-help">
            <Trans
              i18nKey="customerCare.callLogHelp"
              values={{ url: `${API_BASE_URL}/customer-care/missed-calls`, body: '{"phone":"9876543210"}' }}
              components={{ code: <code /> }}
            />
          </p>
        </fieldset>

        <fieldset>
          <legend>{t('customerCare.assistantTitle')}</legend>
          <label className="sa-check">
            <input
              type="checkbox"
              checked={cfg.assistant.enabled}
              onChange={e => setAssistant({ enabled: e.target.checked })}
            />
            {t('customerCare.assistantEnabled')}
          </label>
          <div className="sa-grid">
            <label>
              {t('customerCare.onlyNumber')}
              {sessionSelect(
                cfg.assistant.sessionId,
                sessionId => setAssistant({ sessionId }),
                t('customerCare.allNumbers'),
                t('customerCare.onlyNumber'),
              )}
            </label>
            <label>
              {t('customerCare.cooldown')}
              <input
                className="input"
                type="number"
                min={1}
                value={cfg.assistant.cooldownHours}
                onChange={e => setAssistant({ cooldownHours: Number(e.target.value) })}
              />
            </label>
          </div>
          <label>
            {t('customerCare.offerMessage')}
            <textarea
              className="input"
              rows={3}
              value={cfg.assistant.message}
              onChange={e => setAssistant({ message: e.target.value })}
            />
          </label>
          <label>
            {t('customerCare.instructions')}
            <textarea
              className="input"
              rows={3}
              value={cfg.assistant.instructions}
              onChange={e => setAssistant({ instructions: e.target.value })}
            />
          </label>
          <p className="sa-help">{t('customerCare.assistantHelp')}</p>
        </fieldset>

        <button className="btn btn-primary" disabled={busy !== null} onClick={() => void save()}>
          {busy === 'save' ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />}{' '}
          {t(busy === 'save' ? 'customerCare.saving' : 'customerCare.save')}
        </button>
      </section>

      <section className="sa-panel">
        <h3>{t('customerCare.recent')}</h3>
        {rowsError && (
          <p className="sa-error" role="alert">
            {t('customerCare.rowsFailed', { reason: rowsError })}
          </p>
        )}
        <div className="sa-grid">
          <input
            className="input"
            placeholder={t('customerCare.testPhone')}
            aria-label={t('customerCare.testPhone')}
            value={testPhone}
            onChange={e => setTestPhone(e.target.value)}
          />
          <button className="btn" disabled={busy !== null || !testPhone.trim()} onClick={() => void test()}>
            {busy === 'test' && <Loader2 size={16} className="animate-spin" />} {t('customerCare.test')}
          </button>
        </div>
        <div className="sa-table-wrap">
          <table className="sa-table">
            <thead>
              <tr>
                <th>{t('customerCare.when')}</th>
                <th>{t('customerCare.number')}</th>
                <th>{t('customerCare.source')}</th>
                <th>{t('customerCare.status')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(r => (
                <tr key={r.id}>
                  <td>{new Date(r.createdAt).toLocaleString(i18n.language)}</td>
                  <td>
                    {r.phone}
                    {r.name ? ` (${r.name})` : ''}
                  </td>
                  <td>{r.source === 'whatsapp' ? 'WhatsApp' : t('customerCare.phone')}</td>
                  <td title={r.error ?? undefined}>
                    {t(`customerCare.statuses.${r.status}`)}
                    {r.error ? ` — ${r.error}` : ''}
                  </td>
                </tr>
              ))}
              {!rows.length && !rowsError && (
                <tr>
                  <td colSpan={4}>{t('customerCare.none')}</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
