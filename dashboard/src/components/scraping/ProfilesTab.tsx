import { useEffect, useState, type ReactNode } from 'react';
import { Download, Play, Search, Trash2 } from 'lucide-react';
import { scrapingApi } from '../../services/api';
import type { Profile, ProfileAccount, Sourced } from '../../types/profile';
import { saveBlob } from './form';
import { webLink } from './instagram';
import { JobView } from './JobView';
import { firstValues, pastedLines, PLATFORM_LABEL } from './profile';
import { ProfileMarketing } from './ProfileMarketing';

const message = (err: unknown, otherwise: string) => (err instanceof Error ? err.message : otherwise);

/** The site's name in an address, or the text itself when it is no web address. */
const host = (url: string) => {
  try {
    return webLink(url) ? new URL(url).hostname : url;
  } catch {
    return url;
  }
};

/** A link when the address is a web one, plain text otherwise. */
function WebLink({ url, className, children }: { url: string; className?: string; children: ReactNode }) {
  const href = webLink(url);
  return href ? (
    <a className={className} href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  ) : (
    <span className={className}>{children}</span>
  );
}

function Values({ title, list }: { title: string; list: Sourced[] }) {
  if (!list.length) return null;
  return (
    <>
      <strong>{title}</strong>
      <ul className="sc-urls">
        {list.map((item, i) => (
          <li key={i}>
            {item.value}{' '}
            <span className="sa-muted">
              {item.from === 'given' ? (
                'given by you'
              ) : (
                <>
                  from <WebLink url={item.from}>{host(item.from)}</WebLink>
                </>
              )}
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}

const accountChip = (account: ProfileAccount, i: number) => (
  <WebLink key={i} className="sa-chip" url={account.url}>
    {PLATFORM_LABEL[account.platform]}
  </WebLink>
);

/** Everything known about one profile, each value with where it was read. */
function ProfileView({ profile, onChanged }: { profile: Profile; onChanged: (profile: Profile) => void }) {
  const { data } = profile;
  return (
    <section className="sa-panel" aria-label={`Profile ${profile.name}`}>
      <div className="sa-card-head">
        <strong>{profile.name}</strong>
      </div>
      <Values title="Names" list={data.names} />
      <Values title="Phones" list={data.phones} />
      <Values title="Emails" list={data.emails} />
      <Values title="Address" list={data.addresses} />
      {data.about && (
        <>
          <strong>About</strong>
          <p>{data.about}</p>
        </>
      )}
      {!!data.keywords.length && (
        <>
          <strong>Keywords</strong>
          <p>{data.keywords.join(', ')}</p>
        </>
      )}
      <ProfileMarketing profile={profile} onChanged={onChanged} />
      {!!data.accounts.length && (
        <>
          <strong>Accounts</strong>
          <ul className="sc-urls">
            {data.accounts.map((a, i) => (
              <li key={i}>
                {PLATFORM_LABEL[a.platform]}: {a.handle} <WebLink url={a.url}>{a.url}</WebLink>
              </li>
            ))}
          </ul>
        </>
      )}
      {!!data.sources.length && (
        <>
          <strong>Read</strong>
          <ul className="sc-urls">
            {data.sources.map(s => (
              <li key={s.key}>
                <WebLink url={s.url}>{s.title || s.url}</WebLink>, {s.pages} page{s.pages === 1 ? '' : 's'},{' '}
                {new Date(s.readAt).toLocaleDateString()}
              </li>
            ))}
          </ul>
        </>
      )}
      {!!data.links.length && (
        <>
          <strong>Other links (not read)</strong>
          <ul className="sc-urls">
            {data.links.map((l, i) => (
              <li key={i}>
                <WebLink url={l.url}>{l.text || l.url}</WebLink>
              </li>
            ))}
          </ul>
        </>
      )}
      {!!data.people.length && (
        <>
          <strong>People</strong>
          <div className="sa-table-wrap">
            <table className="sa-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Phones</th>
                  <th>Emails</th>
                  <th>Details</th>
                  <th>From</th>
                </tr>
              </thead>
              <tbody>
                {data.people.map((p, i) => (
                  <tr key={i}>
                    <td>{p.name}</td>
                    <td>{p.phones.join(', ')}</td>
                    <td>{p.emails.join(', ')}</td>
                    <td>{p.details}</td>
                    <td>
                      <WebLink url={p.from}>{host(p.from)}</WebLink>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {!!data.notes.length && (
        <>
          <strong>Notes of the last build</strong>
          <ul className="sc-urls">
            {data.notes.map((note, i) => (
              <li key={i}>{note}</li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

/** Links of a business or a person in; one profile per line out, kept in a searchable list. */
export function ProfilesTab({ jobId, onStarted }: { jobId?: string; onStarted: (id: string) => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [buildError, setBuildError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  // The search of the last press of Search: the list, "Show more" and the download all use it.
  const [asked, setAsked] = useState('');
  const [version, setVersion] = useState(0);
  const [list, setList] = useState<{ total: number; profiles: Profile[] } | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // A counter, so that the job's onFinished (kept from an earlier render) still loads the current search.
  const reload = () => setVersion(v => v + 1);

  useEffect(() => {
    let alive = true;
    scrapingApi
      .profiles(asked)
      .then(page => {
        if (!alive) return;
        setList(page);
        setError(null);
      })
      .catch((err: unknown) => {
        if (alive) setError(message(err, 'Could not load the profiles'));
      });
    return () => {
      alive = false;
    };
  }, [asked, version]);

  const build = async (e: React.FormEvent) => {
    e.preventDefault();
    const pasted = pastedLines(text);
    setBuildError(pasted.error);
    if (pasted.error) return;
    setBusy(true);
    try {
      onStarted((await scrapingApi.buildProfiles(pasted.lines)).id);
    } catch (err) {
      setBuildError(message(err, 'Could not start'));
    } finally {
      setBusy(false);
    }
  };

  const run = (fn: () => Promise<unknown>, otherwise: string) => {
    setError(null);
    fn().catch((err: unknown) => setError(message(err, otherwise)));
  };

  const remove = (profile: Profile) => {
    if (!window.confirm('Delete this profile? This cannot be undone.')) return;
    run(async () => {
      await scrapingApi.removeProfile(profile.id);
      if (openId === profile.id) setOpenId(null);
      reload();
    }, 'Could not delete');
  };

  const showMore = (shown: NonNullable<typeof list>) =>
    run(async () => {
      const more = await scrapingApi.profiles(asked, shown.profiles.length);
      // Dropped when the list changed while this page was on its way.
      setList(now => (now === shown ? { total: more.total, profiles: [...now.profiles, ...more.profiles] } : now));
    }, 'Could not load more');

  const open = list?.profiles.find(p => p.id === openId);

  return (
    <>
      <section className="sa-panel">
        <p className="sa-help">
          Paste the links of a business or a person: its website, its link-in-bio page, its social accounts. One profile
          per line; put all links of the same one on one line. Artha reads the website and the link-in-bio page for the
          name, phone numbers, emails and address, and keeps the social accounts as links. Social sites themselves are
          not read here: open them in their own tabs.
        </p>
        <form className="sa-form" onSubmit={build}>
          <label>
            Links
            <textarea
              className="input"
              rows={5}
              placeholder={'https://example.in https://www.instagram.com/example\nhttps://beacons.ai/another'}
              value={text}
              onChange={e => setText(e.target.value)}
            />
          </label>
          <div>
            <button className="btn btn-primary" type="submit" disabled={busy}>
              <Play size={14} /> {busy ? 'Starting…' : 'Build profiles'}
            </button>
          </div>
          {buildError && (
            <p className="sa-error" role="alert">
              {buildError}
            </p>
          )}
        </form>
      </section>
      {jobId && <JobView key={jobId} jobId={jobId} onFinished={reload} />}
      <section className="sa-panel">
        <form
          className="sa-form sa-inline"
          onSubmit={e => {
            e.preventDefault();
            setAsked(search.trim());
            reload();
          }}
        >
          <label className="sa-grow">
            Search
            <input
              className="input"
              maxLength={200}
              placeholder="A name, phone, email or word"
              value={search}
              onChange={e => setSearch(e.target.value)}
            />
          </label>
          <button className="btn btn-primary" type="submit">
            <Search size={14} /> Search
          </button>
        </form>
        <div className="sa-row-actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() =>
              run(async () => saveBlob(await scrapingApi.exportProfiles(asked), 'profiles.csv'), 'Could not download')
            }
          >
            <Download size={14} /> Download CSV
          </button>
          {list && (
            <span className="sa-muted">
              {list.total} profile{list.total === 1 ? '' : 's'}
            </span>
          )}
        </div>
        {error && (
          <p className="sa-error" role="alert">
            {error}
          </p>
        )}
        {list && !list.profiles.length && (
          <p className="sa-empty">
            {asked ? `Nothing found for "${asked}".` : 'No profiles yet. Paste links above to build the first one.'}
          </p>
        )}
        {!!list?.profiles.length && (
          <div className="sa-table-wrap">
            <table className="sa-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Kind</th>
                  <th>Phones</th>
                  <th>Emails</th>
                  <th>Accounts</th>
                  <th>Read from</th>
                  <th>Updated</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {list.profiles.map(p => (
                  <tr key={p.id}>
                    <td>{p.name}</td>
                    <td>{p.data.brief?.category ?? ''}</td>
                    <td>{firstValues(p.data.phones)}</td>
                    <td>{firstValues(p.data.emails)}</td>
                    <td>{p.data.accounts.map(accountChip)}</td>
                    <td>{p.data.sources.map(s => host(s.url)).join(', ')}</td>
                    <td>{new Date(p.updatedAt).toLocaleDateString()}</td>
                    <td>
                      <div className="sa-row-actions">
                        <button
                          type="button"
                          className="btn btn-secondary"
                          aria-expanded={openId === p.id}
                          onClick={() => setOpenId(openId === p.id ? null : p.id)}
                        >
                          {openId === p.id ? 'Close' : 'Open'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary"
                          aria-label={`Delete profile ${p.name}`}
                          onClick={() => remove(p)}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {list && list.total > list.profiles.length && (
          <button type="button" className="btn btn-secondary" onClick={() => showMore(list)}>
            Show more ({list.total - list.profiles.length} left)
          </button>
        )}
      </section>
      {open && (
        <ProfileView
          key={open.id}
          profile={open}
          onChanged={updated =>
            setList(now => now && { ...now, profiles: now.profiles.map(p => (p.id === updated.id ? updated : p)) })
          }
        />
      )}
    </>
  );
}
