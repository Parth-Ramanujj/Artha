import { useCallback, useState } from 'react';
import { socialAutomationApi } from '../../services/api';
import type { ContentLanguage, ContentProfile } from '../../types/socialAutomation';
import { LoadError } from '../LoadError';
import { CONTENT_LANGUAGES } from './contentLanguages';
import { errText } from './socialLogic';
import { useLoad } from './useLoad';

const FIELDS: { key: 'businessInfo' | 'goals' | 'audience' | 'brandVoice'; label: string; hint: string }[] = [
  { key: 'businessInfo', label: 'Business info', hint: 'What you sell, where, prices or offers the AI may mention' },
  { key: 'goals', label: 'Goals', hint: 'e.g. more WhatsApp orders, more walk-ins' },
  { key: 'audience', label: 'Audience', hint: 'e.g. families in Ahmedabad, 25-45' },
  { key: 'brandVoice', label: 'Brand voice', hint: 'e.g. warm, simple, family-friendly' },
];

/** The brand profile every AI tool on this tab writes from. */
export function ContentProfileForm({ accountId }: { accountId: string }) {
  const {
    data: profile,
    setData: setProfile,
    error,
    reload,
  } = useLoad<ContentProfile>(
    useCallback(() => socialAutomationApi.contentProfile(accountId), [accountId]),
    'Could not load the brand profile',
  );
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  if (!profile) {
    return (
      <div className="sa-panel">
        {error ? <LoadError message={error} onRetry={() => void reload()} /> : <p className="sa-help">Loading…</p>}
      </div>
    );
  }

  const save = async () => {
    setSaving(true);
    setMessage(null);
    try {
      const saved = await socialAutomationApi.saveContentProfile(accountId, profile);
      setProfile(now => (now === profile ? saved : now)); // keeps what was typed while saving
      setMessage('Brand profile saved.');
    } catch (err) {
      setMessage(errText(err, 'Could not save'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <details className="sa-panel">
      <summary style={{ fontWeight: 600, cursor: 'pointer' }}>Brand profile</summary>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem', marginTop: '0.75rem' }}>
        {FIELDS.map(f => (
          <label key={f.key}>
            {f.label}
            <textarea
              className="form-input"
              rows={f.key === 'businessInfo' ? 3 : 1}
              placeholder={f.hint}
              value={profile[f.key] ?? ''}
              onChange={e => setProfile({ ...profile, [f.key]: e.target.value })}
            />
          </label>
        ))}
        <label>
          Language{' '}
          <select
            value={profile.language ?? 'gu-latn'}
            onChange={e => setProfile({ ...profile, language: e.target.value as ContentLanguage })}
          >
            {CONTENT_LANGUAGES.map(l => (
              <option key={l.value} value={l.value}>
                {l.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Festivals and special days (one per line, "YYYY-MM-DD Name")
          <textarea
            className="form-input"
            rows={3}
            placeholder={'2027-10-29 Diwali\n2027-10-09 Dussehra'}
            value={profile.festivals ?? ''}
            onChange={e => setProfile({ ...profile, festivals: e.target.value })}
          />
        </label>
        <p className="sa-help">
          Fixed days (Republic Day, Uttarayan, Independence Day...) are added for you. Diwali, Holi, Navratri, Eid and
          other moon-calendar festivals change every year, so add their dates here from your panchang.
        </p>
        <label>
          Competitors to benchmark (Instagram usernames, one per line, up to 10)
          <textarea
            rows={3}
            value={(profile.competitors ?? []).join('\n')}
            onChange={e => setProfile({ ...profile, competitors: e.target.value.split('\n') })}
          />
        </label>
        <label>
          Brand colour{' '}
          <input
            type="color"
            value={profile.brandColor ?? '#111827'}
            onChange={e => setProfile({ ...profile, brandColor: e.target.value })}
          />
        </label>
        <div className="sa-actions">
          <button className="btn btn-primary" disabled={saving} onClick={() => void save()}>
            {saving ? 'Saving…' : 'Save profile'}
          </button>
        </div>
        {message && (
          <p className="sa-help" role="status">
            {message}
          </p>
        )}
      </div>
    </details>
  );
}
