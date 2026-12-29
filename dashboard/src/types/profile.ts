// The server's shapes (src/modules/scraper), for the Profiles tab.
export type ProfilePlatform =
  'instagram' | 'facebook' | 'youtube' | 'x' | 'telegram' | 'threads' | 'linkedin' | 'whatsapp' | 'google_maps';

/** A value and the page it was read from. For a link the user gave, `from` is the word 'given'. */
export interface Sourced {
  value: string;
  from: string;
}
export interface ProfileAccount {
  platform: ProfilePlatform;
  handle: string;
  url: string;
  from: string;
}
export interface ProfilePerson {
  name: string;
  phones: string[];
  emails: string[];
  details: string;
  from: string;
}
/** A website or link-in-bio page that was read. `url`: a site's origin, a link page's address. */
export interface ProfileSource {
  key: string;
  kind: 'site' | 'hub';
  url: string;
  title: string;
  pages: number;
  readAt: string;
}
export interface ProfileData {
  names: Sourced[];
  phones: Sourced[];
  emails: Sourced[];
  addresses: Sourced[];
  about: string;
  keywords: string[];
  accounts: ProfileAccount[];
  sources: ProfileSource[];
  /** Found but not read. */
  links: { url: string; text: string; from: string }[];
  people: ProfilePerson[];
  /** What the last build could not do. */
  notes: string[];
}
export interface Profile {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  data: ProfileData;
}
/** What one pasted line became. */
export interface ProfileLineResult {
  line: string;
  status: 'new' | 'merged' | 'failed' | 'skipped';
  profileId?: string;
  name?: string;
  note: string;
}
