import { useId, useRef, useState } from 'react';
import { useMt } from '../../i18n/marketing';
import { socialAutomationApi } from '../../services/api';
import type { SocialAccount, SocialMediaType, SocialPost } from '../../types/socialAutomation';
import { Modal } from '../Modal';
import { AiPostStudio } from './AiPostStudio';
import { MediaPreview } from './MediaPreview';
import { accountsFor, errText, isTextOnly } from './socialLogic';

type PostPlatform = 'instagram' | 'facebook' | 'youtube' | 'x' | 'linkedin';

const EMPTY = {
  platform: 'instagram' as PostPlatform,
  accountId: '',
  caption: '',
  mediaUrl: '',
  mediaType: 'IMAGE' as SocialMediaType,
  scheduledAt: '',
  publishNow: true,
};

/** New post: publish now, schedule or save as a draft. What was typed stays when the window is closed unsaved. */
export function PostWindow({
  open,
  accounts,
  onClose,
  onSaved,
}: {
  open: boolean;
  accounts: SocialAccount[];
  onClose: () => void;
  onSaved: (post: SocialPost) => void;
}) {
  const mt = useMt();
  const [post, setPost] = useState(EMPTY);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const id = useId();

  const choices = accountsFor(accounts, post.platform);
  const account = choices.find(a => a.id === post.accountId) ?? choices[0];

  const close = () => {
    setError(null);
    onClose();
  };

  const save = async (asDraft: boolean) => {
    if (saving || !form.current?.reportValidity()) return;
    if (post.accountId && account?.id !== post.accountId) {
      // Disconnected while this window was open: never move the post to another account unasked.
      setPost({ ...post, accountId: '' });
      setError(
        account
          ? mt('The account you picked is not connected any more. Press again to use {{name}}.', {
              name: account.accountName,
            })
          : mt('The account you picked is not connected any more.'),
      );
      return;
    }
    const publishNow = post.publishNow && !asDraft;
    if (!publishNow && !asDraft && !post.scheduledAt) {
      setError(mt('Pick a date and time, or press Save draft.'));
      return;
    }
    // datetime-local is the viewer's local time; send an absolute ISO instant.
    const scheduled = asDraft || publishNow ? undefined : new Date(post.scheduledAt);
    if (scheduled && !(scheduled.getTime() > Date.now())) {
      setError(mt('Pick a time in the future, or tick Publish Immediately.'));
      return;
    }
    setError(null);
    setSaving(true);
    try {
      const saved = await socialAutomationApi.createPost({
        platform: post.platform,
        accountId: account?.id,
        caption: post.caption,
        // X and LinkedIn posts are text only: a link typed for another platform must not go along.
        mediaUrl: isTextOnly(post.platform) ? undefined : post.mediaUrl.trim(),
        mediaType: isTextOnly(post.platform) ? undefined : post.mediaType,
        publishNow,
        scheduledAt: scheduled?.toISOString(),
      });
      setPost(EMPTY);
      onSaved(saved);
    } catch (err) {
      const status = (err as { status?: number }).status;
      setError(
        status && status < 500
          ? errText(err, mt('Could not save the post'))
          : mt(
              'No clear answer from the server. The post may already be saved or published: look in Scheduled Posts before you try again.',
            ),
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={close}
      title={mt('Create & Schedule Social Post')}
      footer={
        <div className="sa-actions" style={{ justifyContent: 'flex-end', width: '100%' }}>
          <button type="button" className="btn btn-secondary" onClick={close}>
            {mt('Cancel')}
          </button>
          <button type="button" className="btn btn-secondary" disabled={saving} onClick={() => void save(true)}>
            {mt('Save draft')}
          </button>
          <button type="button" className="btn btn-primary" disabled={saving} onClick={() => void save(false)}>
            {saving ? mt('Saving…') : post.publishNow ? mt('Publish Immediately') : mt('Schedule Post')}
          </button>
        </div>
      }
    >
      <form ref={form} onSubmit={e => e.preventDefault()} className="social-modal-form">
        {error && (
          <p className="sa-error" role="alert" style={{ margin: 0 }}>
            {error}
          </p>
        )}
        <div className="social-form-row">
          <div className="social-form-group">
            <label htmlFor={`${id}-platform`}>{mt('Target Platform')}</label>
            <select
              id={`${id}-platform`}
              className="input"
              value={post.platform}
              onChange={e => {
                const platform = e.target.value as PostPlatform;
                // YouTube only takes videos.
                setPost({
                  ...post,
                  platform,
                  accountId: '',
                  mediaType: platform === 'youtube' ? 'VIDEO' : post.mediaType,
                });
              }}
            >
              <option value="instagram">Instagram</option>
              <option value="facebook">Facebook</option>
              <option value="youtube">{mt('YouTube (video upload)')}</option>
              <option value="x">{mt('X (text post)')}</option>
              <option value="linkedin">{mt('LinkedIn (text post)')}</option>
            </select>
          </div>
          <div className="social-form-group">
            <label htmlFor={`${id}-type`}>{mt('Media Format')}</label>
            <select
              id={`${id}-type`}
              className="input"
              value={post.mediaType}
              disabled={post.platform === 'youtube' || isTextOnly(post.platform)}
              onChange={e => setPost({ ...post, mediaType: e.target.value as SocialMediaType })}
            >
              <option value="IMAGE">{mt('Photo / Image')}</option>
              <option value="VIDEO">{mt('Video / Reel')}</option>
            </select>
          </div>
        </div>

        {choices.length > 1 && (
          <div className="social-form-group">
            <label htmlFor={`${id}-account`}>{mt('Account to post from')}</label>
            <select
              id={`${id}-account`}
              className="input"
              value={account?.id}
              onChange={e => setPost({ ...post, accountId: e.target.value })}
            >
              {choices.map(a => (
                <option key={a.id} value={a.id}>
                  {a.accountName}
                </option>
              ))}
            </select>
          </div>
        )}

        <AiPostStudio
          platform={post.platform}
          onCaption={caption => setPost(p => ({ ...p, caption }))}
          // An image that is ready after the person switched to YouTube does not fit there.
          onMedia={(mediaUrl, mediaType) =>
            setPost(p => (p.platform === 'youtube' && mediaType === 'IMAGE' ? p : { ...p, mediaUrl, mediaType }))
          }
        />

        {!isTextOnly(post.platform) && (
          <div className="social-form-group">
            <label htmlFor={`${id}-media`}>
              {post.platform === 'youtube' ? mt('Public HTTPS Video URL') : mt('Public HTTPS Media URL')}
            </label>
            <input
              id={`${id}-media`}
              className="input"
              required
              placeholder="https://images.unsplash.com/..."
              value={post.mediaUrl}
              onChange={e => setPost({ ...post, mediaUrl: e.target.value })}
            />
            {post.platform === 'youtube' && (
              <span className="sa-help">
                {mt(
                  'The server downloads this video (up to 50 MB by default) and uploads it publicly to your channel. The first line of the caption becomes the title, the rest the description. YouTube allows 100 uploads a day per project.',
                )}
              </span>
            )}
            <MediaPreview url={post.mediaUrl} video={post.mediaType === 'VIDEO'} />
          </div>
        )}

        <div className="social-form-group">
          <label htmlFor={`${id}-caption`}>{mt('Caption & Hashtags')}</label>
          <textarea
            id={`${id}-caption`}
            className="input"
            rows={4}
            required
            maxLength={2200}
            placeholder={mt('Write your engaging caption...')}
            value={post.caption}
            onChange={e => setPost({ ...post, caption: e.target.value })}
          />
          {post.platform === 'x' && (
            <span className="sa-help">
              {mt('X allows 280 characters (more with X Premium). Text only for now: no photos or videos.')}
            </span>
          )}
          {post.platform === 'linkedin' && (
            <span className="sa-help">
              {mt(
                'Posts publicly on your LinkedIn profile. Text only for now. LinkedIn allows 150 posting calls a day.',
              )}
            </span>
          )}
        </div>

        <label className="social-checkbox-row">
          <input
            type="checkbox"
            checked={post.publishNow}
            onChange={e => setPost({ ...post, publishNow: e.target.checked })}
          />
          <span>{mt('Publish Immediately (uncheck to schedule for future)')}</span>
        </label>

        {!post.publishNow && (
          <div className="social-form-group">
            <label htmlFor={`${id}-time`}>{mt('Schedule Date & Time')}</label>
            <input
              id={`${id}-time`}
              type="datetime-local"
              className="input"
              value={post.scheduledAt}
              onChange={e => setPost({ ...post, scheduledAt: e.target.value })}
            />
          </div>
        )}
      </form>
    </Modal>
  );
}
