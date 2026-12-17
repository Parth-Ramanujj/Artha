import { useMt } from '../../i18n/marketing';

const AD_ACCOUNTS = 'https://business.facebook.com/settings/ad-accounts';
const BILLING = 'https://business.facebook.com/billing_hub';
const SYSTEM_USERS = 'https://business.facebook.com/settings/system-users';
const ADS_MANAGER = 'https://adsmanager.facebook.com';

/**
 * One translated text with <b>, <code> and links (<1> is the first of `links`, <2> the second) inside, so each
 * language can put them where its sentence needs them.
 */
function Rich({ text, links = [] }: { text: string; links?: string[] }) {
  return (
    <>
      {text.split(/(<(?:b|code|\d)>.*?<\/(?:b|code|\d)>)/).map((part, i) => {
        const [, tag, inner] = /^<(b|code|\d)>(.*)<\//.exec(part) ?? [];
        if (!tag) return part;
        if (tag === 'b') return <b key={i}>{inner}</b>;
        if (tag === 'code') return <code key={i}>{inner}</code>;
        return (
          <a key={i} href={links[Number(tag) - 1]} target="_blank" rel="noopener noreferrer">
            {inner}
          </a>
        );
      })}
    </>
  );
}

/** Step-by-step setup for someone who has never used Meta Business Settings. */
export function GuideTab({ onGoToSetup }: { onGoToSetup: () => void }) {
  const mt = useMt();
  return (
    <section className="sa-panel" aria-labelledby="meta-ads-guide-title">
      <h2 id="meta-ads-guide-title">{mt('How to start (one-time setup, about 15 minutes)')}</h2>
      <p className="sa-help">
        {mt(
          "Do these steps once on Meta's website. After that you can create, start, pause and track ads for Facebook, Instagram and WhatsApp from this page.",
        )}
      </p>

      <ol className="sa-list sa-steps">
        <li>
          <Rich
            text={mt(
              '<b>Have a Facebook Page and an ad account with a payment method.</b> Open <1>Business Settings → Ad accounts</1>. If you have none, click <b>Add</b> → <b>Create a new ad account</b>. Then add a card or UPI in <2>Billing</2>. Payment can only be added on Meta, not here.',
            )}
            links={[AD_ACCOUNTS, BILLING]}
          />
        </li>
        <li>
          <Rich
            text={mt(
              '<b>For WhatsApp ads:</b> connect your WhatsApp Business number to the Facebook Page (Page settings → <b>Linked accounts</b> → WhatsApp). Without this, "Chat on WhatsApp" ads cannot run.',
            )}
          />
        </li>
        <li>
          <Rich
            text={mt(
              '<b>Create a System User.</b> Open <1>Business Settings → System users</1> → <b>Add</b>, give it a name (for example "Artha Ads") and role <b>Admin</b>.',
            )}
            links={[SYSTEM_USERS]}
          />
        </li>
        <li>
          <Rich
            text={mt(
              '<b>Give it your ad account and Page.</b> On that System User click <b>Assign assets</b>: pick your ad account with <b>Manage campaigns</b>, and your Facebook Page with full control.',
            )}
          />
        </li>
        <li>
          <Rich
            text={mt(
              '<b>Create the access token.</b> Click <b>Generate new token</b>, choose your Meta app, set expiry to <b>Never</b>, and tick <code>ads_management</code>, <code>ads_read</code>, <code>pages_show_list</code>, <code>pages_read_engagement</code> and <code>business_management</code>. Copy the token.',
            )}
          />
        </li>
        <li>
          <Rich
            text={mt(
              '<b>Find your ad account ID.</b> In <1>Ads Manager</1> it is the number in the account dropdown (also in the address bar after <code>act=</code>).',
            )}
            links={[ADS_MANAGER]}
          />
        </li>
        <li>
          <b>{mt('Paste both here.')}</b>{' '}
          <button type="button" className="btn btn-primary" onClick={onGoToSetup}>
            {mt('Go to Setup')}
          </button>
        </li>
      </ol>

      <h3>{mt('What you can do here')}</h3>
      <ul className="sa-list sa-steps">
        <li>{mt('Create ads that open a WhatsApp chat, or send people to your website.')}</li>
        <li>
          {mt(
            'Run them on Facebook, Instagram, or both. "Automatic" also lets Meta use Messenger and WhatsApp Status where available.',
          )}
        </li>
        <li>{mt('Choose cities, age, gender, daily budget and dates.')}</li>
        <li>{mt('See spend, reach, clicks, WhatsApp chats and leads. Start, pause and change the daily budget.')}</li>
        <li>{mt('See if Meta rejected an ad, and why.')}</li>
      </ul>

      <h3>{mt('What still happens on Meta')}</h3>
      <ul className="sa-list sa-steps">
        <li>{mt('Adding a card/UPI and paying bills, and creating a new ad account.')}</li>
        <li>{mt('Ad review (Meta approves every ad, usually within 24 hours) and appeals.')}</li>
        <li>{mt('Account bans or limits (Meta support only).')}</li>
      </ul>

      <p className="sa-banner">
        <Rich
          text={mt(
            'Safe by default: every new campaign is created <b>paused</b>. No money is spent until you press <b>Start</b> on the Campaigns tab. Insurance, loan, job and housing ads must pick the matching "special category" in the form, or Meta will reject them.',
          )}
        />
      </p>
    </section>
  );
}
