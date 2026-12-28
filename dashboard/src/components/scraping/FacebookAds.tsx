import { useState } from 'react';
import type { FacebookAd } from '../../types/meta';
import { webLink } from './instagram';
import { Picture } from './InstagramTab';
import { adLibraryUrl, day, pastedAds } from './meta';

/** Ads with their picture or video; `onAccount` narrows the list to the account of one ad. */
export function AdGrid({
  ads,
  busy,
  onAccount,
}: {
  ads: FacebookAd[];
  busy: boolean;
  onAccount: (ad: FacebookAd) => void;
}) {
  return (
    <ul className="sc-ig-grid">
      {ads.map((ad, i) => (
        // The same ad can come again on the next page.
        <li key={`${ad.id}-${i}`} className="sc-ig-card">
          <div className="sc-ig-profile">
            {webLink(ad.account_picture) && <Picture src={ad.account_picture ?? ''} alt="" />}
            <div>
              {ad.account_id ? (
                <button
                  type="button"
                  className="sa-chip"
                  title="Only the ads of this account"
                  disabled={busy}
                  onClick={() => onAccount(ad)}
                >
                  {ad.account}
                </button>
              ) : (
                <strong>{ad.account}</strong>
              )}
              <p className="sa-help">
                {ad.started_at && `Since ${day(ad.started_at)}`}
                {ad.copies > 1 && ` · ${ad.copies} ads alike`}
              </p>
              {ad.partner && <p className="sa-help">Paid partnership with {ad.partner}</p>}
            </div>
          </div>
          <div className="sc-ig-media sc-ad-media">
            {webLink(ad.video) ? (
              <video
                src={ad.video ?? ''}
                poster={webLink(ad.picture)}
                controls
                preload="none"
                aria-label={`Video of ${ad.account}`}
              />
            ) : webLink(ad.picture) ? (
              <Picture src={ad.picture ?? ''} alt={(ad.title ?? ad.text ?? '').slice(0, 100)} />
            ) : (
              <span className="sa-muted">No picture</span>
            )}
          </div>
          {ad.title && <strong>{ad.title}</strong>}
          {ad.text && (
            <p className="sc-ig-caption" title={ad.text}>
              {ad.text}
            </p>
          )}
          {ad.platforms && (
            <p className="sa-help">
              {ad.platforms}
              {ad.button && ` · Button: ${ad.button}`}
            </p>
          )}
          {webLink(ad.link) && (
            <p className="sa-help">
              <a href={webLink(ad.link)} target="_blank" rel="noopener noreferrer">
                Full ad
              </a>
            </p>
          )}
        </li>
      ))}
    </ul>
  );
}

/** For when SerpApi gives nothing (its searches are used up, or no key): the person copies the ads from Meta's own page. */
export function AdsByHand({ who, onAds }: { who: string; onAds: (ads: FacebookAd[]) => void }) {
  const [nothing, setNothing] = useState(false);
  return (
    <div className="sa-form">
      <p className="sa-help">You can still get these ads by hand, free:</p>
      <ol className="sa-help">
        <li>
          <a href={adLibraryUrl(who)} target="_blank" rel="noopener noreferrer">
            Open them in Meta&apos;s Ad Library
          </a>
          , in English.
        </li>
        <li>Scroll down there until you see enough ads. Then press Ctrl+A and Ctrl+C.</li>
        <li>Come back, click the box below and press Ctrl+V.</li>
      </ol>
      <label>
        Paste the page here
        <textarea
          className="input"
          rows={3}
          value=""
          placeholder="Ctrl+V"
          onChange={() => undefined}
          onPaste={e => {
            e.preventDefault();
            const ads = pastedAds(e.clipboardData.getData('text/plain'), e.clipboardData.getData('text/html'));
            setNothing(!ads.length);
            if (ads.length) onAds(ads);
          }}
        />
      </label>
      {nothing && (
        <p className="sa-error" role="alert">
          No ads in what you pasted. Copy the whole Ad Library page, with its language set to English.
        </p>
      )}
    </div>
  );
}
