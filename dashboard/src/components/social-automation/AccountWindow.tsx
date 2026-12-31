import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMt } from '../../i18n/marketing';
import { integrationApi, socialAutomationApi } from '../../services/api';
import type { SocialAccount, SocialPlatform } from '../../types/socialAutomation';
import { LoadError } from '../LoadError';
import { Modal } from '../Modal';
import {
  accountForm,
  accountUpdatePayload,
  errText,
  hasDms,
  isMeta,
  platformName,
  type AccountForm,
  type Outcome,
} from './socialLogic';
import { useLoad } from './useLoad';

const loadYoutube = async () => (await integrationApi.list('google_youtube')) as Array<{ id: string; name: string }>;

/** Picks the Google connection of a new YouTube account. */
function YoutubeConnection({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const mt = useMt();
  const id = useId();
  const list = useLoad(loadYoutube, mt('Could not load your YouTube connections'));
  return (
    <div className="social-form-group">
      <label htmlFor={id}>{mt('YouTube connection')}</label>
      <select id={id} className="input" required value={value} onChange={e => onChange(e.target.value)}>
        <option value="">{mt('Select a connection…')}</option>
        {(list.data ?? []).map(c => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
      {list.error && <LoadError message={list.error} onRetry={() => void list.reload()} />}
      {list.data && (
        <span className="sa-help">
          {list.data.length === 0 ? (
            <>
              {mt('No YouTube connection yet. Add one under')}{' '}
              <Link to="/integrations">{mt('Integrations → YouTube')}</Link>{' '}
              {mt('and sign in with Google, then come back.')}
            </>
          ) : (
            mt(
              "Comments posted after you connect are checked every 5 minutes and answered by your comment rules. Each reply uses 50 of YouTube's 10,000 free daily quota units.",
            )
          )}
        </span>
      )}
    </div>
  );
}

/** Connect an account, or change an existing one (`editing`). Mounted only while open, so it starts fresh. */
export function AccountWindow({
  editing,
  accounts,
  onClose,
  onSaved,
  onOpenGuide,
}: {
  editing: SocialAccount | null;
  accounts: SocialAccount[];
  onClose: () => void;
  onSaved: (outcome: Outcome) => void;
  onOpenGuide: () => void;
}) {
  const mt = useMt();
  const [form, setForm] = useState<AccountForm>(() => accountForm(editing));
  const [addLinkedPage, setAddLinkedPage] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const { platform } = form;
  const set = (patch: Partial<AccountForm>) => setForm(f => ({ ...f, ...patch }));
  const linkedPageConnected = accounts.some(a => a.platform === 'facebook' && a.accountId === form.pageId.trim());

  const update = async (acc: SocialAccount): Promise<Outcome> => {
    const payload = accountUpdatePayload(acc, form);
    if (!Object.keys(payload).length) return { ok: true, text: mt('Nothing was changed.') };
    const saved = await socialAutomationApi.updateAccount(acc.id, payload);
    return saved.status === 'connected'
      ? { ok: true, text: mt('{{name}} was saved.', { name: saved.accountName }) }
      : {
          ok: false,
          text: mt('{{name}} was saved, but it is not connected. Press Test to see why.', { name: saved.accountName }),
        };
  };

  const create = async (): Promise<Outcome> => {
    const name = form.accountName.trim() || undefined;
    const pageId = form.pageId.trim();
    await socialAutomationApi.createAccount({
      platform,
      accountName: name,
      ...(isMeta(platform) ? { accountId: form.accountId.trim() } : {}),
      ...(platform === 'instagram' ? { pageId } : {}),
      ...(platform === 'youtube' ? { integrationId: form.integrationId } : { accessToken: form.accessToken.trim() }),
      ...(platform === 'x'
        ? {
            apiKey: form.apiKey.trim(),
            apiSecret: form.apiSecret.trim(),
            accessTokenSecret: form.accessTokenSecret.trim(),
          }
        : {}),
      ...(hasDms(platform) ? { aiAutoReply: form.aiAutoReply } : {}),
    });
    const testMode = isMeta(platform)
      ? ` ${mt('It starts in test mode: press Go live in Connected Accounts when you are ready.')}`
      : '';
    if (!(addLinkedPage && platform === 'instagram' && pageId && !linkedPageConnected)) {
      return { ok: true, text: mt('{{platform}} account connected.', { platform: platformName(platform) }) + testMode };
    }
    // The same Page token publishes and replies on the Page, so one form connects both.
    try {
      await socialAutomationApi.createAccount({
        platform: 'facebook',
        accountId: pageId,
        accessToken: form.accessToken.trim(),
        aiAutoReply: form.aiAutoReply,
        accountName: name ? `${name} (Facebook)` : undefined,
      });
      return { ok: true, text: mt('Instagram and its Facebook Page are both connected.') + testMode };
    } catch (err) {
      return {
        ok: false,
        text: mt(
          'Instagram is connected, but the Facebook Page could not be added: {{reason}}. Add it with Connect Account → Facebook Page.',
          { reason: errText(err, mt('no reason given')) },
        ),
      };
    }
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setError(null);
    setSaving(true);
    try {
      if (!editing && platform === 'linkedin') {
        window.location.href = (await socialAutomationApi.linkedinConnect()).url;
        return;
      }
      onSaved(await (editing ? update(editing) : create()));
    } catch (err) {
      setError(errText(err, mt('Could not save the account')));
    } finally {
      setSaving(false);
    }
  };

  const signInWithInstagram = async () => {
    setError(null);
    try {
      window.location.href = (await socialAutomationApi.instagramConnect()).url;
    } catch (err) {
      setError(errText(err, mt('Could not open the Instagram sign-in')));
    }
  };

  return (
    <Modal
      onClose={onClose}
      title={
        editing
          ? mt('Update {{platform}} Account', { platform: platformName(editing.platform) })
          : mt('Connect Account')
      }
      footer={
        <div className="sa-actions" style={{ justifyContent: 'flex-end', width: '100%' }}>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            {mt('Cancel')}
          </button>
          <button type="submit" form={`${id}-form`} className="btn btn-primary" disabled={saving}>
            {saving ? mt('Saving…') : editing ? mt('Save Changes') : mt('Connect Account')}
          </button>
        </div>
      }
    >
      <form id={`${id}-form`} onSubmit={e => void save(e)} className="social-modal-form">
        {error && (
          <p className="sa-error" role="alert" style={{ margin: 0 }}>
            {error}
          </p>
        )}
        <p className="sa-help" style={{ margin: 0 }}>
          {mt('Not sure where to find the IDs or the token?')}{' '}
          <button type="button" className="sg-link" onClick={onOpenGuide}>
            {mt('Open the Setup Guide')}
          </button>
        </p>
        {!editing && (
          <div className="social-form-group">
            <label htmlFor={`${id}-platform`}>{mt('Platform')}</label>
            <select
              id={`${id}-platform`}
              className="input"
              value={platform}
              onChange={e => set({ platform: e.target.value as SocialPlatform })}
            >
              <option value="instagram">{mt('Instagram Business / Creator')}</option>
              <option value="facebook">{mt('Facebook Page')}</option>
              <option value="telegram">{mt('Telegram Bot')}</option>
              <option value="x">{mt('X (Twitter, text posts)')}</option>
              <option value="linkedin">{mt('LinkedIn profile (sign in, text posts)')}</option>
              <option value="youtube">{mt('YouTube Channel (comment replies)')}</option>
            </select>
          </div>
        )}

        {platform === 'instagram' && !editing && (
          <div className="social-form-group">
            <button
              type="button"
              className="btn btn-primary"
              style={{ background: 'linear-gradient(45deg,#f58529,#dd2a7b,#8134af)', border: 0 }}
              onClick={() => void signInWithInstagram()}
            >
              {mt('Continue with Instagram')}
            </button>
            <span className="sa-help">
              {mt(
                'One click: log in to Instagram and allow access. Needs a Business or Creator account. Or fill in the IDs below by hand.',
              )}
            </span>
          </div>
        )}

        {(editing || platform !== 'linkedin') && (
          <div className="social-form-group">
            <label htmlFor={`${id}-name`}>{mt('Account Label / Display Name')}</label>
            <input
              id={`${id}-name`}
              className="input"
              maxLength={150}
              required={!!editing}
              placeholder={mt('e.g. My Brand Instagram')}
              value={form.accountName}
              onChange={e => set({ accountName: e.target.value })}
            />
          </div>
        )}

        {platform === 'youtube' &&
          (editing ? (
            <p className="sa-help" style={{ margin: 0 }}>
              {mt('To use another YouTube channel, connect it as a new account.')}
            </p>
          ) : (
            <YoutubeConnection value={form.integrationId} onChange={integrationId => set({ integrationId })} />
          ))}

        {isMeta(platform) && (
          <div className="social-form-group">
            <label htmlFor={`${id}-account`}>
              {platform === 'instagram' ? mt('Instagram Business Account ID') : mt('Facebook Page ID')}
            </label>
            <input
              id={`${id}-account`}
              className="input"
              required
              placeholder={platform === 'instagram' ? '17841400000000000' : '10002938482910'}
              value={form.accountId}
              onChange={e => set({ accountId: e.target.value })}
            />
          </div>
        )}

        {platform === 'instagram' && (
          <div className="social-form-group">
            <label htmlFor={`${id}-page`}>{mt('Linked Facebook Page ID')}</label>
            <input
              id={`${id}-page`}
              className="input"
              required
              placeholder={mt('e.g. 1092837465019')}
              value={form.pageId}
              onChange={e => set({ pageId: e.target.value })}
            />
          </div>
        )}

        {platform === 'instagram' && !editing && (
          <div className="social-form-group">
            <label className="social-checkbox-row">
              <input
                type="checkbox"
                checked={addLinkedPage && !linkedPageConnected}
                disabled={linkedPageConnected}
                onChange={e => setAddLinkedPage(e.target.checked)}
              />
              {mt('Also connect this Facebook Page (posts and comment auto-replies on Facebook too)')}
            </label>
            <span className="sa-help">
              {linkedPageConnected
                ? mt('This Facebook Page is already connected.')
                : mt('Uses the same Page ID and token, so nothing else to fill in.')}
            </span>
          </div>
        )}

        {platform === 'x' && (
          <>
            <div className="social-form-group">
              <label htmlFor={`${id}-key`}>{mt('API Key')}</label>
              <input
                id={`${id}-key`}
                className="input"
                autoComplete="off"
                required={!editing}
                placeholder={editing ? mt('Leave empty to keep the saved key') : undefined}
                value={form.apiKey}
                onChange={e => set({ apiKey: e.target.value })}
              />
            </div>
            <div className="social-form-group">
              <label htmlFor={`${id}-secret`}>{mt('API Key Secret')}</label>
              <input
                id={`${id}-secret`}
                className="input"
                type="password"
                autoComplete="off"
                required={!editing}
                placeholder={editing ? mt('Leave empty to keep the saved key') : undefined}
                value={form.apiSecret}
                onChange={e => set({ apiSecret: e.target.value })}
              />
            </div>
            <div className="social-form-group">
              <label htmlFor={`${id}-token-secret`}>{mt('Access Token Secret')}</label>
              <input
                id={`${id}-token-secret`}
                className="input"
                type="password"
                autoComplete="off"
                required={!editing}
                placeholder={editing ? mt('Leave empty to keep the saved key') : undefined}
                value={form.accessTokenSecret}
                onChange={e => set({ accessTokenSecret: e.target.value })}
              />
              <span className="sa-help">
                {mt(
                  "Copy the four keys from your app on console.x.com (Keys and tokens). They are stored on the server and never shown again. Each post costs $0.015 on X's pay-per-use API ($0.20 if it contains a link), and connecting reads your profile once ($0.010).",
                )}
              </span>
            </div>
          </>
        )}

        {platform === 'linkedin' && (
          <p className="sa-help" style={{ margin: 0 }}>
            {editing
              ? mt('LinkedIn sign-ins last 60 days. To sign in again, use Connect Account → LinkedIn.')
              : mt(
                  "Connect opens LinkedIn's sign-in page. After you allow access you come back here and your profile is connected for text posts. LinkedIn sign-ins last 60 days; sign in again when it expires.",
                )}
          </p>
        )}

        {platform !== 'youtube' && platform !== 'linkedin' && (
          <div className="social-form-group">
            <label htmlFor={`${id}-token`}>
              {platform === 'telegram'
                ? mt('Telegram Bot Token')
                : platform === 'x'
                  ? mt('Access Token')
                  : mt('Meta Long-Lived Access Token')}
            </label>
            <textarea
              id={`${id}-token`}
              className="input"
              rows={3}
              required={!editing}
              placeholder={
                editing
                  ? mt('Leave empty to keep the saved token')
                  : platform === 'telegram'
                    ? '123456789:AAH...'
                    : platform === 'x'
                      ? undefined
                      : 'EAAB...'
              }
              value={form.accessToken}
              onChange={e => set({ accessToken: e.target.value })}
            />
            <span className="sa-help">
              {platform === 'telegram' ? (
                <>
                  {mt(
                    'Create a bot with @BotFather and paste its token. The webhook is set automatically; the server needs a public https',
                  )}{' '}
                  <code>BASE_URL</code>
                  {mt('. Customers must press Start in your bot first.')}
                </>
              ) : platform === 'x' ? (
                mt('Stored on the server and never shown again.')
              ) : (
                <>
                  {mt('Stored on the server and never shown again. Outside production,')} <code>mock_token</code>{' '}
                  {mt('tests the flow without calling Meta.')}
                </>
              )}
            </span>
          </div>
        )}

        {hasDms(platform) && (
          <div className="social-form-group">
            <label className="social-checkbox-row">
              <input
                type="checkbox"
                checked={form.aiAutoReply}
                onChange={e => set({ aiAutoReply: e.target.checked })}
              />
              {mt('AI Agent answers direct messages automatically')}
            </label>
            <span className="sa-help">
              {mt(
                'When no auto-reply rule matches a DM, your AI chatbot (Chatbot Training: knowledge, tone, hand-off words) replies in the chat. It needs the chatbot turned on in Chatbot Training.',
              )}
            </span>
          </div>
        )}
      </form>
    </Modal>
  );
}
