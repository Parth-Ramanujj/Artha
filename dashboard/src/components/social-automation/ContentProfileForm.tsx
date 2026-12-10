import { useEffect, useState } from 'react';
import { socialAutomationApi } from '../../services/api';
import type { ContentLanguage, ContentProfile } from '../../types/socialAutomation';
import { CONTENT_LANGUAGES } from './contentLanguages';

const FIELDS: { key: 'businessInfo' | 'goals' | 'audience' | 'brandVoice'; label: string; hint: string }[] = [
  { key: 'businessInfo', label: 'Business info', hint: 'What you sell, where, prices or offers the AI may mention' },
  { key: 'goals', label: 'Goals', hint: 'e.g. more WhatsApp orders, more walk-ins' },
  { key: 'audience', label: 'Audience', hint: 'e.g. families in Ahmedabad, 25-45' },
  { key: 'brandVoice', label: 'Brand voice', hint: 'e.g. warm, simple, family-friendly' },
];

/** The brand profile every AI tool on this tab writes from. */
export function ContentProfileForm({ accountId }: { accountId: string }) {
  const [profile, setProfile] = useState<ContentProfile>({});
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    socialAutomationApi
      .contentProfile(accountId)
      .then(setProfile)
      .catch((err: unknown) => setMessage(err instanceof Error ? err.message : 'Could not load the profile'));
  }, [accountId]);

  const save = async () => {
    try {
      setProfile(await socialAutomationApi.saveContentProfile(accountId, profile));
      setMessage('Brand profile saved.');
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Could not save');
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
          <button className="btn btn-primary" onClick={() => void save()}>
            Save profile
          </button>
        </div>
        {message && <p className="sa-help">{message}</p>}
      </div>
    </details>
  );
}
