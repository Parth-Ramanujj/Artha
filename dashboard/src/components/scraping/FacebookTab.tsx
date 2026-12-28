import { useState } from 'react';
import { Download, Search } from 'lucide-react';
import { scrapingApi } from '../../services/api';
import type { FacebookAd, FacebookComment, FacebookPage, FacebookPost } from '../../types/meta';
import { AdGrid, AdsByHand } from './FacebookAds';
import { saveBlob } from './form';
import { askError, webLink } from './instagram';
import { Picture } from './InstagramTab';
import { day, number, rowsCsv } from './meta';

interface Posts {
  page: FacebookPage;
  rows: FacebookPost[];
  next: string | null;
}
interface Comments {
  post: FacebookPost;
  rows: FacebookComment[];
  next: string | null;
}

interface Ads {
  /** What was asked: a name, or an account's number. */
  who: string;
  /** The account, when the ads are only its own. */
  account: string | null;
  rows: FacebookAd[];
  next: string | null;
  /** Some were pasted by hand. */
  pasted?: boolean;
}

const FIELDS = {
  page: { label: 'Page name or link', example: 'facebook.com/Meta' },
  search: { label: 'Words in the name', example: 'health insurance' },
  ads: { label: 'Account name or link', example: 'Policybazaar' },
};

/** Public Facebook Pages from Meta's own API. It needs Meta's approval first (App Review). */
export function FacebookTab() {
  const [kind, setKind] = useState<'page' | 'search' | 'ads'>('page');
  const [text, setText] = useState('');
  const [pages, setPages] = useState<FacebookPage[] | null>(null);
  const [page, setPage] = useState<FacebookPage | null>(null);
  const [posts, setPosts] = useState<Posts | null>(null);
  const [comments, setComments] = useState<Comments | null>(null);
  const [ads, setAds] = useState<Ads | null>(null);
  /** Whose ads SerpApi could not give, to get by hand. */
  const [byHand, setByHand] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const work = async (job: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await job();
    } catch (err) {
      setError(askError(err));
    } finally {
      setBusy(false);
    }
  };

  const clear = () => {
    setPages(null);
    setPage(null);
    setPosts(null);
    setComments(null);
    setAds(null);
    setByHand(null);
  };

  const open = (what: 'page' | 'search', q: string) =>
    work(async () => {
      setKind(what);
      setText(q);
      clear();
      const found = await scrapingApi.facebook(what, q);
      setPages(found.pages ?? null);
      setPage(found.page ?? null);
    });

  const getPosts = (of: FacebookPage, from?: Posts) =>
    work(async () => {
      setComments(null);
      setAds(null);
      setByHand(null);
      const found = await scrapingApi.facebook('posts', of.id, from?.next ?? '');
      setPosts({ page: of, rows: [...(from?.rows ?? []), ...(found.posts ?? [])], next: found.next_cursor ?? null });
    });

  const getComments = (of: FacebookPost, from?: Comments) =>
    work(async () => {
      const found = await scrapingApi.facebook('comments', of.id, from?.next ?? '');
      const rows = [...(from?.rows ?? []), ...(found.comments ?? [])];
      setComments({ post: of, rows, next: found.next_cursor ?? null });
    });

  const getAds = (who: string, account: string | null, from?: Ads) =>
    work(async () => {
      if (!from) {
        setPosts(null);
        setComments(null);
        setAds(null);
      }
      setByHand(null);
      const found = await scrapingApi.facebook('ads', who, from?.next ?? '').catch((err: { status?: number }) => {
        if (err.status === 429 || err.status === 503) setByHand(who);
        throw err;
      });
      setAds({
        who: found.account?.id ?? who,
        account: found.account?.name ?? account,
        rows: [...(from?.rows ?? []), ...(found.ads ?? [])],
        next: found.next_cursor ?? null,
      });
    });

  const addPasted = (who: string, pasted: FacebookAd[]) => {
    const rows = ads?.rows ?? [];
    const have = new Set(rows.map(ad => ad.id));
    setAds({
      who,
      account: ads?.account ?? null,
      rows: [...rows, ...pasted.filter(ad => !have.has(ad.id))],
      next: ads?.next ?? null,
      pasted: true,
    });
    setError('');
  };

  return (
    <section className="sa-panel">
      <p className="sa-help">
        See any public Facebook Page, its posts and the comments on them. Page data comes from Meta&apos;s own API, ads
        from SerpApi. Nothing is saved. Facebook does not say who commented. Until Meta approves the app, only Pages of
        the app&apos;s own team can be read. Only the super admin sees this tab.
      </p>
      <form
        className="sa-form"
        onSubmit={e => {
          e.preventDefault();
          if (kind !== 'ads') return void open(kind, text);
          clear();
          void getAds(text, null);
        }}
      >
        <div className="sa-form sa-inline">
          <label>
            What to get
            <select className="input" value={kind} onChange={e => setKind(e.target.value as typeof kind)}>
              <option value="page">A Page</option>
              <option value="search">Find Pages</option>
              <option value="ads">Ads of an account</option>
            </select>
          </label>
          <label className="sa-grow">
            {FIELDS[kind].label}
            <input
              className="input"
              required
              maxLength={500}
              placeholder={FIELDS[kind].example}
              value={text}
              onChange={e => setText(e.target.value)}
            />
          </label>
          <button className="btn btn-primary" type="submit" disabled={busy}>
            <Search size={14} aria-hidden /> {busy ? 'Reading…' : 'Get'}
          </button>
        </div>
        {kind === 'ads' && (
          <p className="sa-help">
            The ads now running in India on Facebook and Instagram. Type the account&apos;s name exactly as Facebook
            shows it. The ads come from SerpApi, not from Meta&apos;s API: a new name uses up to 2 of your SerpApi
            searches, and each Load more uses 1.
          </p>
        )}
      </form>
      {error && (
        <p className="sa-error" role="alert">
          {error}
        </p>
      )}
      {byHand !== null && <AdsByHand who={byHand} onAds={pasted => addPasted(byHand, pasted)} />}
      {pages && (
        <>
          <p className="sa-help" role="status">
            {pages.length ? `${pages.length} Pages.` : 'Facebook finds no Page with these words.'}
          </p>
          <div className="sa-actions">
            {pages.map(p => (
              <button
                key={p.id}
                type="button"
                className="sa-chip"
                disabled={busy}
                onClick={() => void open('page', p.id)}
              >
                {p.name}
              </button>
            ))}
          </div>
        </>
      )}
      {page && (
        <>
          <Details page={page} />
          <div className="sa-actions">
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void getPosts(page)}>
              Posts
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={busy}
              onClick={() => void getAds(page.id, page.name)}
            >
              Ads
            </button>
          </div>
        </>
      )}
      {ads && (
        <>
          <p className="sa-help" role="status">
            {!ads.rows.length
              ? 'No ads are running in India for this. Try the name exactly as Facebook shows it.'
              : ads.pasted
                ? `${ads.rows.length} ads, with the ones you pasted.`
                : ads.account
                  ? `Ads of ${ads.account}: ${ads.rows.length}.`
                  : `${ads.rows.length} ads with these words, of any account. Press an account's name to see only its ads.`}
          </p>
          <AdGrid ads={ads.rows} busy={busy} onAccount={ad => void getAds(ad.account_id, ad.account)} />
          <div className="sa-actions">
            {ads.next && (
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() => void getAds(ads.who, ads.account, ads)}
              >
                {busy ? 'Reading…' : 'Load more'}
              </button>
            )}
            <Csv
              rows={ads.rows}
              name={`ads-${(ads.account ?? ads.who).replace(/[^\p{L}\p{N}]+/gu, '-').slice(0, 60)}`}
            />
          </div>
        </>
      )}
      {posts && !comments && (
        <>
          <PostTable posts={posts.rows} busy={busy} onComments={p => void getComments(p)} />
          <div className="sa-actions">
            {posts.next && (
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() => void getPosts(posts.page, posts)}
              >
                {busy ? 'Reading…' : 'Load more'}
              </button>
            )}
            <Csv rows={posts.rows} name={`posts-${posts.page.username ?? posts.page.id}`} />
          </div>
        </>
      )}
      {comments && (
        <>
          <p className="sa-help">
            <button type="button" className="sa-chip" onClick={() => setComments(null)}>
              ← Back to posts
            </button>{' '}
            Comments on: {comments.post.text?.slice(0, 120) || 'a post without text'}
          </p>
          <CommentTable comments={comments.rows} />
          <div className="sa-actions">
            {comments.next && (
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() => void getComments(comments.post, comments)}
              >
                {busy ? 'Reading…' : 'Load more'}
              </button>
            )}
            <Csv rows={comments.rows} name={`comments-${comments.post.id}`} />
          </div>
        </>
      )}
    </section>
  );
}

function Csv({ rows, name }: { rows: object[]; name: string }) {
  if (!rows.length) return null;
  return (
    <button
      type="button"
      className="btn btn-secondary"
      // The byte-order mark is what makes Excel read a CSV as UTF-8.
      onClick={() => saveBlob(new Blob([`\uFEFF${rowsCsv(rows)}`], { type: 'text/csv' }), `facebook-${name}.csv`)}
    >
      <Download size={14} aria-hidden /> CSV
    </button>
  );
}

function Details({ page: p }: { page: FacebookPage }) {
  const website = webLink(p.website);
  return (
    <div className="sc-ig-profile">
      {webLink(p.picture) && <Picture src={p.picture ?? ''} alt="" />}
      <div>
        <strong>{p.name}</strong> {p.username && `@${p.username}`}
        <p className="sa-help">
          {number(p.followers)} followers · {number(p.likes)} likes
          {p.category && ` · ${p.category}`}
        </p>
        {p.about && <p className="sc-ig-bio">{p.about}</p>}
        {website && (
          <p>
            <a href={website} target="_blank" rel="noopener noreferrer">
              {website}
            </a>
          </p>
        )}
        <p className="sa-help">
          <a href={webLink(p.link)} target="_blank" rel="noopener noreferrer">
            Open on Facebook, to follow it
          </a>
        </p>
      </div>
    </div>
  );
}

function PostTable({
  posts,
  busy,
  onComments,
}: {
  posts: FacebookPost[];
  busy: boolean;
  onComments: (post: FacebookPost) => void;
}) {
  if (!posts.length) return <p className="sa-muted">Facebook shows no posts here.</p>;
  return (
    <>
      <p className="sa-help" role="status">
        {posts.length.toLocaleString()} posts.
      </p>
      <div className="sa-table-wrap">
        <table className="sa-table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Post</th>
              <th>Reactions</th>
              <th>Shares</th>
              <th>Comments</th>
              <th>On Facebook</th>
            </tr>
          </thead>
          <tbody>
            {posts.map(p => (
              <tr key={p.id}>
                <td>{day(p.created_at)}</td>
                <td className="sc-comment">
                  {!p.by_page && <span className="sa-muted">By a visitor: </span>}
                  {p.text ?? <span className="sa-muted">No text</span>}
                </td>
                <td>{number(p.reactions)}</td>
                <td>{number(p.shares)}</td>
                <td>
                  {p.comments === 0 ? (
                    '0'
                  ) : (
                    <button type="button" className="sa-chip" disabled={busy} onClick={() => onComments(p)}>
                      Read {number(p.comments)}
                    </button>
                  )}
                </td>
                <td>
                  {webLink(p.link) && (
                    <a href={webLink(p.link)} target="_blank" rel="noopener noreferrer">
                      Open
                    </a>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function CommentTable({ comments }: { comments: FacebookComment[] }) {
  if (!comments.length) return <p className="sa-muted">Facebook shows no comments here.</p>;
  return (
    <>
      <p className="sa-help" role="status">
        {comments.length.toLocaleString()} comments.
      </p>
      <div className="sa-table-wrap">
        <table className="sa-table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Comment</th>
              <th>Likes</th>
              <th>Replies</th>
            </tr>
          </thead>
          <tbody>
            {comments.map((c, i) => (
              // Facebook gives these comments no id.
              <tr key={i}>
                <td>{day(c.created_at)}</td>
                <td className="sc-comment">{c.text}</td>
                <td>{number(c.likes)}</td>
                <td>{number(c.replies)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
