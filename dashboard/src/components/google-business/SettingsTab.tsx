import { useCallback, useEffect, useState } from 'react';
import { ExternalLink, Save } from 'lucide-react';
import { googleApi, googleBusinessApi } from '../../services/api';
import { useSessionsQuery } from '../../hooks/queries';
import { useRole } from '../../hooks/useRole';
import { useMt } from '../../i18n/marketing';
import type { Mt } from '../../i18n/plainMt';
import type { GbpConfig } from '../../types/googleBusiness';
import { canManageOwnBusiness } from '../../utils/features';
import { LoadError } from '../LoadError';
import { LocationPicker } from './LocationPicker';

/** Server states of a Google connection, shown only when it is not connected. */
const connectionStatus = (status: string, mt: Mt) =>
  ({ disconnected: mt('disconnected'), error: mt('error'), pending: mt('pending') })[status] ?? status;

export function SettingsTab({ onChange }: { onChange: () => void }) {
  const mt = useMt();
  const { role, allowedFeatures } = useRole();
  const canSave = canManageOwnBusiness(role, allowedFeatures);
  const { data: sessions = [], isError: sessionsFailed, refetch: reloadSessions } = useSessionsQuery();
  const [cfg, setCfg] = useState<GbpConfig | null>(null);
  const [connections, setConnections] = useState<Array<{ id: string; name: string; status: string }>>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(() => {
    googleBusinessApi
      .getConfig()
      .then(res => {
        setLoadError(null);
        setConnections(res.connections);
        // One connection and none chosen yet: pick it, so the account list loads straight away.
        const only = res.connections.length === 1 ? res.connections[0].id : '';
        setCfg({ ...res.config, integrationId: res.config.integrationId || only });
      })
      .catch((err: Error) => setLoadError(err.message));
  }, []);
  useEffect(load, [load]);

  if (!cfg)
    return loadError !== null ? (
      <LoadError message={mt('Could not load the settings: {{reason}}', { reason: loadError })} onRetry={load} />
    ) : (
      <p className="sa-help">{mt('Loading settings…')}</p>
    );
  // On the newest settings: the location list answers late and must not undo what was typed meanwhile.
  const set = (patch: Partial<GbpConfig>) => setCfg(now => now && { ...now, ...patch });

  const connect = async () => {
    try {
      const { url } = await googleApi.start({ services: ['business'] });
      window.location.href = url;
    } catch (err) {
      setError(err instanceof Error ? err.message : mt('Could not start Google sign-in'));
    }
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      // The server only reads the settings fields; id and sync status are ignored.
      setCfg(await googleBusinessApi.updateConfig(cfg));
      setNotice(mt('Saved.'));
      onChange();
    } catch (err) {
      setError(err instanceof Error ? err.message : mt('Could not save'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="sa-panel sa-form">
      {!canSave && <p className="sa-help">{mt('Only an admin can change these settings.')}</p>}
      <fieldset>
        <legend>{mt('Google account')}</legend>
        {connections.length > 0 && (
          <label>
            {mt('Connection')}
            <select
              className="input"
              value={cfg.integrationId}
              onChange={e => set({ integrationId: e.target.value, accountName: '', locations: [] })}
            >
              <option value="">{mt('Choose…')}</option>
              {connections.map(c => (
                <option key={c.id} value={c.id}>
                  {c.name} {c.status !== 'connected' ? `(${connectionStatus(c.status, mt)})` : ''}
                </option>
              ))}
            </select>
          </label>
        )}
        {canSave && (
          <div className="sa-inline">
            <button type="button" className="btn btn-secondary" onClick={() => void connect()}>
              <ExternalLink size={14} />{' '}
              {connections.length ? mt('Connect another Google account') : mt('Connect with Google')}
            </button>
            <span className="sa-help">{mt('Use the Google account that owns or manages your Business Profile.')}</span>
          </div>
        )}
        {canSave && cfg.integrationId && (
          <LocationPicker
            key={cfg.integrationId}
            integrationId={cfg.integrationId}
            accountName={cfg.accountName}
            locations={cfg.locations}
            onChange={(accountName, locations) => set({ accountName, locations })}
          />
        )}
      </fieldset>

      <fieldset>
        <legend>{mt('Automation')}</legend>
        <label className="sa-check">
          <input type="checkbox" checked={cfg.enabled} onChange={e => set({ enabled: e.target.checked })} />
          {mt('Check for new reviews every')}
          <input
            className="input"
            type="number"
            min={10}
            max={1440}
            style={{ width: 80 }}
            aria-label={mt('Minutes between checks')}
            value={cfg.syncMinutes}
            onChange={e => set({ syncMinutes: Number(e.target.value) })}
          />
          {mt('minutes')}
        </label>
        <label className="sa-check">
          <input type="checkbox" checked={cfg.autoDraft} onChange={e => set({ autoDraft: e.target.checked })} />
          {mt('Draft an AI reply for every new review')}
        </label>
        <label>
          {mt('Publish replies without my approval for')}
          <select
            className="input"
            value={cfg.autoPublishMinStars}
            onChange={e => set({ autoPublishMinStars: Number(e.target.value) })}
          >
            <option value={0}>{mt('No reviews (I approve every reply)')}</option>
            <option value={5}>{mt('5-star reviews')}</option>
            <option value={4}>{mt('4 and 5-star reviews')}</option>
            <option value={3}>{mt('3 stars and up')}</option>
            <option value={1}>{mt('All reviews (not recommended)')}</option>
          </select>
        </label>
        {cfg.autoPublishMinStars > 0 && (
          <label className="sa-check">
            <input
              type="checkbox"
              checked={cfg.autoPublishRequiresText}
              onChange={e => set({ autoPublishRequiresText: e.target.checked })}
            />
            {mt('Only when the review has written text')}
          </label>
        )}
      </fieldset>

      <fieldset>
        <legend>{mt('How replies sound')}</legend>
        <div className="sa-grid">
          <label>
            {mt('Tone')}
            <input className="input" value={cfg.tone} onChange={e => set({ tone: e.target.value })} />
          </label>
          <label>
            {mt('Signature')}
            <input
              className="input"
              placeholder={mt('e.g. Team Sharma Sweets')}
              value={cfg.signature}
              onChange={e => set({ signature: e.target.value })}
            />
          </label>
        </div>
        <label>
          {mt('About your business (the AI only uses these facts)')}
          <textarea
            className="input"
            rows={4}
            placeholder={mt('What you sell, opening hours, how an unhappy customer can reach you (phone or email)…')}
            value={cfg.instructions}
            onChange={e => set({ instructions: e.target.value })}
          />
        </label>
      </fieldset>

      <fieldset>
        <legend>{mt('WhatsApp alert for low ratings')}</legend>
        {sessionsFailed && !sessions.length && (
          <LoadError message={mt('Could not load your WhatsApp numbers.')} onRetry={() => void reloadSessions()} />
        )}
        <div className="sa-grid">
          <label>
            {mt('Send from')}
            <select
              className="input"
              value={cfg.alertSessionId}
              onChange={e => set({ alertSessionId: e.target.value })}
            >
              <option value="">{mt('No alerts')}</option>
              {sessions.map(s => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            {mt('To (with country code)')}
            <input
              className="input"
              placeholder="919876543210"
              value={cfg.alertPhone}
              onChange={e => set({ alertPhone: e.target.value })}
            />
          </label>
          <label>
            {mt('Alert for reviews of')}
            <select
              className="input"
              value={cfg.alertMaxStars}
              onChange={e => set({ alertMaxStars: Number(e.target.value) })}
            >
              <option value={0}>{mt('Never')}</option>
              <option value={1}>{mt('1 star')}</option>
              <option value={2}>{mt('2 stars or less')}</option>
              <option value={3}>{mt('3 stars or less')}</option>
              <option value={4}>{mt('4 stars or less')}</option>
            </select>
          </label>
        </div>
      </fieldset>

      <fieldset>
        <legend>{mt('Review request message')}</legend>
        <textarea
          className="input"
          rows={3}
          aria-label={mt('Review request message')}
          value={cfg.reviewRequestTemplate}
          onChange={e => set({ reviewRequestTemplate: e.target.value })}
        />
        <p className="sa-help">{mt("{name} becomes the customer's first name and {link} your Google review link.")}</p>
      </fieldset>

      {error && (
        <p className="sa-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="sa-notice" role="status">
          {notice}
        </p>
      )}
      {canSave && (
        <div className="sa-row-actions">
          <button className="btn btn-primary" disabled={saving} onClick={() => void save()}>
            <Save size={14} /> {mt('Save settings')}
          </button>
        </div>
      )}
    </section>
  );
}
