import { useCallback, useEffect, useState } from 'react';
import { Save, Trash2 } from 'lucide-react';
import { useRole } from '../../../hooks/useRole';
import { useMt } from '../../../i18n/marketing';
import { youtubeStudioApi } from '../../../services/api';
import type { YoutubeSettings } from '../../../types/youtubeStudio';
import { canManageOwnBusiness } from '../../../utils/features';
import { LoadError } from '../../LoadError';
import { SessionPicker } from '../../growth/SessionPicker';

const toList = (v: string) =>
  v
    .split(/[\n,]/)
    .map(s => s.trim())
    .filter(Boolean);

/** The list fields as typed; they become lists on save, so a comma or new line can be typed. */
const listTexts = (s: YoutubeSettings) => ({
  tags: s.defaults.tags.join(', '),
  blockedWords: s.moderation.blockedWords.join(', '),
  announceChats: s.alerts.announceChats.join('\n'),
});

export function SettingsTab({ accountId }: { accountId: string }) {
  const mt = useMt();
  const { role, allowedFeatures } = useRole();
  const canSave = canManageOwnBusiness(role, allowedFeatures);
  const [s, setS] = useState<YoutubeSettings | null>(null);
  const [texts, setTexts] = useState({ tags: '', blockedWords: '', announceChats: '' });
  const [loadError, setLoadError] = useState<string | null>(null);
  const [competitorInput, setCompetitorInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const show = useCallback((settings: YoutubeSettings) => {
    setS(settings);
    setTexts(listTexts(settings));
  }, []);
  const load = useCallback(() => {
    youtubeStudioApi
      .settings(accountId)
      .then(r => {
        show(r.settings);
        setLoadError(null);
      })
      .catch((e: Error) => setLoadError(e.message));
  }, [accountId, show]);
  useEffect(load, [load]);

  if (!s)
    return loadError !== null ? (
      <LoadError message={mt('Could not load the settings: {{reason}}', { reason: loadError })} onRetry={load} />
    ) : (
      <p className="sa-muted">{mt('Loading…')}</p>
    );

  const set = <K extends keyof YoutubeSettings>(key: K, patch: Partial<YoutubeSettings[K]> | YoutubeSettings[K]) =>
    setS({
      ...s,
      [key]: typeof patch === 'object' && !Array.isArray(patch) ? { ...(s[key] as object), ...patch } : patch,
    });

  const save = async () => {
    setBusy(true);
    setMessage(null);
    try {
      show(
        await youtubeStudioApi.saveSettings(accountId, {
          ...s,
          defaults: { ...s.defaults, tags: toList(texts.tags) },
          moderation: { ...s.moderation, blockedWords: toList(texts.blockedWords) },
          alerts: { ...s.alerts, announceChats: toList(texts.announceChats) },
        }),
      );
      setMessage({ ok: true, text: mt('Saved') });
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : mt('Save failed') });
    } finally {
      setBusy(false);
    }
  };

  const addCompetitor = async () => {
    setMessage(null);
    try {
      const c = await youtubeStudioApi.resolveChannel(accountId, competitorInput);
      setS(
        now =>
          now && {
            ...now,
            competitors: [...now.competitors.filter(x => x.channelId !== c.channelId), c],
          },
      );
      setCompetitorInput('');
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : mt('Channel not found') });
    }
  };

  return (
    <div>
      {!canSave && <p className="sa-help">{mt('Only an admin can change these settings.')}</p>}
      <h4>{mt('Uploads')}</h4>
      <div className="social-form-group">
        <label htmlFor="yt-footer">{mt('Description footer (added to every video)')}</label>
        <textarea
          id="yt-footer"
          className="input"
          rows={4}
          placeholder={mt('📲 WhatsApp us: https://wa.me/91XXXXXXXXXX\n🛒 Shop: https://…')}
          value={s.footer}
          onChange={e => set('footer', e.target.value)}
        />
      </div>
      <div className="social-form-row">
        <div className="social-form-group">
          <label htmlFor="yt-privacy">{mt('Default privacy')}</label>
          <select
            id="yt-privacy"
            className="input"
            value={s.defaults.privacy}
            onChange={e => set('defaults', { privacy: e.target.value as YoutubeSettings['defaults']['privacy'] })}
          >
            <option value="public">{mt('Public')}</option>
            <option value="unlisted">{mt('Unlisted')}</option>
            <option value="private">{mt('Private')}</option>
          </select>
        </div>
        <div className="social-form-group">
          <label htmlFor="yt-tags">{mt('Default tags (comma separated)')}</label>
          <input
            id="yt-tags"
            className="input"
            value={texts.tags}
            onChange={e => setTexts({ ...texts, tags: e.target.value })}
          />
        </div>
      </div>
      <label className="social-checkbox-row">
        <input
          type="checkbox"
          checked={s.defaults.madeForKids}
          onChange={e => set('defaults', { madeForKids: e.target.checked })}
        />
        {mt('Videos are made for kids (YouTube requires this to be true for children’s content)')}
      </label>

      <h4>{mt('Comment → WhatsApp')}</h4>
      <div className="social-form-group">
        <label htmlFor="yt-whatsapp">{mt('Business WhatsApp number')}</label>
        <input
          id="yt-whatsapp"
          className="input"
          placeholder="919876543210"
          value={s.whatsappNumber}
          onChange={e => set('whatsappNumber', e.target.value)}
        />
        <span className="sa-help">
          {mt('In any auto-reply rule for YouTube, write')} <code>{'{whatsapp_link}'}</code>
          {mt(
            ': it becomes a wa.me link whose first message names the video, so you know which video the lead came from.',
          )}{' '}
          <code>{'{video_link}'}</code> {mt('also works.')}
        </span>
      </div>

      <h4>{mt('Spam protection')}</h4>
      <label className="social-checkbox-row">
        <input
          type="checkbox"
          checked={s.moderation.enabled}
          onChange={e => set('moderation', { enabled: e.target.checked })}
        />
        {mt('Hide spam comments automatically')}
      </label>
      {s.moderation.enabled && (
        <>
          <label className="social-checkbox-row">
            <input
              type="checkbox"
              checked={s.moderation.blockScams}
              onChange={e => set('moderation', { blockScams: e.target.checked })}
            />
            {mt('Scams (“contact me on Telegram”, crypto profits, fake giveaways)')}
          </label>
          <label className="social-checkbox-row">
            <input
              type="checkbox"
              checked={s.moderation.blockLinks}
              onChange={e => set('moderation', { blockLinks: e.target.checked })}
            />
            {mt('Comments with links')}
          </label>
          <label className="social-checkbox-row">
            <input
              type="checkbox"
              checked={s.moderation.blockPhones}
              onChange={e => set('moderation', { blockPhones: e.target.checked })}
            />
            {mt('Comments with phone numbers (careful: real customers sometimes leave theirs)')}
          </label>
          <div className="social-form-row">
            <div className="social-form-group">
              <label htmlFor="yt-blocked">{mt('Also hide comments containing (comma separated)')}</label>
              <input
                id="yt-blocked"
                className="input"
                value={texts.blockedWords}
                onChange={e => setTexts({ ...texts, blockedWords: e.target.value })}
              />
            </div>
            <div className="social-form-group">
              <label htmlFor="yt-action">{mt('What to do')}</label>
              <select
                id="yt-action"
                className="input"
                value={s.moderation.action}
                onChange={e => set('moderation', { action: e.target.value as 'heldForReview' | 'rejected' })}
              >
                <option value="heldForReview">{mt('Hold for my review (safe)')}</option>
                <option value="rejected">{mt('Remove')}</option>
              </select>
            </div>
          </div>
          {s.moderation.action === 'rejected' && (
            <label className="social-checkbox-row">
              <input
                type="checkbox"
                checked={s.moderation.banAuthor}
                onChange={e => set('moderation', { banAuthor: e.target.checked })}
              />
              {mt('Also hide all future comments from that person')}
            </label>
          )}
        </>
      )}

      <h4>{mt('WhatsApp alerts')}</h4>
      <div className="social-form-row">
        <div className="social-form-group">
          <SessionPicker value={s.alerts.sessionId} onChange={sessionId => set('alerts', { sessionId })} />
        </div>
        <div className="social-form-group">
          <label htmlFor="yt-owner">{mt('Owner phone (reports and competitor alerts)')}</label>
          <input
            id="yt-owner"
            className="input"
            placeholder="919876543210"
            value={s.alerts.ownerPhone}
            onChange={e => set('alerts', { ownerPhone: e.target.value })}
          />
        </div>
      </div>
      <label className="social-checkbox-row">
        <input
          type="checkbox"
          checked={s.alerts.announceNewVideos}
          onChange={e => set('alerts', { announceNewVideos: e.target.checked })}
        />
        {mt('Announce every new public video on WhatsApp (also videos uploaded directly on YouTube)')}
      </label>
      {s.alerts.announceNewVideos && (
        <div className="social-form-row">
          <div className="social-form-group">
            <label htmlFor="yt-chats">
              {mt('Send to (one per line: phone, group id …@g.us or channel id …@newsletter)')}
            </label>
            <textarea
              id="yt-chats"
              className="input"
              rows={3}
              value={texts.announceChats}
              onChange={e => setTexts({ ...texts, announceChats: e.target.value })}
            />
            <span className="sa-help">
              {mt('Groups and WhatsApp Channels are safest; messaging many people one by one can get a number banned.')}
            </span>
          </div>
          <div className="social-form-group">
            <label htmlFor="yt-announce">{mt('Message ({title} and {link} are filled in)')}</label>
            <textarea
              className="input"
              id="yt-announce"
              rows={3}
              value={s.alerts.announceTemplate}
              onChange={e => set('alerts', { announceTemplate: e.target.value })}
            />
          </div>
        </div>
      )}
      <label className="social-checkbox-row">
        <input
          type="checkbox"
          checked={s.alerts.weeklyReport}
          onChange={e => set('alerts', { weeklyReport: e.target.checked })}
        />
        {mt('Weekly report to the owner (Mondays after 9 am)')}
      </label>
      <label className="social-checkbox-row">
        <input
          type="checkbox"
          checked={s.alerts.competitorAlerts}
          onChange={e => set('alerts', { competitorAlerts: e.target.checked })}
        />
        {mt('Tell the owner when a competitor posts a new video (checked hourly)')}
      </label>

      <h4>{mt('Competitors ({{n}}/10)', { n: s.competitors.length })}</h4>
      <div style={{ display: 'flex', gap: '0.5rem' }}>
        <input
          className="input"
          aria-label={mt('Competitor channel link or id')}
          placeholder={mt('https://www.youtube.com/@channel or channel id')}
          value={competitorInput}
          onChange={e => setCompetitorInput(e.target.value)}
        />
        <button
          className="btn btn-secondary"
          disabled={!competitorInput.trim() || s.competitors.length >= 10}
          onClick={addCompetitor}
        >
          {mt('Add')}
        </button>
      </div>
      {s.competitors.map(c => (
        <div key={c.channelId} className="sa-actions" style={{ justifyContent: 'space-between' }}>
          <a href={`https://www.youtube.com/channel/${c.channelId}`} target="_blank" rel="noreferrer">
            {c.title}
          </a>
          <button
            className="btn btn-secondary btn-sm"
            aria-label={mt('Remove {{name}}', { name: c.title })}
            onClick={() =>
              set(
                'competitors',
                s.competitors.filter(x => x.channelId !== c.channelId),
              )
            }
          >
            <Trash2 size={13} />
          </button>
        </div>
      ))}

      {message && (
        <div className={message.ok ? 'sa-help' : 'sa-error'} role={message.ok ? 'status' : 'alert'}>
          {message.text}
        </div>
      )}
      {canSave && (
        <div className="sa-actions">
          <button className="btn btn-primary" disabled={busy} onClick={save}>
            <Save size={14} /> {busy ? mt('Saving…') : mt('Save settings')}
          </button>
        </div>
      )}
    </div>
  );
}
