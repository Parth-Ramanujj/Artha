import { useEffect, useState } from 'react';
import { RefreshCw, Send } from 'lucide-react';
import {
  messageStudioApi,
  type Session,
  type ShopifyCheckoutRow,
  type ShopifyOverview,
  type ShopifyRecoveryInput,
} from '../../services/api';
import type { StudioTemplate } from '../../types/messageStudio';
import { field, fmtMoney, label } from '../../utils/commerceFormat';
import { Stat } from './shared';

type Connected = Extract<ShopifyOverview, { connected: true }>;

interface MetaTemplateValue {
  name: string;
  language: string;
  bodyParams: string[];
  paramNames?: string[];
  headerParam?: string;
  headerParamName?: string;
  category?: string;
}

type StoreWithSafeguards = Connected['store'] & {
  recoveryCooldownHours?: number;
  quietHoursEnabled?: boolean;
  quietStart?: string;
  quietEnd?: string;
  timezone?: string;
  metaTemplate?: MetaTemplateValue | null;
};

const DELAYS = [
  [15, '15 minutes'],
  [30, '30 minutes (recommended)'],
  [60, '1 hour'],
  [120, '2 hours'],
  [240, '4 hours'],
  [720, '12 hours'],
  [1440, '24 hours'],
] as const;

const STATUS_LABEL: Record<ShopifyCheckoutRow['status'], [string, string]> = {
  waiting: ['Waiting', '#f59e0b'],
  sent: ['Reminder sent', '#3b82f6'],
  recovered: ['Recovered', '#10b981'],
  purchased: ['Bought without reminder', '#64748b'],
  skipped: ['Skipped', '#94a3b8'],
  failed: ['Failed', '#ef4444'],
};

const keyOf = (t: Pick<StudioTemplate, 'name' | 'language'>) => `${t.name}|${t.language}`;

function defaultParamValue(varName: string, index: number): string {
  const lower = varName.toLowerCase();
  if (lower.includes('name') || index === 0) return '{{first_name}}';
  if (lower.includes('total') || lower.includes('amount') || lower.includes('price') || index === 1) return '{{total}}';
  if (lower.includes('url') || lower.includes('link') || lower.includes('cart') || index === 2) {
    return '{{checkout_url}}';
  }
  if (lower.includes('code') || lower.includes('discount') || lower.includes('coupon')) return '{{discount_code}}';
  return '{{first_name}}';
}

export function RecoveryTab({
  data,
  sessions,
  busy,
  onSave,
  onTest,
  onRefresh,
}: {
  data: Connected;
  sessions: Session[];
  busy: string | null;
  onSave: (input: ShopifyRecoveryInput) => Promise<void>;
  onTest: (phone: string) => Promise<void>;
  onRefresh: () => Promise<void>;
}) {
  const { stats, recent } = data;
  const store = data.store as StoreWithSafeguards;
  const [enabled, setEnabled] = useState(store.recoveryEnabled);
  const [delay, setDelay] = useState(store.recoveryDelayMinutes);
  const [code, setCode] = useState(store.discountCode);
  const [template, setTemplate] = useState(store.messageTemplate);
  const [sessionId, setSessionId] = useState(store.sessionId ?? '');
  const [country, setCountry] = useState(store.defaultCountryCode);
  const [cooldownHours, setCooldownHours] = useState(store.recoveryCooldownHours ?? 24);
  const [quietHoursEnabled, setQuietHoursEnabled] = useState(store.quietHoursEnabled ?? true);
  const [quietStart, setQuietStart] = useState(store.quietStart ?? '21:00');
  const [quietEnd, setQuietEnd] = useState(store.quietEnd ?? '09:00');
  const [timezone, setTimezone] = useState(store.timezone ?? 'Asia/Kolkata');

  const [metaTemplates, setMetaTemplates] = useState<StudioTemplate[]>([]);
  const [metaKey, setMetaKey] = useState(store.metaTemplate ? keyOf(store.metaTemplate) : '');
  const [metaParams, setMetaParams] = useState<string[]>(store.metaTemplate?.bodyParams ?? []);
  const [metaHeaderParam, setMetaHeaderParam] = useState(store.metaTemplate?.headerParam ?? '');
  const [metaLoadError, setMetaLoadError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const [testPhone, setTestPhone] = useState('');
  const recoveryRate = stats.sent ? Math.round((stats.recovered / stats.sent) * 100) : 0;
  const chosen = sessions.find(s => s.id === sessionId);
  const isCloudApi = chosen?.engineType === 'cloud-api';

  useEffect(() => {
    setMetaTemplates([]);
    setMetaLoadError(null);
    if (!sessionId || !isCloudApi) return;
    let cancelled = false;
    messageStudioApi
      .templates(sessionId)
      .then(r => {
        if (cancelled) return;
        const approved = (r.templates ?? []).filter(t => t.status === 'APPROVED' && !t.isCarousel);
        setMetaTemplates(approved);
        if (!approved.length && r.reason) setMetaLoadError(r.reason);
      })
      .catch(() => {
        if (!cancelled) setMetaLoadError('Could not load approved Meta templates for this number.');
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId, isCloudApi]);

  const selectedMeta = metaTemplates.find(t => keyOf(t) === metaKey) ?? null;

  const handleSelectMetaTemplate = (nextKey: string) => {
    setMetaKey(nextKey);
    setFormError(null);
    const tpl = metaTemplates.find(t => keyOf(t) === nextKey);
    if (!tpl) {
      setMetaParams([]);
      setMetaHeaderParam('');
      return;
    }
    const vars = tpl.bodyVariables ?? Array.from({ length: tpl.bodyVariableCount }, (_, i) => String(i + 1));
    setMetaParams(vars.map((v, i) => defaultParamValue(v, i)));
    setMetaHeaderParam(tpl.headerVariable ? defaultParamValue(tpl.headerVariable, 0) : '');
  };

  const buildMetaTemplatePayload = (): MetaTemplateValue | null | undefined => {
    if (!isCloudApi) return store.metaTemplate ? null : undefined;
    if (selectedMeta) {
      const vars =
        selectedMeta.bodyVariables ?? Array.from({ length: selectedMeta.bodyVariableCount }, (_, i) => String(i + 1));
      return {
        name: selectedMeta.name,
        language: selectedMeta.language,
        category: selectedMeta.category.toLowerCase(),
        bodyParams: vars.map((_, i) => (metaParams[i] ?? '').trim() || '{{first_name}}'),
        ...(selectedMeta.parameterFormat === 'NAMED' ? { paramNames: vars } : {}),
        ...(selectedMeta.headerVariable
          ? {
              headerParam: metaHeaderParam.trim() || '{{first_name}}',
              ...(selectedMeta.parameterFormat === 'NAMED' ? { headerParamName: selectedMeta.headerVariable } : {}),
            }
          : {}),
      };
    }
    if (store.metaTemplate && keyOf(store.metaTemplate) === metaKey) {
      return {
        ...store.metaTemplate,
        bodyParams: metaParams.map(p => p.trim() || '{{first_name}}'),
        ...(metaHeaderParam.trim() ? { headerParam: metaHeaderParam.trim() } : {}),
      };
    }
    return null;
  };

  return (
    <>
      <div className="recovery-grid">
        <form
          className="recovery-config-card"
          onSubmit={e => {
            e.preventDefault();
            setFormError(null);
            const metaPayload = buildMetaTemplatePayload();
            if (enabled && isCloudApi && !metaPayload) {
              setFormError('Pick an approved Meta template before turning cart recovery on for this Cloud API number.');
              return;
            }
            const payload = {
              enabled,
              delayMinutes: delay,
              discountCode: code,
              messageTemplate: template,
              sessionId,
              defaultCountryCode: country,
              recoveryCooldownHours: cooldownHours,
              quietHoursEnabled,
              quietStart,
              quietEnd,
              timezone,
              ...(metaPayload !== undefined ? { metaTemplate: metaPayload } : {}),
            } as ShopifyRecoveryInput;
            void onSave(payload);
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h4 style={{ margin: 0, fontSize: '1rem', fontWeight: 700 }}>WhatsApp cart reminders</h4>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.8125rem', fontWeight: 600 }}>
              <input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} />
              On
            </label>
          </div>

          <div>
            <label style={label} htmlFor="rec-session">
              Send from WhatsApp number
            </label>
            <select
              id="rec-session"
              className="input"
              style={field}
              value={sessionId}
              required={enabled}
              onChange={e => setSessionId(e.target.value)}
            >
              <option value="">Pick a number…</option>
              {sessions.map(s => (
                <option key={s.id} value={s.id}>
                  {s.name} {s.status === 'ready' ? '' : `(${s.status})`}
                </option>
              ))}
            </select>
            {chosen && chosen.status !== 'ready' && (
              <p className="sa-help">This number is not connected right now, so reminders will retry once it reconnects.</p>
            )}
          </div>

          <div>
            <label style={label} htmlFor="rec-delay">
              Send the reminder after the customer stops
            </label>
            <select
              id="rec-delay"
              className="input"
              style={field}
              value={delay}
              onChange={e => setDelay(Number(e.target.value))}
            >
              {DELAYS.map(([m, text]) => (
                <option key={m} value={m}>
                  {text}
                </option>
              ))}
            </select>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 12 }}>
            <div>
              <label style={label} htmlFor="rec-code">
                Discount code (optional)
              </label>
              <input
                id="rec-code"
                className="input"
                style={field}
                placeholder="COMEBACK10"
                value={code}
                maxLength={60}
                onChange={e => setCode(e.target.value)}
              />
            </div>
            <div>
              <label style={label} htmlFor="rec-country">
                Default country code
              </label>
              <input
                id="rec-country"
                className="input"
                style={field}
                inputMode="numeric"
                pattern="\d{1,4}"
                value={country}
                onChange={e => setCountry(e.target.value.replace(/\D/g, '').slice(0, 4))}
              />
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div>
              <label style={label} htmlFor="rec-cooldown">
                Max 1 reminder per phone every (hours)
              </label>
              <input
                id="rec-cooldown"
                type="number"
                min={0}
                max={168}
                className="input"
                style={field}
                value={cooldownHours}
                onChange={e => setCooldownHours(Math.max(0, Math.min(168, Number(e.target.value) || 0)))}
              />
            </div>
            <div>
              <label style={label} htmlFor="rec-tz">
                Timezone
              </label>
              <input
                id="rec-tz"
                className="input"
                style={field}
                value={timezone}
                maxLength={64}
                onChange={e => setTimezone(e.target.value)}
              />
            </div>
          </div>

          <div style={{ display: 'grid', gap: 8 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.8125rem', fontWeight: 600 }}>
              <input
                type="checkbox"
                checked={quietHoursEnabled}
                onChange={e => setQuietHoursEnabled(e.target.checked)}
              />
              Quiet hours (hold reminders overnight until morning)
            </label>
            {quietHoursEnabled && (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div>
                  <label style={label} htmlFor="rec-qstart">
                    Quiet from
                  </label>
                  <input
                    id="rec-qstart"
                    type="time"
                    className="input"
                    style={field}
                    value={quietStart}
                    onChange={e => setQuietStart(e.target.value)}
                  />
                </div>
                <div>
                  <label style={label} htmlFor="rec-qend">
                    Until
                  </label>
                  <input
                    id="rec-qend"
                    type="time"
                    className="input"
                    style={field}
                    value={quietEnd}
                    onChange={e => setQuietEnd(e.target.value)}
                  />
                </div>
              </div>
            )}
          </div>

          <p className="sa-help" style={{ margin: 0 }}>
            Create the discount code in Shopify (Discounts) first; we only put it in the message. Lines with{' '}
            <code>{'{{discount_code}}'}</code> are left out when no code is set.
          </p>

          {isCloudApi ? (
            <div style={{ display: 'grid', gap: 8 }}>
              <label style={label} htmlFor="rec-meta-template">
                Approved Meta template (required for Cloud API)
              </label>
              <select
                id="rec-meta-template"
                className="input"
                style={field}
                value={metaKey}
                onChange={e => handleSelectMetaTemplate(e.target.value)}
              >
                <option value="">Pick an approved template…</option>
                {store.metaTemplate && !metaTemplates.some(t => keyOf(t) === keyOf(store.metaTemplate!)) && (
                  <option value={keyOf(store.metaTemplate)}>
                    {store.metaTemplate.name} ({store.metaTemplate.language})
                  </option>
                )}
                {metaTemplates.map(t => (
                  <option key={keyOf(t)} value={keyOf(t)}>
                    {t.name} ({t.language} · {t.category})
                  </option>
                ))}
              </select>
              {metaLoadError && <p className="sa-help" style={{ margin: 0 }}>{metaLoadError}</p>}
              {selectedMeta?.headerVariable && (
                <div>
                  <label style={label} htmlFor="rec-meta-header">
                    Header variable ({selectedMeta.headerVariable})
                  </label>
                  <input
                    id="rec-meta-header"
                    className="input"
                    style={field}
                    value={metaHeaderParam}
                    onChange={e => setMetaHeaderParam(e.target.value)}
                  />
                </div>
              )}
              {metaParams.map((val, idx) => {
                const vName = selectedMeta?.bodyVariables?.[idx] ?? String(idx + 1);
                return (
                  <div key={vName}>
                    <label style={label} htmlFor={`rec-meta-var-${idx}`}>
                      Template variable {`{{${vName}}}`}
                    </label>
                    <input
                      id={`rec-meta-var-${idx}`}
                      className="input"
                      style={field}
                      value={val}
                      onChange={e => setMetaParams(prev => prev.map((p, i) => (i === idx ? e.target.value : p)))}
                    />
                  </div>
                );
              })}
              <p className="sa-help" style={{ margin: 0 }}>
                Use <code>{'{{first_name}}'}</code>, <code>{'{{total}}'}</code>, <code>{'{{checkout_url}}'}</code>, or{' '}
                <code>{'{{discount_code}}'}</code> in template variables.
              </p>
            </div>
          ) : (
            <div>
              <label style={label} htmlFor="rec-template">
                Message
              </label>
              <textarea
                id="rec-template"
                className="input"
                rows={5}
                maxLength={1000}
                style={{ ...field, resize: 'vertical' }}
                value={template}
                onChange={e => setTemplate(e.target.value)}
              />
              <p className="sa-help" style={{ margin: 0 }}>
                Fills in <code>{'{{first_name}}'}</code> <code>{'{{total}}'}</code> <code>{'{{checkout_url}}'}</code>{' '}
                <code>{'{{discount_code}}'}</code>.{' '}
                <button type="button" className="sg-link" onClick={() => setTemplate(data.defaultTemplate)}>
                  Use the default text
                </button>
              </p>
            </div>
          )}

          {formError && (
            <p className="sa-error" role="alert" style={{ margin: 0 }}>
              {formError}
            </p>
          )}

          <button className="btn btn-primary" type="submit" disabled={busy === 'save'}>
            {busy === 'save' ? 'Saving…' : 'Save settings'}
          </button>

          <div style={{ borderTop: '1px solid var(--border)', paddingTop: 12, display: 'grid', gap: 8 }}>
            <label style={label} htmlFor="rec-test">
              Send yourself a test (uses the saved settings)
            </label>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                id="rec-test"
                className="input"
                style={{ flex: 1 }}
                placeholder="919876543210"
                value={testPhone}
                onChange={e => setTestPhone(e.target.value)}
              />
              <button
                type="button"
                className="btn btn-secondary"
                disabled={!testPhone.trim() || busy === 'test'}
                onClick={() => void onTest(testPhone)}
              >
                <Send size={14} /> {busy === 'test' ? 'Sending…' : 'Send test'}
              </button>
            </div>
          </div>
          <p className="sa-help" style={{ margin: 0 }}>
            One reminder per checkout, only if the customer has not ordered and has not opted out. Official WhatsApp
            Cloud API numbers send the approved Meta template selected above.
          </p>
        </form>

        <div className="recovery-config-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h4 style={{ margin: 0, fontSize: '1rem', fontWeight: 700 }}>Results</h4>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void onRefresh()}>
              <RefreshCw size={13} /> Refresh
            </button>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <Stat label="Abandoned checkouts" value={String(stats.abandoned)} />
            <Stat label="Reminders sent" value={String(stats.sent)} color="#3b82f6" />
            <Stat label="Carts recovered" value={`${stats.recovered} (${recoveryRate}%)`} color="#10b981" />
            <Stat label="Recovered revenue" value={fmtMoney(stats.recoveredRevenue, store.currency)} color="#10b981" />
          </div>
          {stats.waiting > 0 && <p className="sa-help">{stats.waiting} reminder(s) waiting for their send time.</p>}
          {stats.failed > 0 && <p className="sa-error">{stats.failed} reminder(s) failed. See the list below.</p>}
        </div>
      </div>

      <div className="recovery-config-card">
        <h4 style={{ margin: 0, fontSize: '1rem', fontWeight: 700 }}>Recent checkouts</h4>
        {recent.length === 0 ? (
          <p className="sa-help" style={{ margin: 0 }}>
            No checkouts yet. They appear here when a customer starts checkout on your store.
          </p>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', fontSize: '0.8125rem', borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ textAlign: 'left', color: 'var(--text-secondary)' }}>
                  <th style={{ padding: 6 }}>Customer</th>
                  <th style={{ padding: 6 }}>Cart</th>
                  <th style={{ padding: 6 }}>Status</th>
                  <th style={{ padding: 6 }}>When</th>
                </tr>
              </thead>
              <tbody>
                {recent.map(c => {
                  const [text, color] = STATUS_LABEL[c.status];
                  return (
                    <tr key={c.id} style={{ borderTop: '1px solid var(--border)' }}>
                      <td style={{ padding: 6 }}>
                        {c.firstName || '—'}
                        <div className="sa-help">{c.phone ? `+${c.phone}` : 'no phone'}</div>
                      </td>
                      <td style={{ padding: 6 }}>
                        {fmtMoney(c.totalPrice, c.currency)}
                        {c.status === 'recovered' && (
                          <div className="sa-help">Order {fmtMoney(c.orderTotal, c.currency)}</div>
                        )}
                      </td>
                      <td style={{ padding: 6 }}>
                        <span style={{ color, fontWeight: 600 }}>{text}</span>
                        {c.error && <div className="sa-help">{c.error}</div>}
                      </td>
                      <td style={{ padding: 6 }}>
                        {c.status === 'waiting' && c.sendAt
                          ? `Sends ${new Date(c.sendAt).toLocaleString()}`
                          : new Date(c.sentAt ?? c.updatedAt).toLocaleString()}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}
