import type { ReactNode } from 'react';

const Ext = ({ href, children }: { href: string; children: ReactNode }) => (
  <a href={href} target="_blank" rel="noopener noreferrer">
    {children}
  </a>
);

/** Step-by-step setup for someone who has never used Meta Business Settings. */
export function GuideTab({ onGoToSetup }: { onGoToSetup: () => void }) {
  return (
    <section className="sa-panel" aria-labelledby="meta-ads-guide-title">
      <h2 id="meta-ads-guide-title">How to start (one-time setup, about 15 minutes)</h2>
      <p className="sa-help">
        Do these steps once on Meta&apos;s website. After that you can create, start, pause and track ads for Facebook,
        Instagram and WhatsApp from this page.
      </p>

      <ol className="sa-list sa-steps">
        <li>
          <b>Have a Facebook Page and an ad account with a payment method.</b> Open{' '}
          <Ext href="https://business.facebook.com/settings/ad-accounts">Business Settings → Ad accounts</Ext>. If you
          have none, click <b>Add</b> → <b>Create a new ad account</b>. Then add a card or UPI in{' '}
          <Ext href="https://business.facebook.com/billing_hub">Billing</Ext>. Payment can only be added on Meta, not
          here.
        </li>
        <li>
          <b>For WhatsApp ads:</b> connect your WhatsApp Business number to the Facebook Page (Page settings →{' '}
          <b>Linked accounts</b> → WhatsApp). Without this, &quot;Chat on WhatsApp&quot; ads cannot run.
        </li>
        <li>
          <b>Create a System User.</b> Open{' '}
          <Ext href="https://business.facebook.com/settings/system-users">Business Settings → System users</Ext> →{' '}
          <b>Add</b>, give it a name (for example &quot;Artha Ads&quot;) and role <b>Admin</b>.
        </li>
        <li>
          <b>Give it your ad account and Page.</b> On that System User click <b>Assign assets</b>: pick your ad account
          with <b>Manage campaigns</b>, and your Facebook Page with full control.
        </li>
        <li>
          <b>Create the access token.</b> Click <b>Generate new token</b>, choose your Meta app, set expiry to{' '}
          <b>Never</b>, and tick <code>ads_management</code>, <code>ads_read</code>, <code>pages_show_list</code>,{' '}
          <code>pages_read_engagement</code> and <code>business_management</code>. Copy the token.
        </li>
        <li>
          <b>Find your ad account ID.</b> In <Ext href="https://adsmanager.facebook.com">Ads Manager</Ext> it is the
          number in the account dropdown (also in the address bar after <code>act=</code>).
        </li>
        <li>
          <b>Paste both here.</b>{' '}
          <button type="button" className="btn btn-primary" onClick={onGoToSetup}>
            Go to Setup
          </button>
        </li>
      </ol>

      <h3>What you can do here</h3>
      <ul className="sa-list sa-steps">
        <li>Create ads that open a WhatsApp chat, or send people to your website.</li>
        <li>
          Run them on Facebook, Instagram, or both. &quot;Automatic&quot; also lets Meta use Messenger and WhatsApp
          Status where available.
        </li>
        <li>Choose cities, age, gender, daily budget and dates.</li>
        <li>See spend, reach, clicks, WhatsApp chats and leads. Start, pause and change the daily budget.</li>
        <li>See if Meta rejected an ad, and why.</li>
      </ul>

      <h3>What still happens on Meta</h3>
      <ul className="sa-list sa-steps">
        <li>Adding a card/UPI and paying bills, and creating a new ad account.</li>
        <li>Ad review (Meta approves every ad, usually within 24 hours) and appeals.</li>
        <li>Account bans or limits (Meta support only).</li>
      </ul>

      <p className="sa-banner">
        Safe by default: every new campaign is created <b>paused</b>. No money is spent until you press <b>Start</b> on
        the Campaigns tab. Insurance, loan, job and housing ads must pick the matching &quot;special category&quot; in
        the form, or Meta will reject them.
      </p>
    </section>
  );
}
