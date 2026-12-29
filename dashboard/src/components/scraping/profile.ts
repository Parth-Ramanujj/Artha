import type { Profile, ProfileLineResult, ProfilePlatform, Sourced } from '../../types/profile.ts';

export const MAX_LINES = 25;
export const PLATFORM_LABEL: Record<ProfilePlatform, string> = {
  instagram: 'Instagram',
  facebook: 'Facebook',
  youtube: 'YouTube',
  x: 'X',
  telegram: 'Telegram',
  threads: 'Threads',
  linkedin: 'LinkedIn',
  whatsapp: 'WhatsApp',
  google_maps: 'Google Maps',
};
export const LINE_STATUS: Record<ProfileLineResult['status'], string> = {
  new: 'Profile made.',
  merged: 'Added to a profile you already had.',
  failed: 'Could not be built.',
  skipped: 'Left out.',
};

/** The pasted text as the lines to send, or why it cannot be sent. */
export function pastedLines(text: string): { lines: string[]; error: string | null } {
  const lines = text
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);
  let error: string | null = null;
  if (!lines.length) error = 'Paste at least one link.';
  else if (lines.length > MAX_LINES) error = `At most ${MAX_LINES} lines at a time. You pasted ${lines.length}.`;
  return { lines, error };
}

/** The first values of a list and how many more there are: "a, b +3". */
export function firstValues(list: Sourced[], show = 2): string {
  const first = list
    .slice(0, show)
    .map(item => item.value)
    .join(', ');
  return list.length > show ? `${first} +${list.length - show}` : first;
}

/** What to ask the ads list for: the Page's number when the profile has one (only its ads), otherwise the name. */
export function adsQuery(profile: Pick<Profile, 'name' | 'data'>): string {
  const page = profile.data.accounts.find(a => a.platform === 'facebook' && /^\d{5,25}$/.test(a.handle));
  return page ? page.handle : profile.name;
}
