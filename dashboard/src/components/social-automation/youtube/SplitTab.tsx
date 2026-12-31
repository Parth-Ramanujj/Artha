import { useCallback, useEffect, useState } from 'react';
import { Scissors, Sparkles } from 'lucide-react';
import { useMt } from '../../../i18n/marketing';
import type { Mt } from '../../../i18n/plainMt';
import { youtubeStudioApi } from '../../../services/api';
import type { SplitJob, YoutubePrivacy } from '../../../types/youtubeStudio';
import { LoadError } from '../../LoadError';

const lengths = (mt: Mt) => [
  { seconds: 60, label: mt('60 sec (Shorts)') },
  { seconds: 180, label: mt('3 min (long Shorts)') },
  { seconds: 300, label: mt('5 min') },
  { seconds: 600, label: mt('10 min') },
  { seconds: 900, label: mt('15 min') },
];
const SHORTS_MAX = 180;
const ACTIVE = ['downloading', 'splitting', 'saving'];

function everyLabel(h: number, mt: Mt): string {
  if (h < 24) return h > 1 ? mt('{{n}} hours', { n: h }) : mt('1 hour');
  if (h === 168) return mt('1 week');
  return h > 24 ? mt('{{n}} days', { n: h / 24 }) : mt('1 day');
}

const statusLabels = (mt: Mt): Record<SplitJob['status'], string> => ({
  downloading: mt('downloading'),
  splitting: mt('splitting'),
  saving: mt('saving'),
  done: mt('done'),
  failed: mt('failed'),
});

/** "2026-12-01T18:00" for a datetime-local input, defaulting to tomorrow 6 pm. */
function tomorrowEvening(): string {
  const d = new Date(Date.now() + 86_400_000);
  d.setHours(18, 0, 0, 0);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function SplitTab({ accountId, onCreated }: { accountId: string; onCreated: () => void }) {
  const mt = useMt();
  const [file, setFile] = useState<File | null>(null);
  const [sourceUrl, setSourceUrl] = useState('');
  const [title, setTitle] = useState('');
  const [titleTemplate, setTitleTemplate] = useState('{title} | Part {part}/{total}');
  const [description, setDescription] = useState('');
  const [tags, setTags] = useState('');
  const [partSeconds, setPartSeconds] = useState(60);
  const [vertical, setVertical] = useState(true);
  // What the person picked, else the channel's default, else private: never public by accident.
  const [pickedPrivacy, setPickedPrivacy] = useState<YoutubePrivacy | null>(null);
  const [defaultPrivacy, setDefaultPrivacy] = useState<YoutubePrivacy | null>(null);
  const [privacyError, setPrivacyError] = useState<string | null>(null);
  const privacy = pickedPrivacy ?? defaultPrivacy ?? 'private';
  const [playlistId, setPlaylistId] = useState('');
  const [schedule, setSchedule] = useState(true);
  const [startAt, setStartAt] = useState(tomorrowEvening);
  const [everyHours, setEveryHours] = useState(24);
  const [playlists, setPlaylists] = useState<Array<{ id: string; title: string }>>([]);
  const [playlistError, setPlaylistError] = useState<string | null>(null);
  const [jobs, setJobs] = useState<SplitJob[]>([]);
  const [jobsError, setJobsError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadJobs = useCallback(
    () =>
      youtubeStudioApi
        .jobs()
        .then(list => {
          setJobs(list);
          setJobsError(null);
        })
        .catch((e: Error) => setJobsError(e.message)),
    [],
  );
  const loadPlaylists = useCallback(() => {
    youtubeStudioApi
      .playlists(accountId)
      .then(list => {
        setPlaylists(list);
        setPlaylistError(null);
      })
      .catch((e: Error) => setPlaylistError(e.message));
  }, [accountId]);
  const loadDefaults = useCallback(() => {
    youtubeStudioApi
      .settings(accountId)
      .then(r => {
        setDefaultPrivacy(r.settings.defaults.privacy);
        setPrivacyError(null);
      })
      .catch((e: Error) => setPrivacyError(e.message));
  }, [accountId]);

  useEffect(() => {
    void loadJobs();
    loadPlaylists();
    loadDefaults();
  }, [loadJobs, loadPlaylists, loadDefaults]);

  // Poll while a job runs; tell the page to reload posts when one finishes.
  const running = jobs.some(j => ACTIVE.includes(j.status));
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      youtubeStudioApi
        .jobs()
        .then(next => {
          if (next.some(j => j.status === 'done' && jobs.find(o => o.id === j.id)?.status !== 'done')) onCreated();
          setJobs(next);
        })
        .catch(() => undefined); // asked again in a moment
    }, 3000);
    return () => clearInterval(timer);
  }, [running, jobs, onCreated]);

  const choosePart = (seconds: number) => {
    setPartSeconds(seconds);
    setVertical(seconds <= SHORTS_MAX);
  };

  const writeWithAi = async () => {
    setAiBusy(true);
    setError(null);
    try {
      const out = await youtubeStudioApi.aiMetadata([title, description].filter(Boolean).join('\n'), 'English');
      if (out.title) setTitle(out.title);
      if (out.description) setDescription(out.description);
      if (out.tags.length) setTags(out.tags.join(', '));
    } catch (e) {
      setError(e instanceof Error ? e.message : mt('AI failed'));
    } finally {
      setAiBusy(false);
    }
  };

  const submit = async () => {
    setError(null);
    if (!file && !sourceUrl.trim()) return setError(mt('Choose a video file or paste a direct video link'));
    if (!title.trim()) return setError(mt('Give the series a title'));
    if (schedule && !startAt) return setError(mt('Pick when the first part goes live'));
    if (
      schedule &&
      privacy === 'public' &&
      !window.confirm(
        mt(
          'Every part of "{{title}}" will go public on YouTube: the first on {{date}}, then one every {{every}}. Schedule them?',
          { title: title.trim(), date: new Date(startAt).toLocaleString(), every: everyLabel(everyHours, mt) },
        ),
      )
    )
      return;
    const form = new FormData();
    form.set('accountId', accountId);
    if (file) form.set('file', file);
    else form.set('sourceUrl', sourceUrl.trim());
    form.set('title', title.trim());
    form.set('titleTemplate', titleTemplate);
    if (description.trim()) form.set('description', description.trim());
    if (tags.trim()) form.set('tags', tags);
    form.set('partSeconds', String(partSeconds));
    form.set('vertical', String(vertical));
    form.set('privacy', privacy);
    if (playlistId) form.set('playlistId', playlistId);
    if (schedule) {
      form.set('startAt', new Date(startAt).toISOString());
      form.set('everyHours', String(everyHours));
    }
    setBusy(true);
    try {
      await youtubeStudioApi.split(form);
      setFile(null);
      setSourceUrl('');
      await loadJobs();
    } catch (e) {
      setError(e instanceof Error ? e.message : mt('Could not start the split'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <p className="sa-help">
        {mt(
          'Upload one long video. It is cut into parts and each part is scheduled as its own YouTube video (for example one Short every day at 6 pm). Parts up to 3 minutes in 9:16 become Shorts.',
        )}
      </p>

      <div className="social-form-row">
        <div className="social-form-group">
          <label htmlFor="yt-file">{mt('Video file')}</label>
          <input
            id="yt-file"
            className="input"
            type="file"
            accept="video/*"
            onChange={e => setFile(e.target.files?.[0] ?? null)}
          />
          <span className="sa-help">
            {mt('Big files upload slowly; for videos over ~500 MB a direct link is safer.')}
          </span>
        </div>
        <div className="social-form-group">
          <label htmlFor="yt-link">{mt('…or direct video link')}</label>
          <input
            id="yt-link"
            className="input"
            placeholder="https://…/video.mp4"
            value={sourceUrl}
            disabled={!!file}
            onChange={e => setSourceUrl(e.target.value)}
          />
          <span className="sa-help">{mt('Must download the file itself (not a YouTube or Drive page).')}</span>
        </div>
      </div>

      <div className="social-form-row">
        <div className="social-form-group">
          <label htmlFor="yt-title">{mt('Series title')}</label>
          <input
            id="yt-title"
            className="input"
            maxLength={100}
            value={title}
            onChange={e => setTitle(e.target.value)}
          />
        </div>
        <div className="social-form-group">
          <label htmlFor="yt-part-title">{mt('Title of each part')}</label>
          <input
            id="yt-part-title"
            className="input"
            value={titleTemplate}
            onChange={e => setTitleTemplate(e.target.value)}
          />
          <span className="sa-help">{mt('{title}, {part} and {total} are filled in.')}</span>
        </div>
      </div>

      <div className="social-form-group">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <label htmlFor="yt-description">{mt('Description')}</label>
          <button
            className="btn btn-secondary btn-sm"
            type="button"
            disabled={aiBusy || !title.trim()}
            onClick={writeWithAi}
          >
            <Sparkles size={13} /> {aiBusy ? mt('Writing…') : mt('Write title, description & tags with AI')}
          </button>
        </div>
        <textarea
          id="yt-description"
          className="input"
          rows={4}
          value={description}
          onChange={e => setDescription(e.target.value)}
        />
        <span className="sa-help">{mt('The channel footer from Settings is added below it automatically.')}</span>
      </div>

      <div className="social-form-row">
        <div className="social-form-group">
          <label htmlFor="yt-split-tags">{mt('Tags (comma separated)')}</label>
          <input id="yt-split-tags" className="input" value={tags} onChange={e => setTags(e.target.value)} />
        </div>
        <div className="social-form-group">
          <label htmlFor="yt-playlist">{mt('Add to playlist')}</label>
          <select id="yt-playlist" className="input" value={playlistId} onChange={e => setPlaylistId(e.target.value)}>
            <option value="">{mt('No playlist')}</option>
            {playlists.map(p => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
          {playlistError !== null && (
            <LoadError
              message={mt('Could not load your playlists: {{reason}}', { reason: playlistError })}
              onRetry={loadPlaylists}
            />
          )}
        </div>
      </div>

      <div className="social-form-row">
        <div className="social-form-group">
          <label htmlFor="yt-length">{mt('Length of each part')}</label>
          <select
            id="yt-length"
            className="input"
            value={partSeconds}
            onChange={e => choosePart(Number(e.target.value))}
          >
            {lengths(mt).map(l => (
              <option key={l.seconds} value={l.seconds}>
                {l.label}
              </option>
            ))}
          </select>
        </div>
        <div className="social-form-group">
          <label htmlFor="yt-split-privacy">{mt('Privacy')}</label>
          <select
            id="yt-split-privacy"
            className="input"
            value={privacy}
            onChange={e => setPickedPrivacy(e.target.value as YoutubePrivacy)}
          >
            <option value="public">{mt('Public')}</option>
            <option value="unlisted">{mt('Unlisted')}</option>
            <option value="private">{mt('Private')}</option>
          </select>
          {privacyError !== null && (
            <LoadError
              message={mt(
                'Could not load your default privacy, so Private is used unless you pick another: {{reason}}',
                { reason: privacyError },
              )}
              onRetry={loadDefaults}
            />
          )}
          {privacyError === null && !defaultPrivacy && !pickedPrivacy && (
            <span className="sa-help">{mt('Private until your default from Settings has loaded.')}</span>
          )}
        </div>
      </div>

      <label className="social-checkbox-row">
        <input type="checkbox" checked={vertical} onChange={e => setVertical(e.target.checked)} />
        {mt('Make it vertical 9:16 for Shorts (the video sits on a blurred background; slower to process)')}
      </label>

      <label className="social-checkbox-row">
        <input type="checkbox" checked={schedule} onChange={e => setSchedule(e.target.checked)} />
        {mt('Schedule the parts (otherwise they are saved as drafts in Scheduled Posts)')}
      </label>
      {schedule && (
        <div className="social-form-row">
          <div className="social-form-group">
            <label htmlFor="yt-start">{mt('First part goes live')}</label>
            <input
              id="yt-start"
              className="input"
              type="datetime-local"
              value={startAt}
              onChange={e => setStartAt(e.target.value)}
            />
          </div>
          <div className="social-form-group">
            <label htmlFor="yt-every">{mt('Then one part every')}</label>
            <select
              id="yt-every"
              className="input"
              value={everyHours}
              onChange={e => setEveryHours(Number(e.target.value))}
            >
              {[1, 3, 6, 12, 24, 48, 72, 168].map(h => (
                <option key={h} value={h}>
                  {everyLabel(h, mt)}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}

      {error && (
        <div className="sa-error" role="alert">
          {error}
        </div>
      )}
      <div className="sa-actions">
        <button className="btn btn-primary" disabled={busy} onClick={submit}>
          <Scissors size={14} /> {busy ? mt('Uploading…') : mt('Split & schedule')}
        </button>
      </div>

      {jobsError !== null && (
        <LoadError
          message={mt('Could not load your split videos: {{reason}}', { reason: jobsError })}
          onRetry={() => void loadJobs()}
        />
      )}
      {jobs.length > 0 && (
        <table className="social-table" style={{ marginTop: '1rem' }}>
          <thead>
            <tr>
              <th>{mt('Series')}</th>
              <th>{mt('Status')}</th>
              <th>{mt('Parts')}</th>
              <th>{mt('Started')}</th>
            </tr>
          </thead>
          <tbody>
            {jobs.map(j => (
              <tr key={j.id}>
                <td>{j.title}</td>
                <td>
                  {statusLabels(mt)[j.status]}
                  {j.error && <div className="sa-error">{j.error}</div>}
                </td>
                <td>{j.parts ?? '—'}</td>
                <td>{new Date(j.startedAt).toLocaleString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
