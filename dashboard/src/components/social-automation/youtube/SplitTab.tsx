import { useCallback, useEffect, useState } from 'react';
import { Scissors, Sparkles } from 'lucide-react';
import { youtubeStudioApi } from '../../../services/api';
import type { SplitJob, YoutubePrivacy } from '../../../types/youtubeStudio';

const LENGTHS = [
  { seconds: 60, label: '60 sec (Shorts)' },
  { seconds: 180, label: '3 min (long Shorts)' },
  { seconds: 300, label: '5 min' },
  { seconds: 600, label: '10 min' },
  { seconds: 900, label: '15 min' },
];
const SHORTS_MAX = 180;
const ACTIVE = ['downloading', 'splitting', 'saving'];

/** "2026-12-01T18:00" for a datetime-local input, defaulting to tomorrow 6 pm. */
function tomorrowEvening(): string {
  const d = new Date(Date.now() + 86_400_000);
  d.setHours(18, 0, 0, 0);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function SplitTab({ accountId, onCreated }: { accountId: string; onCreated: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [sourceUrl, setSourceUrl] = useState('');
  const [title, setTitle] = useState('');
  const [titleTemplate, setTitleTemplate] = useState('{title} | Part {part}/{total}');
  const [description, setDescription] = useState('');
  const [tags, setTags] = useState('');
  const [partSeconds, setPartSeconds] = useState(60);
  const [vertical, setVertical] = useState(true);
  const [privacy, setPrivacy] = useState<YoutubePrivacy>('public');
  const [playlistId, setPlaylistId] = useState('');
  const [schedule, setSchedule] = useState(true);
  const [startAt, setStartAt] = useState(tomorrowEvening);
  const [everyHours, setEveryHours] = useState(24);
  const [playlists, setPlaylists] = useState<Array<{ id: string; title: string }>>([]);
  const [jobs, setJobs] = useState<SplitJob[]>([]);
  const [busy, setBusy] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadJobs = useCallback(
    () =>
      youtubeStudioApi
        .jobs()
        .then(setJobs)
        .catch(() => undefined),
    [],
  );

  useEffect(() => {
    void loadJobs();
    youtubeStudioApi
      .playlists(accountId)
      .then(setPlaylists)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Could not reach YouTube'));
  }, [accountId, loadJobs]);

  // Poll while a job runs; tell the page to reload posts when one finishes.
  const running = jobs.some(j => ACTIVE.includes(j.status));
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      void youtubeStudioApi.jobs().then(next => {
        if (next.some(j => j.status === 'done' && jobs.find(o => o.id === j.id)?.status !== 'done')) onCreated();
        setJobs(next);
      });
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
      setError(e instanceof Error ? e.message : 'AI failed');
    } finally {
      setAiBusy(false);
    }
  };

  const submit = async () => {
    setError(null);
    if (!file && !sourceUrl.trim()) return setError('Choose a video file or paste a direct video link');
    if (!title.trim()) return setError('Give the series a title');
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
      setError(e instanceof Error ? e.message : 'Could not start the split');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <p className="sa-help">
        Upload one long video. It is cut into parts and each part is scheduled as its own YouTube video (for example one
        Short every day at 6 pm). Parts up to 3 minutes in 9:16 become Shorts.
      </p>

      <div className="social-form-row">
        <div className="social-form-group">
          <label>Video file</label>
          <input className="input" type="file" accept="video/*" onChange={e => setFile(e.target.files?.[0] ?? null)} />
          <span className="sa-help">Big files upload slowly; for videos over ~500 MB a direct link is safer.</span>
        </div>
        <div className="social-form-group">
          <label>…or direct video link</label>
          <input
            className="input"
            placeholder="https://…/video.mp4"
            value={sourceUrl}
            disabled={!!file}
            onChange={e => setSourceUrl(e.target.value)}
          />
          <span className="sa-help">Must download the file itself (not a YouTube or Drive page).</span>
        </div>
      </div>

      <div className="social-form-row">
        <div className="social-form-group">
          <label>Series title</label>
          <input className="input" maxLength={100} value={title} onChange={e => setTitle(e.target.value)} />
        </div>
        <div className="social-form-group">
          <label>Title of each part</label>
          <input className="input" value={titleTemplate} onChange={e => setTitleTemplate(e.target.value)} />
          <span className="sa-help">
            {'{title}'}, {'{part}'} and {'{total}'} are filled in.
          </span>
        </div>
      </div>

      <div className="social-form-group">
        <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          Description
          <button
            className="btn btn-secondary btn-sm"
            type="button"
            disabled={aiBusy || !title.trim()}
            onClick={writeWithAi}
          >
            <Sparkles size={13} /> {aiBusy ? 'Writing…' : 'Write title, description & tags with AI'}
          </button>
        </label>
        <textarea className="input" rows={4} value={description} onChange={e => setDescription(e.target.value)} />
        <span className="sa-help">The channel footer from Settings is added below it automatically.</span>
      </div>

      <div className="social-form-row">
        <div className="social-form-group">
          <label>Tags (comma separated)</label>
          <input className="input" value={tags} onChange={e => setTags(e.target.value)} />
        </div>
        <div className="social-form-group">
          <label>Add to playlist</label>
          <select className="input" value={playlistId} onChange={e => setPlaylistId(e.target.value)}>
            <option value="">No playlist</option>
            {playlists.map(p => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="social-form-row">
        <div className="social-form-group">
          <label>Length of each part</label>
          <select className="input" value={partSeconds} onChange={e => choosePart(Number(e.target.value))}>
            {LENGTHS.map(l => (
              <option key={l.seconds} value={l.seconds}>
                {l.label}
              </option>
            ))}
          </select>
        </div>
        <div className="social-form-group">
          <label>Privacy</label>
          <select className="input" value={privacy} onChange={e => setPrivacy(e.target.value as YoutubePrivacy)}>
            <option value="public">Public</option>
            <option value="unlisted">Unlisted</option>
            <option value="private">Private</option>
          </select>
        </div>
      </div>

      <label className="social-checkbox-row">
        <input type="checkbox" checked={vertical} onChange={e => setVertical(e.target.checked)} />
        Make it vertical 9:16 for Shorts (the video sits on a blurred background; slower to process)
      </label>

      <label className="social-checkbox-row">
        <input type="checkbox" checked={schedule} onChange={e => setSchedule(e.target.checked)} />
        Schedule the parts (otherwise they are saved as drafts in Scheduled Posts)
      </label>
      {schedule && (
        <div className="social-form-row">
          <div className="social-form-group">
            <label>First part goes live</label>
            <input className="input" type="datetime-local" value={startAt} onChange={e => setStartAt(e.target.value)} />
          </div>
          <div className="social-form-group">
            <label>Then one part every</label>
            <select className="input" value={everyHours} onChange={e => setEveryHours(Number(e.target.value))}>
              {[1, 3, 6, 12, 24, 48, 72, 168].map(h => (
                <option key={h} value={h}>
                  {h < 24 ? `${h} hour${h > 1 ? 's' : ''}` : h === 168 ? '1 week' : `${h / 24} day${h > 24 ? 's' : ''}`}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}

      {error && <div className="sa-error">{error}</div>}
      <div className="sa-actions">
        <button className="btn btn-primary" disabled={busy} onClick={submit}>
          <Scissors size={14} /> {busy ? 'Uploading…' : 'Split & schedule'}
        </button>
      </div>

      {jobs.length > 0 && (
        <table className="social-table" style={{ marginTop: '1rem' }}>
          <thead>
            <tr>
              <th>Series</th>
              <th>Status</th>
              <th>Parts</th>
              <th>Started</th>
            </tr>
          </thead>
          <tbody>
            {jobs.map(j => (
              <tr key={j.id}>
                <td>{j.title}</td>
                <td>
                  {j.status}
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
