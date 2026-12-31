import { cloneElement, useEffect, useId, useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Loader2, Save } from 'lucide-react';
import {
  aiCallingApi,
  sessionApi,
  type AiCallingSetup,
  type Session,
  type SimPhoneDevice,
  type VoiceAgent,
} from '../../services/api';
import { useToast } from '../Toast';
import { AgentPicker } from './AgentPicker';
import { errorText, label, panel, simLabel } from './callMeta';
import { RecordedVoice } from './RecordedVoice';
import { ScriptWriter } from './ScriptWriter';

// Voice labels live in the locale files under aiCalling.agent.voices.<id>.
const GUJARATI_VOICES = ['pooja_gu_customer', 'pooja_gu_conversational', 'bhavik_gu_conversation'];
const HINDI_VOICES = [
  'ritu_hi_customer_warm',
  'ritu_hi_customer',
  'aparna_hi_customer',
  'aarti_hi_customer',
  'shubh_hi_customer',
  'amit_hi_conversational',
];

const TIMEZONES = ['Asia/Kolkata', 'Asia/Dubai', 'Europe/London', 'America/New_York', 'Asia/Singapore'];

/** Voice options, plus the saved one if it is not in the list, so it is never silently replaced. */
function voiceOptions(list: string[], current: string, t: TFunction) {
  const all = list.includes(current) || !current ? list : [...list, current];
  return all.map(id => (
    <option key={id} value={id}>
      {t(`aiCalling.agent.voices.${id}`, id)}
    </option>
  ));
}

/** One control with its label and hint linked to it, so a screen reader says what the control is for. */
function Field({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: ReactElement<{ id?: string; 'aria-describedby'?: string }>;
}) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} style={label}>
        {title}
      </label>
      {cloneElement(children, { id, 'aria-describedby': hint ? `${id}-hint` : undefined })}
      {hint && (
        <div id={`${id}-hint`} style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
          {hint}
        </div>
      )}
    </div>
  );
}

// The server rejects unknown fields, so only these are sent (never ids or timestamps).
const EDITABLE: (keyof VoiceAgent)[] = [
  'name',
  'personaName',
  'companyName',
  'greeting',
  'script',
  'verifiedLeadCriteria',
  'defaultLanguage',
  'gujaratiVoice',
  'hindiVoice',
  'pace',
  'model',
  'maxCallSeconds',
  'concurrency',
  'maxAttempts',
  'retryAfterMinutes',
  'callingStart',
  'callingEnd',
  'callingTimezone',
  'whatsappFollowup',
  'whatsappMessage',
  'whatsappSessionId',
  'simPhoneId',
  'simSlot',
  'incomingMode',
  'incomingAfterSeconds',
  'incomingHours',
  'incomingGreeting',
];

// The server refuses text longer than this (VoiceAgentDto), so the form stops there too.
const MAX_LENGTH = {
  name: 100,
  personaName: 60,
  companyName: 120,
  greeting: 1000,
  script: 8000,
  verifiedLeadCriteria: 2000,
  model: 80,
  whatsappMessage: 1000,
  incomingGreeting: 1000,
} as const;
const REQUIRED = ['name', 'personaName', 'companyName', 'greeting', 'script', 'verifiedLeadCriteria', 'model'] as const;
const editable = (form: VoiceAgent) => Object.fromEntries(EDITABLE.map(key => [key, form[key]])) as Partial<VoiceAgent>;
/** Whole numbers only: the server refuses 1.5 calls at a time. */
const whole = (value: string) => Math.round(Number(value));

const grid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 14 } as const;
const full = { width: '100%' } as const;

/** How the agent introduces itself, what it is after, and when and how it calls. */
export function AgentTab({
  agents,
  agent,
  onPick,
  overrides = {},
  phones = [],
  onSaved,
}: {
  agents: VoiceAgent[];
  agent: VoiceAgent;
  onPick: (id: string) => void;
  /** What the global settings decide instead of this agent; those fields are shown but cannot be changed here. */
  overrides?: AiCallingSetup['agentOverrides'];
  /** Paired phones, whose SIM can place the calls. */
  phones?: SimPhoneDevice[];
  onSaved: (a: VoiceAgent) => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const [form, setForm] = useState<VoiceAgent>(agent);
  const [saving, setSaving] = useState(false);
  const [sessions, setSessions] = useState<Session[]>([]);
  // A recorded voice is saved at once: what else was typed here stays, unsaved.
  const onlyVoice = useRef(false);
  useEffect(() => {
    const keep = onlyVoice.current;
    onlyVoice.current = false;
    setForm(typed => (keep ? { ...agent, ...editable(typed) } : agent));
  }, [agent]);
  useEffect(() => {
    sessionApi
      .list()
      .then(setSessions)
      .catch(() => undefined);
  }, []);

  const set = <K extends keyof VoiceAgent>(key: K, value: VoiceAgent[K]) =>
    setForm(prev => ({ ...prev, [key]: value }));
  const dirty = JSON.stringify(form) !== JSON.stringify(agent);
  const timeError =
    form.callingStart >= form.callingEnd || form.callingStart < '09:00' || form.callingEnd > '21:00'
      ? t('aiCalling.agent.timeError')
      : null;

  const recorded = form.recordingSeconds != null;
  const phone = phones.find(p => p.id === form.simPhoneId);
  const phoneTrouble =
    phone &&
    (!phone.online ? 'phoneOffline' : !phone.canControlCalls ? 'callsOff' : !phone.canCarrySound ? 'soundOff' : null);

  const missing = REQUIRED.some(key => !String(form[key] ?? '').trim());

  const setGlobally = (value?: string) =>
    value && t('aiCalling.agent.setGlobally', { value: t(`aiCalling.agent.voices.${value}`, value) });

  const save = async () => {
    if (timeError || missing) return;
    setSaving(true);
    try {
      const saved = await aiCallingApi.updateAgent(form.id, editable(form));
      onSaved(saved);
      toast.success(t('aiCalling.agent.saved'));
    } catch (err) {
      toast.error(errorText(err, t('aiCalling.agent.saveFailed')));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <AgentPicker
        agents={agents}
        value={agent.id}
        disabled={saving}
        onPick={id => {
          if (!dirty || window.confirm(t('aiCalling.agent.discard'))) onPick(id);
        }}
      />
      <div style={panel}>
        <div style={{ fontWeight: 700, marginBottom: 12 }}>{t('aiCalling.agent.how')}</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 18 }}>
          <div>
            <Field
              title={t('aiCalling.agent.from')}
              hint={form.simPhoneId ? t('aiCalling.agent.simRules') : t('aiCalling.agent.fromHint')}
            >
              <select
                className="input"
                style={full}
                value={form.simPhoneId ? `${form.simPhoneId}/${form.simSlot ?? ''}` : ''}
                onChange={e => {
                  const [id, slot] = e.target.value.split('/');
                  set('simPhoneId', id || null);
                  set('simSlot', slot ? Number(slot) : null);
                }}
              >
                <option value="">{t('aiCalling.agent.phoneCompany')}</option>
                {phones.flatMap(p =>
                  [null, ...p.sims.map(s => s.slot)].map(slot => (
                    <option key={`${p.id}/${slot}`} value={`${p.id}/${slot ?? ''}`}>
                      {slot === null ? `${p.name} · ${t('simPhone.simAuto')}` : simLabel(p, slot)}
                    </option>
                  )),
                )}
                {form.simPhoneId && !phone?.sims.some(s => s.slot === form.simSlot) && form.simSlot != null && (
                  <option value={`${form.simPhoneId}/${form.simSlot}`}>
                    {phone ? `${phone.name} · SIM ${form.simSlot + 1}` : t('aiCalling.agent.unknownPhone')}
                  </option>
                )}
                {form.simPhoneId && !phone && form.simSlot == null && (
                  <option value={`${form.simPhoneId}/`}>{t('aiCalling.agent.unknownPhone')}</option>
                )}
              </select>
            </Field>
            {phoneTrouble && (
              <div role="alert" style={{ fontSize: 12.5, color: '#f59e0b', marginTop: 6 }}>
                {t(`simPhone.${phoneTrouble}`)}
              </div>
            )}
            {form.simPhoneId && (
              <div style={{ display: 'grid', gap: 10, marginTop: 14 }}>
                <Field title={t('aiCalling.agent.incoming')} hint={t('aiCalling.agent.incomingHint')}>
                  <select
                    className="input"
                    style={full}
                    value={form.incomingMode ?? 'off'}
                    onChange={e => set('incomingMode', e.target.value as VoiceAgent['incomingMode'])}
                  >
                    <option value="off">{t('aiCalling.agent.incomingOff')}</option>
                    <option value="missed">{t('aiCalling.agent.incomingMissed')}</option>
                    <option value="all">{t('aiCalling.agent.incomingAll')}</option>
                    <option value="unknown">{t('aiCalling.agent.incomingUnknown')}</option>
                  </select>
                </Field>
                {form.incomingMode && form.incomingMode !== 'off' && (
                  <>
                    {form.incomingMode === 'missed' && (
                      <Field title={t('aiCalling.agent.incomingAfter')}>
                        <input
                          className="input"
                          type="number"
                          min={5}
                          max={60}
                          style={full}
                          value={form.incomingAfterSeconds ?? 20}
                          onChange={e => set('incomingAfterSeconds', Math.min(60, Math.max(5, whole(e.target.value))))}
                        />
                      </Field>
                    )}
                    <Field title={t('aiCalling.agent.incomingWhen')}>
                      <select
                        className="input"
                        style={full}
                        value={form.incomingHours ?? 'always'}
                        onChange={e => set('incomingHours', e.target.value as VoiceAgent['incomingHours'])}
                      >
                        <option value="always">{t('aiCalling.agent.incomingAlways')}</option>
                        <option value="agent">{t('aiCalling.agent.incomingInHours')}</option>
                      </select>
                    </Field>
                    <Field
                      title={t('aiCalling.agent.incomingGreeting')}
                      hint={t('aiCalling.agent.incomingGreetingHint')}
                    >
                      <textarea
                        className="input"
                        rows={2}
                        style={full}
                        value={form.incomingGreeting ?? ''}
                        maxLength={MAX_LENGTH.incomingGreeting}
                        onChange={e => set('incomingGreeting', e.target.value || null)}
                      />
                    </Field>
                  </>
                )}
              </div>
            )}
          </div>
          <div role="group" aria-label={t('aiCalling.agent.speaks')}>
            <div style={label}>{t('aiCalling.agent.speaks')}</div>
            <RecordedVoice
              key={agent.id}
              agent={agent}
              onSaved={saved => {
                onlyVoice.current = true;
                onSaved(saved);
              }}
            />
          </div>
        </div>
      </div>

      <div style={panel}>
        <div style={{ fontWeight: 700, marginBottom: 12 }}>{t('aiCalling.agent.who')}</div>
        <div style={grid}>
          <Field title={t('aiCalling.agent.name')} hint={t('aiCalling.agent.nameHint')}>
            <input
              className="input"
              style={full}
              value={form.name}
              maxLength={MAX_LENGTH.name}
              onChange={e => set('name', e.target.value)}
            />
          </Field>
          <Field title={t('aiCalling.agent.persona')} hint={t('aiCalling.agent.personaHint')}>
            <input
              className="input"
              style={full}
              value={form.personaName}
              maxLength={MAX_LENGTH.personaName}
              onChange={e => set('personaName', e.target.value)}
            />
          </Field>
          <Field title={t('aiCalling.agent.company')}>
            <input
              className="input"
              style={full}
              value={form.companyName}
              maxLength={MAX_LENGTH.companyName}
              onChange={e => set('companyName', e.target.value)}
            />
          </Field>
          <Field title={t('aiCalling.agent.language')} hint={t('aiCalling.agent.languageHint')}>
            <select
              className="input"
              style={full}
              value={form.defaultLanguage}
              onChange={e => set('defaultLanguage', e.target.value as VoiceAgent['defaultLanguage'])}
            >
              <option value="gu-IN">{t('aiCalling.language.gu')}</option>
              <option value="hi-IN">{t('aiCalling.language.hi')}</option>
            </select>
          </Field>
        </div>
        {!recorded && (
          <div style={{ marginTop: 14 }}>
            <Field title={t('aiCalling.agent.greeting')} hint={t('aiCalling.agent.greetingHint')}>
              <textarea
                className="input"
                rows={3}
                style={full}
                value={form.greeting}
                maxLength={MAX_LENGTH.greeting}
                onChange={e => set('greeting', e.target.value)}
              />
            </Field>
          </div>
        )}
      </div>

      <div style={panel}>
        <div style={{ fontWeight: 700, marginBottom: 12 }}>{t('aiCalling.agent.what')}</div>
        <ScriptWriter
          agent={form}
          onDraft={draft =>
            setForm(prev => ({
              ...prev,
              script: draft.script,
              greeting: draft.greeting || prev.greeting,
              verifiedLeadCriteria: draft.verifiedLeadCriteria || prev.verifiedLeadCriteria,
            }))
          }
        />
        <Field title={t('aiCalling.agent.script')} hint={t('aiCalling.agent.scriptHint')}>
          <textarea
            className="input"
            rows={10}
            style={full}
            value={form.script}
            maxLength={MAX_LENGTH.script}
            onChange={e => set('script', e.target.value)}
          />
        </Field>
        <div style={{ marginTop: 14 }}>
          <Field title={t('aiCalling.agent.criteria')}>
            <textarea
              className="input"
              rows={3}
              style={full}
              value={form.verifiedLeadCriteria}
              maxLength={MAX_LENGTH.verifiedLeadCriteria}
              onChange={e => set('verifiedLeadCriteria', e.target.value)}
            />
          </Field>
        </div>
      </div>

      <div style={{ ...panel, display: recorded ? 'none' : undefined }}>
        <div style={{ fontWeight: 700, marginBottom: 12 }}>{t('aiCalling.agent.voice')}</div>
        <div style={grid}>
          <Field title={t('aiCalling.agent.gujaratiVoice')} hint={setGlobally(overrides.gujaratiVoice)}>
            <select
              className="input"
              style={full}
              value={form.gujaratiVoice}
              disabled={Boolean(overrides.gujaratiVoice)}
              onChange={e => set('gujaratiVoice', e.target.value)}
            >
              {voiceOptions(GUJARATI_VOICES, form.gujaratiVoice, t)}
            </select>
          </Field>
          <Field title={t('aiCalling.agent.hindiVoice')} hint={setGlobally(overrides.hindiVoice)}>
            <select
              className="input"
              style={full}
              value={form.hindiVoice}
              disabled={Boolean(overrides.hindiVoice)}
              onChange={e => set('hindiVoice', e.target.value)}
            >
              {voiceOptions(HINDI_VOICES, form.hindiVoice, t)}
            </select>
          </Field>
          <Field title={t('aiCalling.agent.pace', { pace: form.pace.toFixed(2) })}>
            <input
              type="range"
              min={0.8}
              max={1.3}
              step={0.05}
              value={form.pace}
              onChange={e => set('pace', Number(e.target.value))}
              style={full}
            />
          </Field>
          <Field
            title={t('aiCalling.agent.model')}
            hint={setGlobally(overrides.model) ?? t('aiCalling.agent.modelHint')}
          >
            <input
              className="input"
              style={full}
              value={form.model}
              maxLength={MAX_LENGTH.model}
              disabled={Boolean(overrides.model)}
              placeholder="openai/gpt-oss-120b"
              onChange={e => set('model', e.target.value)}
            />
          </Field>
        </div>
      </div>

      <div style={panel}>
        <div style={{ fontWeight: 700, marginBottom: 12 }}>{t('aiCalling.agent.rules')}</div>
        <div style={grid}>
          <div role="group" aria-label={t('aiCalling.agent.callBetween')}>
            <div style={label}>{t('aiCalling.agent.callBetween')}</div>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <input
                type="time"
                className="input"
                aria-label={t('aiCalling.agent.callFrom')}
                value={form.callingStart}
                onChange={e => set('callingStart', e.target.value)}
              />
              <span>{t('aiCalling.agent.and')}</span>
              <input
                type="time"
                className="input"
                aria-label={t('aiCalling.agent.callUntil')}
                value={form.callingEnd}
                onChange={e => set('callingEnd', e.target.value)}
              />
            </div>
            {timeError && (
              <div role="alert" style={{ fontSize: 12, color: '#ef4444', marginTop: 4 }}>
                {timeError}
              </div>
            )}
          </div>
          <Field title={t('aiCalling.agent.timezone')} hint={t('aiCalling.agent.timezoneHint')}>
            <input
              className="input"
              style={full}
              list="ai-calling-timezones"
              value={form.callingTimezone}
              onChange={e => set('callingTimezone', e.target.value)}
            />
          </Field>
          <datalist id="ai-calling-timezones">
            {TIMEZONES.map(zone => (
              <option key={zone} value={zone} />
            ))}
          </datalist>
          <Field
            title={t('aiCalling.agent.concurrency')}
            hint={t(form.simPhoneId ? 'aiCalling.agent.oneAtATime' : 'aiCalling.agent.concurrencyHint')}
          >
            <input
              type="number"
              min={1}
              max={10}
              className="input"
              style={full}
              value={form.simPhoneId ? 1 : form.concurrency}
              disabled={Boolean(form.simPhoneId)}
              onChange={e => set('concurrency', whole(e.target.value))}
            />
          </Field>
          <Field
            title={t('aiCalling.agent.attempts')}
            hint={t('aiCalling.agent.attemptsHint', { minutes: form.retryAfterMinutes })}
          >
            <input
              type="number"
              min={1}
              max={5}
              className="input"
              style={full}
              value={form.maxAttempts}
              onChange={e => set('maxAttempts', whole(e.target.value))}
            />
          </Field>
          <Field title={t('aiCalling.agent.retryAfter')} hint={t('aiCalling.agent.retryAfterHint')}>
            <input
              type="number"
              min={5}
              max={1440}
              className="input"
              style={full}
              value={form.retryAfterMinutes}
              onChange={e => set('retryAfterMinutes', whole(e.target.value))}
            />
          </Field>
          <Field title={t('aiCalling.agent.maxCall')}>
            <input
              type="number"
              min={1}
              max={15}
              className="input"
              style={full}
              value={Math.round(form.maxCallSeconds / 60)}
              onChange={e => set('maxCallSeconds', Math.round(Number(e.target.value) * 60))}
            />
          </Field>
        </div>
      </div>

      <div style={panel}>
        <div style={{ fontWeight: 700, marginBottom: 12 }}>{t('aiCalling.agent.whatsapp')}</div>
        <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13.5, marginBottom: 10 }}>
          <input
            type="checkbox"
            checked={form.whatsappFollowup}
            onChange={e => set('whatsappFollowup', e.target.checked)}
          />
          {t('aiCalling.agent.whatsappAuto')}
        </label>
        {(form.whatsappFollowup || form.whatsappSessionId) && (
          <div style={{ marginBottom: 12, maxWidth: 360 }}>
            <Field title={t('aiCalling.agent.sendFrom')}>
              <select
                className="input"
                style={full}
                value={form.whatsappSessionId ?? ''}
                onChange={e => set('whatsappSessionId', e.target.value || null)}
              >
                <option value="">{t('aiCalling.agent.firstConnected')}</option>
                {form.whatsappSessionId && !sessions.some(s => s.id === form.whatsappSessionId) && (
                  <option value={form.whatsappSessionId}>{form.whatsappSessionId}</option>
                )}
                {sessions.map(s => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                    {s.phone ? ` (${s.phone})` : ''}
                    {s.status !== 'ready' ? ` — ${t('aiCalling.agent.notConnected')}` : ''}
                  </option>
                ))}
              </select>
            </Field>
          </div>
        )}
        <Field title={t('aiCalling.agent.message')} hint={t('aiCalling.agent.messageHint')}>
          <textarea
            className="input"
            rows={3}
            style={full}
            value={form.whatsappMessage ?? ''}
            maxLength={MAX_LENGTH.whatsappMessage}
            onChange={e => set('whatsappMessage', e.target.value)}
          />
        </Field>
      </div>

      <div style={{ position: 'sticky', bottom: 0, padding: '10px 0', background: 'var(--bg-primary)' }}>
        {missing && (
          <div role="alert" style={{ fontSize: 12, color: '#ef4444', marginBottom: 6 }}>
            {t('aiCalling.agent.missingError')}
          </div>
        )}
        <button
          className="btn-primary"
          onClick={() => void save()}
          disabled={saving || !dirty || !!timeError || missing}
        >
          {saving ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />}{' '}
          {dirty ? t('aiCalling.agent.saveChanges') : t('aiCalling.agent.savedState')}
        </button>
      </div>
    </div>
  );
}
