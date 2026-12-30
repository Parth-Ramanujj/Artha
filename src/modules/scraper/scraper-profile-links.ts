/**
 * What a link is, for a profile: an account on a known platform, a link-in-bio page, or a website.
 * No network here. A platform address is only sorted and kept as a link: nothing of a profile is read
 * from a social platform, so `linkKind` never calls one of them a website.
 */
import { facebookPage } from './scraper-facebook.service';
import { telegramName } from './scraper-telegram.service';
import { threadsName } from './scraper-threads.service';
import { isPageUrl, toUrl } from './scraper-urls';
import { xTarget } from './scraper-x.service';

export const PLATFORMS = [
  'instagram',
  'facebook',
  'youtube',
  'x',
  'telegram',
  'threads',
  'linkedin',
  'whatsapp',
  'google_maps',
] as const;
export type Platform = (typeof PLATFORMS)[number];
export type ProfileLink =
  | { kind: 'account'; platform: Platform; handle: string; url: string; key: string }
  | { kind: 'hub' | 'site'; url: string; key: string };

export const MAX_LINKS_PER_LINE = 10;

/** Link-in-bio services, and how many path parts name the owner: one address there is one person's page. */
export const HUB_HOSTS: Record<string, number> = {
  'linktr.ee': 1,
  'bio.link': 1,
  'beacons.ai': 1,
  'taplink.cc': 1,
  'lnk.bio': 1,
  'linkin.bio': 1,
  'campsite.bio': 1,
  'allmylinks.com': 1,
  'msha.ke': 1,
  'solo.to': 1,
  'tap.bio': 1,
  'heylink.me': 1,
  'bio.site': 1,
  'linkpop.com': 1,
  'flow.page': 1,
  'hoo.be': 1,
  'stan.store': 1,
  'about.me': 1,
  'topmate.io': 1,
  'linkr.bio': 1,
  'instabio.cc': 1,
  'sites.google.com': 2,
};

/** Directories, shops, app stores, form and payment pages, short links: an address there is never a business's own website. */
export const SHARED_SITES =
  /(^|\.)(google\.[a-z.]{2,6}|goo\.gl|forms\.gle|apple\.com|amazon\.[a-z.]{2,6}|amzn\.(to|in)|flipkart\.com|fkrt\.it|meesho\.com|myntra\.com|justdial\.com|indiamart\.com|sulekha\.com|tradeindia\.com|paytm\.(com|me)|phonepe\.com|razorpay\.(com|me)|rzp\.io|calendly\.com|zoom\.us|spotify\.com|github\.com|medium\.com|wikipedia\.org|pinterest\.[a-z.]{2,6}|tiktok\.com|snapchat\.com|reddit\.com|quora\.com|bit\.ly|tinyurl\.com|t\.co|cutt\.ly|rb\.gy|lnkd\.in)$/i;

// Each platform's own pages that look like an account's name. Exact words: "sharekhan" is an account, "share" is not.
const NOT_INSTAGRAM =
  /^(p|reel|reels|tv|explore|stories|accounts|direct|about|developer|legal|privacy|terms|web|share|s|api|oauth|challenge)$/i;
const NOT_FACEBOOK =
  /^(tr|plugins|policies|privacy|legal|terms|dialog|sharer|l|home|public|notes|permalink|story|video|videos|photos|posts|media|settings|recover|reg|r|composer|messages|friends|notifications|bookmarks|pages|flx|about)$|\.php$/i;
const NOT_X = /^(share|login|signup|tos|privacy|about|download|compose|logout|account|following|followers)$/i;
const NOT_TELEGRAM =
  /^(addstickers|addemoji|addlist|addtheme|boost|proxy|socks|share|iv|login|setlanguage|bg|invoice|giftcode|contact)$/i;

const on = (host: string, ...names: string[]) => names.some(n => host === n || host.endsWith(`.${n}`));
const decode = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

interface Found {
  platform: Platform;
  /** null: on the platform, but not an account (a post, a share button, a private invite). */
  handle: string | null;
  /** One form per account; left out, the address as given is kept. */
  url?: string;
}

/** The platform an address is on, and the account it names. null when the host is no platform's. */
function platformOf(u: URL, host: string, parts: string[], url: string): Found | null {
  const first = parts[0] ?? '';

  if (host === 'wa.me' || host === 'wa.link' || on(host, 'whatsapp.com')) {
    const platform = 'whatsapp';
    if (host === 'chat.whatsapp.com') return { platform, handle: null }; // a private group invite
    const digits = (u.searchParams.get('phone') ?? (host === 'wa.me' ? first : '')).replace(/\D/g, '');
    if (digits.length >= 7 && digits.length <= 15) return { platform, handle: digits, url: `https://wa.me/${digits}` };
    if (host === 'wa.me' && /^(message|qr)$/i.test(first) && parts[1])
      return { platform, handle: `${first.toLowerCase()}/${parts[1]}` };
    if (host === 'wa.link') return { platform, handle: first ? `link/${first}` : null };
    return { platform, handle: host !== 'wa.me' && first === 'channel' && parts[1] ? `channel/${parts[1]}` : null };
  }

  if (on(host, 'instagram.com', 'instagr.am')) {
    const ok =
      /^[a-z0-9._]{1,30}$/i.test(first) &&
      !NOT_INSTAGRAM.test(first) &&
      (!parts[1] || /^(reels|tagged)$/i.test(parts[1]));
    const handle = ok ? first.toLowerCase() : null;
    return { platform: 'instagram', handle, url: `https://www.instagram.com/${handle}/` };
  }

  if (on(host, 'facebook.com', 'fb.com') || host === 'fb.me' || host === 'm.me') {
    let name: string | null;
    if (host === 'fb.me' || host === 'm.me') name = /^[a-z0-9.]{1,80}$/i.test(first) ? first : null;
    // facebook.com/people/Its-Name/1000123456789 is a Page by its number.
    else if (/^people$/i.test(first)) name = /^\d{6,}$/.test(parts[2] ?? '') ? parts[2] : null;
    else name = facebookPage(url);
    const handle = name && !NOT_FACEBOOK.test(name) ? name.toLowerCase() : null;
    return { platform: 'facebook', handle, url: `https://www.facebook.com/${handle}` };
  }

  if (on(host, 'youtube.com') || host === 'youtu.be') {
    const platform = 'youtube';
    // youtubeTarget of the YouTube tab is not used: it reads any first path part as a handle.
    if (host !== 'youtu.be' && first.startsWith('@') && /^@[^\s/]{2,60}$/.test(decode(first))) {
      const handle = decode(first).toLowerCase();
      return { platform, handle, url: `https://www.youtube.com/${handle}` };
    }
    if (host !== 'youtu.be' && first === 'channel' && /^UC[\w-]{22}$/.test(parts[1] ?? ''))
      return { platform, handle: parts[1], url: `https://www.youtube.com/channel/${parts[1]}` };
    if (host !== 'youtu.be' && /^(c|user)$/.test(first) && parts[1]) {
      const handle = `${first}/${decode(parts[1])}`;
      return { platform, handle, url: `https://www.youtube.com/${handle}` };
    }
    return { platform, handle: null }; // a video, a short, a playlist
  }

  if (host === 'x.com' || host === 'twitter.com') {
    const found = xTarget(`https://x.com/${parts.join('/')}`);
    const handle = found?.name && !found.post && !NOT_X.test(found.name) ? found.name.toLowerCase() : null;
    return { platform: 'x', handle, url: `https://x.com/${handle}` };
  }

  if (on(host, 't.me', 'telegram.me')) {
    let handle: string | null = null;
    try {
      const name = telegramName(url);
      if (!NOT_TELEGRAM.test(name)) handle = name.toLowerCase();
    } catch {
      // a private invite, or not a name
    }
    return { platform: 'telegram', handle, url: `https://t.me/${handle}` };
  }

  if (host === 'threads.com' || host === 'threads.net') {
    const name = parts.includes('post') ? null : threadsName(`https://www.threads.com/${parts.join('/')}`);
    const handle = name?.toLowerCase() ?? null;
    return { platform: 'threads', handle, url: `https://www.threads.com/@${handle}` };
  }

  if (on(host, 'linkedin.com')) {
    const ok = /^(company|in|school|showcase)$/.test(first) && !!parts[1];
    const handle = ok ? `${first}/${decode(parts[1]).toLowerCase()}` : null;
    return { platform: 'linkedin', handle, url: `https://www.linkedin.com/${handle}` };
  }

  const google = /^(maps\.)?google\.[a-z.]{2,6}$/.exec(host);
  if (host === 'g.page') {
    const handle = first === 'r' ? (parts[1] ? `r/${parts[1]}` : null) : first || null;
    return { platform: 'google_maps', handle };
  }
  if (host === 'maps.app.goo.gl' || (host === 'goo.gl' && first === 'maps')) {
    const code = host === 'goo.gl' ? parts[1] : parts.at(-1);
    return { platform: 'google_maps', handle: code ?? null };
  }
  if (google && (google[1] || first === 'maps')) {
    const place = parts[parts.indexOf('place') + 1];
    const cid = u.searchParams.get('cid');
    const handle = parts.includes('place') && place ? decode(place).replace(/\+/g, ' ') : cid ? `cid:${cid}` : null;
    return { platform: 'google_maps', handle };
  }
  return null;
}

function read(raw: string): { link: ProfileLink | null; platform: boolean } {
  const none = { link: null, platform: false };
  // An email address or a bare @name is not a link.
  if (/^\s*(https?:\/\/)?[^/]*@/i.test(raw)) return none;
  const url = toUrl(raw);
  if (!url) return none;
  const u = new URL(url);
  // "m.me" is a host of its own: a prefix goes only when a whole name is left behind it.
  const host = u.hostname.toLowerCase().replace(/^(www|m|mobile)\.(?=[^.]+\.)/, '');
  if (!/^([a-z0-9-]+\.)+[a-z]{2,}$/.test(host)) return none; // a bare word, localhost, an IP address
  const parts = u.pathname.split('/').filter(Boolean);

  const found = platformOf(u, host, parts, url);
  if (found) {
    const handle = found.handle?.slice(0, 200);
    if (!handle) return { link: null, platform: true };
    const key = `${found.platform}:${handle.toLowerCase()}`.slice(0, 300);
    return { link: { kind: 'account', platform: found.platform, handle, url: found.url ?? url, key }, platform: true };
  }
  if (!isPageUrl(url)) return none; // a PDF, an image
  const owner = HUB_HOSTS[host];
  if (owner) {
    if (parts.length < owner) return none;
    const key = `hub:${host}/${parts.slice(0, owner).join('/').toLowerCase()}`.slice(0, 300);
    return { link: { kind: 'hub', url, key }, platform: false };
  }
  return { link: { kind: 'site', url, key: `site:${host}`.slice(0, 300) }, platform: false };
}

/** The account, link-in-bio page or website an address is; null for anything a profile has no use for. */
export const linkKind = (raw: string): ProfileLink | null => read(raw).link;

/** True when the address is on a social platform, whether or not it names an account. */
export const onPlatform = (raw: string): boolean => read(raw).platform;

/** The links of one pasted line, each once, and the pieces that are no link a profile can use. */
export function parseLine(line: string): { links: ProfileLink[]; bad: string[] } {
  const links = new Map<string, ProfileLink>();
  const bad: string[] = [];
  // A comma parts two links, but a Google Maps address has commas of its own ("/@23.0,72.5,17z").
  for (const raw of line.split(/\s+|,(?=\s*(?:https?:\/\/|www\.|[a-z0-9-]+\.[a-z]{2,}))/i)) {
    const piece = raw.replace(/^[,;(<"']+|[,;)>"']+$/g, '');
    if (!piece) continue;
    const link = linkKind(piece);
    if (!link) bad.push(piece.slice(0, 60));
    else if (!links.has(link.key)) links.set(link.key, link);
  }
  return { links: [...links.values()].slice(0, MAX_LINKS_PER_LINE), bad: bad.slice(0, 5) };
}
