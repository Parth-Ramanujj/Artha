import type { InstagramFollower } from '../../types/instagram';
import { readFollowers } from './followersFile';
import type { Open } from './InstagramTab';

/** More rows than this make the page slow; the CSV has everyone. */
const ROWS = 500;

interface FollowersFileProps {
  onRead: (followers: InstagramFollower[]) => void;
  onError: (message: string) => void;
}

/** Instagram gives an account's owner the whole list as a file; without a login it gives nobody more than the number. */
export function FollowersFile({ onRead, onError }: FollowersFileProps) {
  return (
    <div className="sa-form">
      <p className="sa-help">
        Instagram shows who follows an account only after a login, so this works for your own account, with the file
        Instagram makes for you:
      </p>
      <ol className="sa-help">
        <li>
          Open{' '}
          <a href="https://accountscenter.instagram.com/info_and_permissions/dyi/" target="_blank" rel="noreferrer">
            Instagram&apos;s export page
          </a>
          , press Create export, choose your account and Export to device.
        </li>
        <li>Choose only “Followers and following”, the date range “All time” and the format “JSON”, and start it.</li>
        <li>Instagram emails you when it is ready. Download the ZIP and choose it here, without unzipping.</li>
      </ol>
      <label>
        File from Instagram
        <input
          type="file"
          className="input"
          multiple
          accept=".zip,.json,.html"
          onChange={e => {
            const files = [...(e.target.files ?? [])];
            // So that choosing the same file again, after a fix, is noticed.
            e.target.value = '';
            if (files.length) readFollowers(files).then(onRead, (err: Error) => onError(err.message));
          }}
        />
      </label>
      <p className="sa-help">The file is read on this computer. It is not uploaded or saved.</p>
    </div>
  );
}

/** Opens the account on Instagram, where the user presses Follow: Instagram offers apps no way to follow. */
export function FollowLink({ username, className = 'sa-chip' }: { username?: string | null; className?: string }) {
  if (!username) return null;
  return (
    <a
      href={`https://www.instagram.com/${encodeURIComponent(username)}/`}
      target="_blank"
      rel="noopener noreferrer"
      className={className}
      aria-label={`Follow @${username} on Instagram`}
      title="Opens Instagram: press Follow there"
    >
      Follow ↗
    </a>
  );
}

export function Followers({ followers, open }: { followers: InstagramFollower[]; open: Open }) {
  if (!followers.length) return <p className="sa-muted">The file has no followers in it. Was “All time” chosen?</p>;
  return (
    <>
      <p className="sa-help" role="status">
        Followers: {followers.length.toLocaleString()}, newest first.
        {followers.length > ROWS && ` The first ${ROWS} are shown; the CSV has everyone.`} If your profile shows more,
        make the file again with the date range “All time”.
      </p>
      <div className="sa-table-wrap">
        <table className="sa-table">
          <thead>
            <tr>
              <th>User</th>
              <th>Following since</th>
            </tr>
          </thead>
          <tbody>
            {followers.slice(0, ROWS).map(f => (
              <tr key={f.username}>
                <td>
                  <button type="button" className="sa-chip" onClick={() => open('profile', f.username)}>
                    @{f.username}
                  </button>
                  <FollowLink username={f.username} />
                </td>
                <td>{f.followed_at && new Date(f.followed_at).toLocaleDateString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
