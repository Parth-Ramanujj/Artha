import { useState } from 'react';
import { scrapingApi } from '../../services/api';
import type { FacebookAd } from '../../types/meta';
import type { Profile } from '../../types/profile';
import { AdGrid, AdsByHand } from './FacebookAds';
import { askError } from './instagram';
import { adsQuery } from './profile';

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

function Words({ title, list }: { title: string; list: string[] }) {
  if (!list.length) return null;
  return (
    <>
      <strong>{title}</strong>
      <div className="sa-actions">
        {list.map(word => (
          <span key={word} className="sa-chip">
            {word}
          </span>
        ))}
      </div>
    </>
  );
}

/** The ads the business runs now, from the Facebook tab's ads list. Nothing is saved. */
function ProfileAds({ profile }: { profile: Profile }) {
  const [text, setText] = useState(() => adsQuery(profile));
  const [ads, setAds] = useState<Ads | null>(null);
  /** Whose ads SerpApi could not give, to get by hand. */
  const [byHand, setByHand] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const getAds = async (who: string, account: string | null, from?: Ads) => {
    setBusy(true);
    setError('');
    setByHand(null);
    if (!from) setAds(null);
    try {
      const found = await scrapingApi.facebook('ads', who, from?.next ?? '');
      setAds({
        who: found.account?.id ?? who,
        account: found.account?.name ?? account,
        rows: [...(from?.rows ?? []), ...(found.ads ?? [])],
        next: found.next_cursor ?? null,
      });
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === 429 || status === 503) setByHand(who);
      setError(askError(err));
    } finally {
      setBusy(false);
    }
  };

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
    <>
      <strong>Ads it runs now</strong>
      <form
        className="sa-form sa-inline"
        onSubmit={e => {
          e.preventDefault();
          void getAds(text.trim(), null);
        }}
      >
        <label className="sa-grow">
          Account name or Page number
          <input className="input" required maxLength={500} value={text} onChange={e => setText(e.target.value)} />
        </label>
        <button className="btn btn-secondary" type="submit" disabled={busy}>
          {busy ? 'Reading…' : 'Get ads'}
        </button>
      </form>
      <p className="sa-help">
        The ads now running in India on Facebook and Instagram, from SerpApi. Type the account&apos;s name exactly as
        Facebook shows it. A new name uses up to 2 of your SerpApi searches, a Page number 1, and each Load more 1.
        Nothing of the ads is saved.
      </p>
      {error && (
        <p className="sa-error" role="alert">
          {error}
        </p>
      )}
      {byHand !== null && <AdsByHand who={byHand} onAds={pasted => addPasted(byHand, pasted)} />}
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
          {ads.next && (
            <div className="sa-actions">
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() => void getAds(ads.who, ads.account, ads)}
              >
                {busy ? 'Reading…' : 'Load more'}
              </button>
            </div>
          )}
        </>
      )}
    </>
  );
}

/** What an AI says the business sells and who buys from it, and the ads it runs now. */
export function ProfileMarketing({ profile, onChanged }: { profile: Profile; onChanged: (profile: Profile) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { brief, sources } = profile.data;

  const make = async () => {
    setBusy(true);
    setError('');
    try {
      onChanged(await scrapingApi.profileBrief(profile.id));
    } catch (err) {
      setError(askError(err));
    } finally {
      setBusy(false);
    }
  };

  const lines = brief
    ? [
        ['Kind of business', brief.category],
        ['Sells', brief.sells.join('; ')],
        ['Buyers', brief.buyers.join('; ')],
        ['Places', brief.places.join('; ')],
      ].filter(([, value]) => value)
    : [];

  return (
    <>
      <strong>Marketing</strong>
      {brief && (
        <>
          {!!lines.length && (
            <ul className="sc-urls">
              {lines.map(([label, value]) => (
                <li key={label}>
                  {label}: {value}
                </li>
              ))}
            </ul>
          )}
          <Words title="Interest words for its buyers" list={brief.buyerInterests} />
          <Words title="Interest words for businesses like it" list={brief.alikeInterests} />
          <p className="sa-help">
            Written by AI on {new Date(brief.madeAt).toLocaleDateString()} from {brief.from.join(', ')}. The interest
            words are the AI&apos;s suggestions, not data from Meta: search each one in the ad tool before you use it.
          </p>
        </>
      )}
      {!brief && sources.length > 0 && (
        <p className="sa-help">
          Ask the AI what this business sells, who buys from it and which interest words to try in an ad tool. Artha
          reads the business&apos;s own web page again and sends its text to the AI (Groq), without the phone numbers
          and email addresses in it. It can take a minute and uses one AI request.
        </p>
      )}
      {sources.length === 0 ? (
        <p className="sa-help">
          No website or link page was read for this profile, so no brief can be made. Build it again with its website on
          the line.
        </p>
      ) : (
        <div>
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void make()}>
            {busy ? 'Reading the website and asking the AI…' : brief ? 'Make the brief again' : 'Make marketing brief'}
          </button>
        </div>
      )}
      {error && (
        <p className="sa-error" role="alert">
          {error}
        </p>
      )}
      <ProfileAds profile={profile} />
    </>
  );
}
