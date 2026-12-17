/** Pure helpers for the YouTube studio (settings, spam check, series split), kept apart so they are unit-tested. */

export type YoutubePrivacy = 'public' | 'unlisted' | 'private';

export interface YoutubeSettings {
  /** Appended to every uploaded video's description (WhatsApp link, offer, social links). */
  footer: string;
  /** Business WhatsApp number (digits) for the {whatsapp_link} placeholder in comment replies. */
  whatsappNumber: string;
  defaults: { privacy: YoutubePrivacy; categoryId: string; tags: string[]; madeForKids: boolean };
  moderation: {
    enabled: boolean;
    action: 'heldForReview' | 'rejected';
    banAuthor: boolean;
    blockLinks: boolean;
    blockPhones: boolean;
    blockScams: boolean;
    blockedWords: string[];
  };
  alerts: {
    /** WhatsApp session that sends announcements and owner alerts. */
    sessionId: string;
    ownerPhone: string;
    announceNewVideos: boolean;
    /** Chat ids: phone numbers, groups (@g.us) or WhatsApp Channels (@newsletter). */
    announceChats: string[];
    announceTemplate: string;
    weeklyReport: boolean;
    competitorAlerts: boolean;
  };
  competitors: Array<{ channelId: string; title: string }>;
}

/** Bookkeeping the server writes (not edited in the dashboard). */
export interface YoutubeState {
  /** Own uploads already seen (announced or present when announcing was switched on). */
  seen?: string[];
  competitorSeen?: Record<string, string[]>;
  lastStats?: { subscribers: number; views: number; videos: number; at: string };
  lastReportDay?: string;
}

/** Per-post upload options, stored as JSON in social_posts.options. */
export interface YoutubePostOptions {
  tags?: string[];
  categoryId?: string;
  privacy?: YoutubePrivacy;
  madeForKids?: boolean;
  playlistId?: string;
  thumbnailUrl?: string;
  seriesId?: string;
  part?: number;
  total?: number;
}

export function readPostOptions(json: string | null | undefined): YoutubePostOptions {
  return parseMetadata(json);
}

/** Split parts live in storage, not at a public URL; the post's mediaUrl points here. */
export const STORAGE_MEDIA_PREFIX = 'storage://';

export const DEFAULT_ANNOUNCE = '🎥 New video is live: *{title}*\n{link}';

export const DEFAULT_YOUTUBE_SETTINGS: YoutubeSettings = {
  footer: '',
  whatsappNumber: '',
  defaults: { privacy: 'public', categoryId: '22', tags: [], madeForKids: false },
  moderation: {
    enabled: false,
    action: 'heldForReview',
    banAuthor: false,
    blockLinks: true,
    blockPhones: false,
    blockScams: true,
    blockedWords: [],
  },
  alerts: {
    sessionId: '',
    ownerPhone: '',
    announceNewVideos: false,
    announceChats: [],
    announceTemplate: DEFAULT_ANNOUNCE,
    weeklyReport: false,
    competitorAlerts: false,
  },
  competitors: [],
};

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});

export function parseMetadata(json: string | null | undefined): Record<string, unknown> {
  try {
    return obj(JSON.parse(json || '{}'));
  } catch {
    return {};
  }
}

/** Saved settings merged over the defaults, so older or partial saves always read complete. */
export function readYoutubeSettings(metadataJson: string | null | undefined): YoutubeSettings {
  const saved = obj(parseMetadata(metadataJson).youtube);
  const d = DEFAULT_YOUTUBE_SETTINGS;
  return {
    ...d,
    ...saved,
    defaults: { ...d.defaults, ...obj(saved.defaults) },
    moderation: { ...d.moderation, ...obj(saved.moderation) },
    alerts: { ...d.alerts, ...obj(saved.alerts) },
    competitors: Array.isArray(saved.competitors) ? (saved.competitors as YoutubeSettings['competitors']) : [],
  };
}

export function readYoutubeState(metadataJson: string | null | undefined): YoutubeState {
  return obj(parseMetadata(metadataJson).youtubeState);
}

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const list = (v: unknown, max: number, each: number) =>
  (Array.isArray(v) ? v : [])
    .map(x => text(x, each))
    .filter(Boolean)
    .slice(0, max);
const oneOf = <T extends string>(v: unknown, allowed: readonly T[], fallback: T): T =>
  allowed.includes(v as T) ? (v as T) : fallback;

/** Dashboard input → settings with every field type-checked and length-capped (trust boundary). */
export function sanitizeSettings(input: unknown): YoutubeSettings {
  const d = DEFAULT_YOUTUBE_SETTINGS;
  const i = obj(input);
  const def = obj(i.defaults);
  const m = obj(i.moderation);
  const a = obj(i.alerts);
  return {
    footer: text(i.footer, 2000),
    whatsappNumber: text(i.whatsappNumber, 20).replace(/[^\d+]/g, ''),
    defaults: {
      privacy: oneOf(def.privacy, ['public', 'unlisted', 'private'] as const, d.defaults.privacy),
      categoryId: /^\d{1,3}$/.test(text(def.categoryId, 3)) ? text(def.categoryId, 3) : d.defaults.categoryId,
      tags: list(def.tags, 30, 60),
      madeForKids: def.madeForKids === true,
    },
    moderation: {
      enabled: m.enabled === true,
      action: oneOf(m.action, ['heldForReview', 'rejected'] as const, d.moderation.action),
      banAuthor: m.banAuthor === true,
      blockLinks: m.blockLinks !== false,
      blockPhones: m.blockPhones === true,
      blockScams: m.blockScams !== false,
      blockedWords: list(m.blockedWords, 200, 60),
    },
    alerts: {
      sessionId: text(a.sessionId, 100),
      ownerPhone: text(a.ownerPhone, 20).replace(/\D/g, ''),
      announceNewVideos: a.announceNewVideos === true,
      announceChats: list(a.announceChats, 20, 80),
      announceTemplate: text(a.announceTemplate, 1000) || DEFAULT_ANNOUNCE,
      weeklyReport: a.weeklyReport === true,
      competitorAlerts: a.competitorAlerts === true,
    },
    competitors: (Array.isArray(i.competitors) ? i.competitors : [])
      .map(c => ({ channelId: text(obj(c).channelId, 40), title: text(obj(c).title, 150) }))
      .filter(c => /^UC[\w-]{22}$/.test(c.channelId))
      .slice(0, 10),
  };
}

/** A channel's uploads playlist id (UC… → UU…), so new videos cost 1 unit to check instead of 100 for search. */
export const uploadsPlaylist = (channelId: string) => `UU${channelId.slice(2)}`;

const LINK_RE =
  /(https?:\/\/|www\.|t\.me\/|wa\.me\/|bit\.ly\/|\b[a-z0-9-]{2,}\.(com|net|org|in|io|xyz|me|ly|link|site|online|top|info|club|live)\b)/i;
const PHONE_RE = /\+?\d[\d\s().-]{8,}\d/g;
/** Contact-handle and money-scam patterns that YouTube's own filter often misses. */
const SCAM_RES = [
  /\b(telegram|whats\s?app|signal|wickr|instagram)\s*[:@+]\s*\S+/i,
  /@\w{3,}\s+(on|via|in)\s+(telegram|whats\s?app|signal|instagram)/i,
  /\b(bitcoin|crypto|forex|binary options?)\b.*\b(invest|profit|earn|trad(e|ing)|account manager)/i,
  /\b(invest(ment)? (plan|manager|platform)|earn(ed|ing)? \$?\d[\d,]*k? (daily|weekly|per (day|week)))\b/i,
  /\b(you('ve| have) (won|been selected)|giveaway winner|claim your (prize|reward))\b/i,
];

/** Why a comment should be hidden, or null when it looks fine. */
export function spamReason(comment: string, m: YoutubeSettings['moderation']): string | null {
  const lower = comment.toLowerCase();
  const word = m.blockedWords.map(w => w.trim().toLowerCase()).find(w => w && lower.includes(w));
  if (word) return `blocked word "${word}"`;
  if (m.blockLinks && LINK_RE.test(comment)) return 'contains a link';
  if (m.blockPhones && (comment.match(PHONE_RE) ?? ([] as string[])).some(p => p.replace(/\D/g, '').length >= 10)) {
    return 'contains a phone number';
  }
  if (m.blockScams && SCAM_RES.some(re => re.test(comment))) return 'looks like a scam';
  return null;
}

/** Fills {title}, {part} and {total} in a series template. */
export function fillPart(template: string, title: string, part: number, total: number): string {
  return template
    .replace(/\{title\}/gi, () => title)
    .replace(/\{part\}/gi, String(part))
    .replace(/\{total\}/gi, String(total))
    .trim();
}

/** "{title} | Part {part}/{total}" → the part's YouTube title (max 100 characters). */
export function partTitle(template: string, title: string, part: number, total: number): string {
  return fillPart(template || '{title} - Part {part}', title, part, total).slice(0, 100);
}

/** One publish time per part: the first at `start`, then every `everyHours`. */
export function partSchedule(start: Date, everyHours: number, count: number): Date[] {
  return Array.from({ length: count }, (_, i) => new Date(start.getTime() + i * everyHours * 3_600_000));
}

/** Blurred full-frame background with the whole video centered on top: landscape → 9:16 Shorts. */
const VERTICAL_FILTER =
  '[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=20:5[bg];' +
  '[0:v]scale=1080:1920:force_original_aspect_ratio=decrease[fg];' +
  '[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1[v]';

/**
 * ffmpeg arguments that cut `input` into `partSeconds`-long mp4 files named by `outPattern` (part-%03d.mp4).
 * Plain split copies streams (fast, cuts land on keyframes so lengths drift a few seconds); vertical re-encodes
 * with a keyframe on every cut so each part is exact.
 */
export function splitArgs(input: string, outPattern: string, partSeconds: number, vertical: boolean): string[] {
  const segment = ['-f', 'segment', '-segment_time', String(partSeconds), '-reset_timestamps', '1', outPattern];
  if (!vertical) return ['-hide_banner', '-y', '-i', input, '-map', '0:v:0', '-map', '0:a?', '-c', 'copy', ...segment];
  return [
    '-hide_banner',
    '-y',
    '-i',
    input,
    '-filter_complex',
    VERTICAL_FILTER,
    '-map',
    '[v]',
    '-map',
    '0:a?',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '23',
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    '-force_key_frames',
    `expr:gte(t,n_forced*${partSeconds})`,
    ...segment,
  ];
}

/** wa.me link with a prefilled message that names the video, so the chat shows where the lead came from. */
export function whatsappLink(number: string, videoId: string): string {
  const digits = number.replace(/\D/g, '');
  if (!digits) return '';
  const text = `Hi! I came from your YouTube video (ref YT-${videoId})`;
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}

/** A phone number becomes a WhatsApp chat id; groups (@g.us) and channels (@newsletter) pass through. */
export function toChatId(raw: string): string | null {
  const v = raw.trim();
  if (/^[\w.-]+@(g\.us|newsletter|c\.us)$/.test(v)) return v;
  const digits = v.replace(/\D/g, '');
  return digits.length >= 8 && digits.length <= 15 ? `${digits}@c.us` : null;
}

/** YouTube resets its daily quota at midnight Pacific time. */
export function quotaDay(now = new Date()): string {
  return now.toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
}

/** AI answer → title/description/tags; tolerates a ```json fence or text around the object. */
export function parseAiMetadata(content: string): { title: string; description: string; tags: string[] } {
  const match = content.match(/\{[\s\S]*\}/);
  if (!match) throw new Error('The AI did not return JSON');
  const raw = obj(JSON.parse(match[0]));
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  return {
    title: str(raw.title).slice(0, 100),
    description: str(raw.description).slice(0, 5000),
    tags: (Array.isArray(raw.tags) ? raw.tags : []).map(str).filter(Boolean).slice(0, 30),
  };
}
