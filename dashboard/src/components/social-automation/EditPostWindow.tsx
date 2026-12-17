import { useId, useState } from 'react';
import { useMt } from '../../i18n/marketing';
import { socialAutomationApi } from '../../services/api';
import type { SocialMediaType, SocialPost } from '../../types/socialAutomation';
import { Modal } from '../Modal';
import { MediaPreview } from './MediaPreview';
import { errText, isTextOnly, platformName, postEditError, postEditForm, postUpdatePayload } from './socialLogic';

/** Change the text, media or time of a post that is not out yet. Mounted only while open, so it starts fresh. */
export function EditPostWindow({
  post,
  accountName,
  onClose,
  onSaved,
}: {
  post: SocialPost;
  accountName?: string;
  onClose: () => void;
  onSaved: (post: SocialPost) => void;
}) {
  const mt = useMt();
  const [form, setForm] = useState(() => postEditForm(post));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const stored = post.mediaUrl?.startsWith('storage:'); // a split YouTube part: no link to show or change

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    const problem = postEditError(post, form, undefined, mt);
    setError(problem);
    if (problem) return;
    setSaving(true);
    try {
      onSaved(await socialAutomationApi.updatePost(post.id, postUpdatePayload(post, form)));
    } catch (err) {
      setError(errText(err, mt('Could not save the post')));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      onClose={onClose}
      title={mt('Edit {{platform}} post', { platform: platformName(post.platform) })}
      footer={
        <div className="sa-actions" style={{ justifyContent: 'flex-end', width: '100%' }}>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            {mt('Cancel')}
          </button>
          <button type="submit" form={`${id}-form`} className="btn btn-primary" disabled={saving}>
            {saving ? mt('Saving…') : mt('Save changes')}
          </button>
        </div>
      }
    >
      <form id={`${id}-form`} onSubmit={e => void save(e)} className="social-modal-form" noValidate>
        {error && (
          <p className="sa-error" role="alert" style={{ margin: 0 }}>
            {error}
          </p>
        )}
        {accountName && <p className="sa-help">{mt('Account: {{name}}', { name: accountName })}</p>}
        {post.approval === 'rejected' && (
          <p className="sa-help">
            {mt('Changes asked: {{note}}. When you save, the post goes back for approval.', {
              note: post.approvalNote ?? '',
            })}
          </p>
        )}
        {post.approval === 'approved' && (
          <p className="sa-help">{mt('If you change the text or the media, the post needs approval again.')}</p>
        )}
        <div className="social-form-group">
          <label htmlFor={`${id}-caption`}>{mt('Caption & Hashtags')}</label>
          <textarea
            id={`${id}-caption`}
            className="input"
            rows={5}
            maxLength={2200}
            value={form.caption}
            onChange={e => setForm({ ...form, caption: e.target.value })}
          />
        </div>

        {stored && (
          <p className="sa-help">{mt('The video is saved in Artha. You can change the text and the time.')}</p>
        )}
        {!isTextOnly(post.platform) && !stored && (
          <div className="social-form-group">
            <label htmlFor={`${id}-media`}>{mt('Photo or video link (https)')}</label>
            <input
              id={`${id}-media`}
              className="input"
              placeholder="https://…"
              value={form.mediaUrl}
              onChange={e => setForm({ ...form, mediaUrl: e.target.value })}
            />
            <MediaPreview url={form.mediaUrl} video={form.mediaType === 'VIDEO'} />
          </div>
        )}
        {!isTextOnly(post.platform) && post.platform !== 'youtube' && (
          <div className="social-form-row">
            <div className="social-form-group">
              <label htmlFor={`${id}-type`}>{mt('Media Format')}</label>
              <select
                id={`${id}-type`}
                className="input"
                value={form.mediaType}
                onChange={e => setForm({ ...form, mediaType: e.target.value as SocialMediaType })}
              >
                <option value="IMAGE">{mt('Photo / Image')}</option>
                <option value="VIDEO">{mt('Video / Reel')}</option>
              </select>
            </div>
            {post.platform === 'instagram' && (
              <div className="social-form-group">
                <label htmlFor={`${id}-placement`}>{mt('Where it goes')}</label>
                <select
                  id={`${id}-placement`}
                  className="input"
                  value={form.placement}
                  onChange={e => setForm({ ...form, placement: e.target.value as 'feed' | 'story' })}
                >
                  <option value="feed">{mt('Post / Reel')}</option>
                  <option value="story">{mt('Story (24 hours)')}</option>
                </select>
              </div>
            )}
          </div>
        )}
        {post.platform === 'instagram' && form.mediaType === 'IMAGE' && form.placement === 'feed' && (
          <div className="social-form-group">
            <label htmlFor={`${id}-alt`}>{mt('What the photo shows, for blind users (optional)')}</label>
            <input
              id={`${id}-alt`}
              className="input"
              maxLength={1000}
              value={form.altText}
              onChange={e => setForm({ ...form, altText: e.target.value })}
            />
          </div>
        )}

        <div className="social-form-group">
          <label htmlFor={`${id}-time`}>{mt('Schedule Date & Time')}</label>
          <input
            id={`${id}-time`}
            type="datetime-local"
            className="input"
            aria-describedby={`${id}-time-help`}
            value={form.scheduledAt}
            onChange={e => setForm({ ...form, scheduledAt: e.target.value })}
          />
          <span id={`${id}-time-help`} className="sa-help">
            {mt('Your local time. Leave it empty to keep the post as a draft.')}
          </span>
        </div>
      </form>
    </Modal>
  );
}
