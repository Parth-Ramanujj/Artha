import { plainMt, type Mt } from '../../i18n/plainMt.ts';

/** A raw Meta / server error turned into words a shop owner understands, plus what to do about it. */
export interface Explained {
  title: string;
  fix: string;
}

const rules = (mt: Mt): [RegExp, Explained][] => [
  // Artha's own reasons first: an account name inside them could match a Meta rule below.
  [
    /^(not (published|sent): )?.*\bis paused\b|AGENT_PAUSED/i,
    {
      title: mt('Sending is paused'),
      fix: mt('Press Resume on the account in Connected Accounts, then try again.'),
    },
  ],
  [
    /daily cap reached/i,
    {
      title: mt("Today's limit of automatic replies is used up"),
      fix: mt('Automatic replies start again tomorrow. Answer this one by hand.'),
    },
  ],
  [
    /more than a day ago/i,
    {
      title: mt('The time for this post passed'),
      fix: mt('Press Edit in Scheduled Posts and pick a new time.'),
    },
  ],
  [
    /linkedin sign-in expired/i,
    {
      title: mt('The LinkedIn sign-in expired'),
      fix: mt('Connected Accounts → Connect Account → LinkedIn, and sign in again.'),
    },
  ],
  [
    /aspect ratio/i,
    {
      title: mt("Instagram didn't accept the photo's shape"),
      fix: mt('Artha now resizes photos for Instagram automatically. Press Publish again.'),
    },
  ],
  [
    /media fetch failed|could not be fetched|failed to download|only photo or video|image_url|video_url|media type/i,
    {
      title: mt("Instagram couldn't download the photo or video"),
      fix: mt(
        'Use a public https link that opens without login (not Google Drive, WhatsApp or Instagram links), then publish again.',
      ),
    },
  ],
  [
    /still processing the video|could not process the video/i,
    {
      title: mt('Instagram is still processing the video'),
      fix: mt('Wait 2-3 minutes and press Publish again. Use an MP4 video between 3 and 90 seconds.'),
    },
  ],
  [
    /invalid oauth|error validating access token|session has expired|has expired|access token.*(invalid|expired)/i,
    {
      title: mt('The Meta access token stopped working'),
      fix: mt(
        'This happens after a Facebook password change or when access is removed. Connected Accounts → Edit → paste a new Page token (Setup Guide, Part 3).',
      ),
    },
  ],
  [
    /disabled access to instagram direct messages|access to messages/i,
    {
      title: mt('Instagram blocks apps from sending DMs on this account'),
      fix: mt(
        'Facebook Page → Settings → Linked accounts → Instagram → turn on "Allow access to Instagram messages in Inbox".',
      ),
    },
  ],
  [
    /7 days|outside (of )?(the )?allowed window|already (been )?replied|only one (private )?(reply|message)/i,
    {
      title: mt("Meta's reply window has closed"),
      fix: mt(
        "A chat can be answered within 24 hours of the customer's last message, and a comment gets one DM within 7 days. Wait for the customer to write again, then reply.",
      ),
    },
  ],
  [
    /\(#(4|17|32|613)\)|rate limit|too many calls|request limit/i,
    {
      title: mt('Meta is limiting how fast we can send'),
      fix: mt('Wait about an hour. New comments will be answered again automatically.'),
    },
  ],
  [
    /\(#(10|200)\)|permission/i,
    {
      title: mt('The access token is missing a permission'),
      fix: mt(
        'Create the token again with every permission from the Setup Guide (Part 3), then Connected Accounts → Edit → paste it.',
      ),
    },
  ],
  [
    /no connected .* account/i,
    {
      title: mt('No connected account for this platform'),
      fix: mt('Connect the account in Connected Accounts, then publish again.'),
    },
  ],
  [
    /disconnected/i,
    {
      title: mt('The account is disconnected'),
      fix: mt('Connected Accounts → Edit → paste a fresh token → Save, then press Test.'),
    },
  ],
  [
    /does not allow liking comments/i,
    {
      title: mt("Instagram doesn't let apps like comments"),
      fix: mt('Nothing to fix. Artha does not like comments.'),
    },
  ],
];

/** `platform` names who returned an error no rule knows; without it, Meta. */
export function explainError(raw: string | null | undefined, mt: Mt = plainMt, platform?: string): Explained {
  const text = raw || '';
  for (const [pattern, explained] of rules(mt)) if (pattern.test(text)) return explained;
  return {
    title: platform ? mt('{{platform}} returned an error', { platform }) : mt('Meta returned an error'),
    fix: mt('Read the message below. If it happens again, check the Setup Guide or press Test on the account.'),
  };
}

/** "2 min ago" style time, for activity rows. */
export function timeAgo(iso: string | null | undefined, now = Date.now(), mt: Mt = plainMt): string {
  if (!iso) return '';
  const s = Math.round((now - new Date(iso).getTime()) / 1000);
  if (s >= 0 && s < 45) return mt('just now');
  const span = Math.abs(s);
  if (span < 3600) {
    const n = Math.max(1, Math.round(span / 60));
    return s < 0 ? mt('in {{n}} min', { n }) : mt('{{n}} min ago', { n });
  }
  if (span < 86400) {
    const n = Math.round(span / 3600);
    return s < 0 ? mt('in {{n}} h', { n }) : mt('{{n}} h ago', { n });
  }
  const n = Math.round(span / 86400);
  return s < 0 ? mt('in {{n}} d', { n }) : mt('{{n}} d ago', { n });
}
