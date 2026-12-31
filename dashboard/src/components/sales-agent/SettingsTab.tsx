import { useEffect, useState } from 'react';
import { Save } from 'lucide-react';
import { integrationApi, salesAgentApi } from '../../services/api';
import { useSessionsQuery } from '../../hooks/queries';
import type { SalesAgentConfig, SalesChannelName, SalesTemplateOption } from '../../types/salesAgent';

const fromCsv = (v: string) =>
  v
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);

export function SettingsTab({ onChange }: { onChange: () => void }) {
  const sessions = useSessionsQuery().data ?? [];
  const [cfg, setCfg] = useState<SalesAgentConfig | null>(null);
  const [channels, setChannels] = useState<SalesChannelName[]>([]);
  const [smtp, setSmtp] = useState<Array<{ id: string; name: string; type: string }>>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // Templates belong to the number the server has saved, not to one just picked in the form.
  const [savedNumber, setSavedNumber] = useState('');
  const [templates, setTemplates] = useState<SalesTemplateOption[] | null>(null);
  const [templatesError, setTemplatesError] = useState<string | null>(null);

  useEffect(() => {
    if (!savedNumber) return;
    salesAgentApi
      .whatsappTemplates()
      .then(res => {
        // First messages can fill a text header, never an image, video or document one.
        const usable = res.templates.filter(t => ['NONE', 'TEXT'].includes(t.headerFormat));
        setTemplates(res.needed ? usable : null);
        setTemplatesError(null);
      })
      .catch((err: Error) => {
        setTemplates(null);
        setTemplatesError(err.message);
      });
  }, [savedNumber]);

  useEffect(() => {
    salesAgentApi
      .getConfig()
      .then(res => {
        setCfg(res.config);
        setSavedNumber(res.config.whatsapp.sessionId);
        setChannels(res.channels);
        if (res.channels.includes('email')) {
          integrationApi
            .list()
            .then(list =>
              setSmtp(
                (list as Array<{ id: string; name: string; type: string }>)
                  .filter(i => i.type === 'email_smtp' || i.type === 'google_gmail')
                  .map(i => ({ id: i.id, name: i.name, type: i.type })),
              ),
            )
            .catch(() => setSmtp([]));
        }
      })
      .catch((err: Error) => setError(err.message));
  }, []);

  if (!cfg) return <p className="sa-help">{error ?? 'Loading settings…'}</p>;

  const set = <K extends keyof SalesAgentConfig>(key: K, patch: Partial<SalesAgentConfig[K]>) =>
    setCfg({ ...cfg, [key]: { ...(cfg[key] as object), ...patch } });

  const save = async () => {
    if (cfg.whatsapp.template?.params.some(v => !v.trim())) {
      setNotice(null);
      setError('Fill every value of the message template, or choose no template.');
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const { enabled, persona, product, icp, whatsapp, email, schedule } = cfg;
      const saved = await salesAgentApi.updateConfig({ enabled, persona, product, icp, whatsapp, email, schedule });
      setCfg(saved);
      setSavedNumber(saved.whatsapp.sessionId);
      setNotice('Saved.');
      onChange();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save');
    } finally {
      setSaving(false);
    }
  };

  const toggleApproval = async (requireApproval: boolean) => {
    let confirm: string | undefined;
    if (!requireApproval) {
      confirm =
        window.prompt(
          'Autopilot sends messages without your approval (still within limits, quiet hours and opt-outs). Type "autopilot" to confirm.',
        ) ?? '';
      if (confirm !== 'autopilot') return;
    }
    try {
      setCfg(await salesAgentApi.updateConfig({ requireApproval, confirm }));
      onChange();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not change mode');
    }
  };

  return (
    <section className="sa-panel sa-form">
      <fieldset>
        <legend>Agent</legend>
        <label className="sa-check">
          <input type="checkbox" checked={cfg.enabled} onChange={e => setCfg({ ...cfg, enabled: e.target.checked })} />
          Run the agent on its own every {cfg.schedule.heartbeatMinutes} minutes
        </label>
        <label className="sa-check">
          <input type="checkbox" checked={cfg.requireApproval} onChange={e => void toggleApproval(e.target.checked)} />
          Every message waits for my approval (recommended)
        </label>
      </fieldset>

      <fieldset>
        <legend>Who the agent is</legend>
        <div className="sa-grid">
          <Text label="Your name" value={cfg.persona.name} onChange={name => set('persona', { name })} />
          <Text label="Company" value={cfg.persona.company} onChange={company => set('persona', { company })} />
          <Text label="Role" value={cfg.persona.role} onChange={role => set('persona', { role })} />
          <Text label="Tone" value={cfg.persona.tone} onChange={tone => set('persona', { tone })} />
          <Text label="Your website" value={cfg.persona.website} onChange={website => set('persona', { website })} />
        </div>
      </fieldset>

      <fieldset>
        <legend>What you sell</legend>
        <div className="sa-grid">
          <Text label="Product name" value={cfg.product.name} onChange={name => set('product', { name })} />
          <Text label="Pricing" value={cfg.product.pricing} onChange={pricing => set('product', { pricing })} />
          <Text label="Goal" value={cfg.product.goal} onChange={goal => set('product', { goal })} />
          <Text label="Booking link" value={cfg.product.bookingUrl} onChange={bookingUrl => set('product', { bookingUrl })} />
        </div>
        <label>
          Description
          <textarea
            className="input"
            rows={3}
            value={cfg.product.description}
            onChange={e => set('product', { description: e.target.value })}
          />
        </label>
        <ListText
          label="Key benefits (comma separated)"
          value={cfg.product.benefits}
          onChange={benefits => set('product', { benefits })}
        />
      </fieldset>

      <fieldset>
        <legend>Who to target</legend>
        <div className="sa-grid">
          <ListText label="Industries" value={cfg.icp.industries} onChange={industries => set('icp', { industries })} />
          <ListText label="Buyer titles" value={cfg.icp.titles} onChange={titles => set('icp', { titles })} />
          <ListText label="Places" value={cfg.icp.geography} onChange={geography => set('icp', { geography })} />
        </div>
      </fieldset>

      <fieldset>
        <legend>WhatsApp</legend>
        <label className="sa-check">
          <input
            type="checkbox"
            checked={cfg.whatsapp.enabled}
            onChange={e => set('whatsapp', { enabled: e.target.checked })}
          />
          Reach prospects on WhatsApp
        </label>
        <div className="sa-grid">
          <label>
            Send from number
            <select
              className="input"
              value={cfg.whatsapp.sessionId}
              onChange={e => set('whatsapp', { sessionId: e.target.value })}
            >
              <option value="">Choose a session</option>
              {sessions.map(s => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.status})
                </option>
              ))}
            </select>
          </label>
          <Num label="Max messages a day" value={cfg.whatsapp.maxDailySends} onChange={maxDailySends => set('whatsapp', { maxDailySends })} />
          <Text
            label="Country code for local numbers"
            value={cfg.whatsapp.defaultCountryCode}
            onChange={defaultCountryCode => set('whatsapp', { defaultCountryCode })}
          />
          <Text label="Opt-out line" value={cfg.whatsapp.optOutLine} onChange={optOutLine => set('whatsapp', { optOutLine })} />
        </div>
        {cfg.whatsapp.sessionId && cfg.whatsapp.sessionId === savedNumber ? (
          <>
            {templates && (
              <TemplatePicker
                templates={templates}
                value={cfg.whatsapp.template ?? null}
                onChange={template => set('whatsapp', { template })}
              />
            )}
            {templatesError && <p className="sa-help">Templates of this number could not be read: {templatesError}</p>}
          </>
        ) : (
          cfg.whatsapp.sessionId && (
            <p className="sa-help">Save the settings to see whether this number needs a message template.</p>
          )
        )}
        <p className="sa-help">
          Keep the daily number low (10 to 30) on a new number: many cold messages a day can get a WhatsApp number banned.
        </p>
      </fieldset>

      {channels.includes('email') ? (
        <fieldset>
          <legend>Email</legend>
          <label className="sa-check">
            <input type="checkbox" checked={cfg.email.enabled} onChange={e => set('email', { enabled: e.target.checked })} />
            Reach prospects by email (used when there is no WhatsApp number)
          </label>
          <div className="sa-grid">
            <label>
              Send from (Google or SMTP account)
              <select
                className="input"
                value={cfg.email.integrationId}
                onChange={e => set('email', { integrationId: e.target.value })}
              >
                <option value="">Choose an email integration</option>
                {smtp.map(i => (
                  <option key={i.id} value={i.id}>
                    {i.name} ({i.type === 'google_gmail' ? 'Google' : 'SMTP'})
                  </option>
                ))}
              </select>
            </label>
            <Text label="IMAP host (replies)" value={cfg.email.imapHost} onChange={imapHost => set('email', { imapHost })} />
            <Num label="IMAP port" value={cfg.email.imapPort} onChange={imapPort => set('email', { imapPort })} />
            <Num label="Max emails a day" value={cfg.email.maxDailySends} onChange={maxDailySends => set('email', { maxDailySends })} />
            <Text label="Opt-out line" value={cfg.email.optOutLine} onChange={optOutLine => set('email', { optOutLine })} />
            <Text label="Postal address" value={cfg.email.postalAddress} onChange={postalAddress => set('email', { postalAddress })} />
          </div>
          <p className="sa-help">
            Connect a Google account (Gmail) or add an SMTP account under Integrations first. With SMTP, replies are read
            over IMAP with the same login. With Google, replies are not read automatically: check the inbox yourself, and
            mark people who say no under Prospects. Every email also carries an unsubscribe link when this server has a
            public address (BASE_URL).
          </p>
        </fieldset>
      ) : (
        <p className="sa-help">Email is switched off on this server (SALES_AGENT_EMAIL_ENABLED=false).</p>
      )}

      <fieldset>
        <legend>Schedule</legend>
        <div className="sa-grid">
          <Num
            label="Run every (minutes)"
            value={cfg.schedule.heartbeatMinutes}
            onChange={heartbeatMinutes => set('schedule', { heartbeatMinutes })}
          />
          <Text label="Quiet from" value={cfg.schedule.quietStart} onChange={quietStart => set('schedule', { quietStart })} />
          <Text label="Quiet until" value={cfg.schedule.quietEnd} onChange={quietEnd => set('schedule', { quietEnd })} />
          <label>
            Timezone
            <select
              className="input"
              value={cfg.schedule.timezone}
              onChange={e => set('schedule', { timezone: e.target.value })}
            >
              {/* The saved one stays listed: browsers may know it under another name. */}
              {[...new Set([cfg.schedule.timezone, 'Asia/Kolkata', ...Intl.supportedValuesOf('timeZone')])].map(z => (
                <option key={z}>{z}</option>
              ))}
            </select>
          </label>
        </div>
      </fieldset>

      {error && (
        <p className="sa-error" role="alert">
          {error}
        </p>
      )}
      {notice && <p className="sa-notice">{notice}</p>}
      <div>
        <button className="btn btn-primary" disabled={saving} onClick={save}>
          <Save size={14} /> {saving ? 'Saving…' : 'Save settings'}
        </button>
      </div>
    </section>
  );
}

type Template = { name: string; language: string; params: string[] };

/** Official Cloud API numbers may open a chat only with an approved template. */
function TemplatePicker({
  templates,
  value,
  onChange,
}: {
  templates: SalesTemplateOption[];
  value: Template | null;
  onChange: (v: Template | null) => void;
}) {
  const key = (t: { name: string; language: string }) => `${t.name}/${t.language}`;
  const chosen = value ? templates.find(t => key(t) === key(value)) : undefined;
  return (
    <div className="sa-grid">
      <label>
        Template for first messages (this number needs one)
        <select
          className="input"
          value={value ? key(value) : ''}
          onChange={e => {
            const t = templates.find(x => key(x) === e.target.value);
            onChange(t ? { name: t.name, language: t.language, params: t.vars.map((_, i) => (i ? '' : '{{name}}')) } : null);
          }}
        >
          <option value="">{templates.length ? 'Choose a template' : 'No approved template without an image or file'}</option>
          {value && !chosen && <option value={key(value)}>{value.name} (no longer approved)</option>}
          {templates.map(t => (
            <option key={key(t)} value={key(t)}>
              {t.name} ({t.language})
            </option>
          ))}
        </select>
      </label>
      {value &&
        chosen?.vars.map((v, i) => (
          <Text
            key={v}
            label={`Value for {{${v}}} ({{name}} is the lead's name)`}
            value={value.params[i] ?? ''}
            onChange={text => onChange({ ...value, params: chosen.vars.map((_, j) => (j === i ? text : (value.params[j] ?? ''))) })}
          />
        ))}
      {chosen && <p className="sa-help">{chosen.body}</p>}
    </div>
  );
}

function Text({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label>
      {label}
      <input className="input" value={value} onChange={e => onChange(e.target.value)} />
    </label>
  );
}

/** A comma separated list. It shows the text as typed: built from the parsed list, a typed space or comma would vanish. */
function ListText({ label, value, onChange }: { label: string; value: string[]; onChange: (v: string[]) => void }) {
  const [text, setText] = useState(value.join(', '));
  return (
    <Text
      label={label}
      value={text}
      onChange={v => {
        setText(v);
        onChange(fromCsv(v));
      }}
    />
  );
}

function Num({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  return (
    <label>
      {label}
      <input className="input" type="number" min={0} value={value} onChange={e => onChange(Number(e.target.value))} />
    </label>
  );
}
